/**
 * Matches: a human (seat 0) against the AI seat or a friend (seat 1), every move on Sepolia.
 *
 * On-chain (MempireArena, Zama FHEVM): both encrypted decks, the FHE duplicate check, shuffle and deal, every sealed
 * wave, the FHE resolution of each play out of the hidden hand, the KMS-proven reveals, the result, the chest and the
 * winner's encrypted Gems (ERC-7984). Here: the AI seat's decisions, the opt-in coach, emotes, replaying the
 * deterministic battle to settle it, and the HTTP-facing match state.
 *
 * What this relay can and cannot see: it holds the AI seat's key, so it can decrypt the AI's own hand. It holds the
 * coach key, which can decrypt a seat's hand only after that seat signs a Coach consent on-chain. It can never decrypt
 * a human's deck, hand or sealed plays otherwise: the FHE ACL grants those to the player's address only, and a play's
 * card and spot become public only after both seats have sealed.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Address, type Hex, concat, keccak256, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { ZamaSDK } from "@zama-fhe/sdk";
import {
  AI_DECKS, MAX_WAVES, NONE, ROSTER, TOTAL_WAVES, WAVE_TICKS, type Wave, crownsOf, finalResult, needsSuddenDeath, replay,
  resultTick, SPELL_SPOT_NAMES, UNIT_SPOT_NAMES, Archetype, LANE_NAMES, seenFrom,
} from "@mempire/sim";

import { aiTrap, coachTip, decide, describePlays, taunt } from "./ai.ts";
import { DOMAIN, Phase, TYPES, WAVE_WINDOW_S, chestHandles, getMatch, handOf, pendingHandles, relayer, type Written } from "./chain.ts";
import { PROOF_DIR, STATE_DIR, requireKey } from "./config.ts";
import { createFhe, encryptU8s, publicDecrypt, userDecrypt } from "./fhe.ts";

export type MatchPhase = "lobby" | "deck" | "dealing" | "sealing" | "revealing" | "settling" | "chest" | "over" | "error";
export const EMOTES = ["gg", "gm", "lfg", "wagmi", "hodl"] as const;
type Tx = { label: string; hash: Hex; gas: number; at: number };
type Coach = { wave: number; plays: { slot: number; spot: number }[]; text: string; source: "haiku" | "heuristic" };
export type Match = {
  id: string;
  /** On-chain match id: sign Deck/Seal/Coach with this. Equals `id` for AI matches; set when a friend joins. */
  matchId?: string;
  mode: "ai" | "friend";
  phase: MatchPhase;
  error?: string;
  seed: number;
  seats: { address: Address; name: string; bot: boolean }[];
  decked: [boolean, boolean];
  wave: number;
  waves: Wave[];
  sealed: [boolean, boolean];
  deadline?: number;
  suddenDeath: boolean;
  result?: { winner: 0 | 1 | 2; crowns: [number, number]; finalHash: Hex };
  chest?: { card: number; rarity: number };
  taunts: { wave: number; text: string }[];
  emotes: { seat: 0 | 1; emote: string; at: number }[];
  txs: Tx[];
  createdAt: number;
};
export type MatchView = Match & { coach?: Coach; coachOn?: boolean; coachAddress?: Address };

type Internal = {
  m: Match;
  aiDeck: number[];
  decksDone: Promise<void>;
  deckSent: [boolean, boolean];
  coachOn: [boolean, boolean];
  coach: [Coach | undefined, Coach | undefined];
  wake?: () => void;
  aiLog: { wave: number; hand: number[]; next: number; plan: string }[];
  coachLog: { seat: number; wave: number; hand: number[]; next: number; tip: Coach }[];
  updatedAt: number;
};

export const AI_NAME = "Mempire AI";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errMsg = (e: unknown) => ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? String(e)).slice(0, 400);
const resolved = (w: Written) => (w.logs.some((l) => l.eventName === "WaveResolved") ? " + FHE resolve" : "");
const cleanName = (name: string) => String(name || "you").replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 16) || "you";
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function createMatches() {
  const rel = relayer();
  const ai = privateKeyToAccount(requireKey("MEMPIRE_AI_KEY"));
  const coachKey = process.env.MEMPIRE_COACH_KEY as Hex | undefined;
  const coach = coachKey ? privateKeyToAccount(coachKey) : undefined;
  const relSdk = createFhe(rel.account); // public decryption + encrypting the AI's inputs (bound to the relayer)
  let aiSdkCache: ZamaSDK | undefined;
  const aiSdk = () => (aiSdkCache ??= createFhe(ai));
  let coachSdkCache: ZamaSDK | undefined;
  const coachSdk = () => (coachSdkCache ??= createFhe(coach!));
  const matches = new Map<string, Internal>();

  // Player names, kept across restarts for the leaderboard.
  const namesFile = join(STATE_DIR, "players.json");
  const names = new Map<string, string>();
  try {
    for (const [a, n] of Object.entries(JSON.parse(readFileSync(namesFile, "utf8")) as Record<string, string>)) names.set(a.toLowerCase(), n);
  } catch {
    /* first run */
  }
  names.set(ai.address.toLowerCase(), AI_NAME);
  function remember(address: Address, name: string) {
    if (same(address, ai.address)) return;
    names.set(address.toLowerCase(), name);
    try {
      mkdirSync(STATE_DIR, { recursive: true });
      writeFileSync(namesFile, JSON.stringify(Object.fromEntries(names), null, 1));
    } catch (e) {
      console.warn(`[relay] names not saved: ${(e as Error).message}`);
    }
  }

  const touch = (it: Internal) => {
    it.updatedAt = Date.now();
    it.wake?.();
  };
  const tx = (it: Internal, label: string, w: Written) => {
    it.m.txs.push({ label, hash: w.hash, gas: Number(w.gas), at: Date.now() });
    console.log(`[match ${it.m.id}] ${label}: ${w.hash} (gas ${w.gas})`);
    touch(it);
  };
  const deadlineS = () => BigInt(Math.floor(Date.now() / 1000) + 900);
  const chainId = (it: Internal) => {
    if (!it.m.matchId) throw new Error("This match isn't on-chain yet (waiting for a friend to join)");
    return BigInt(it.m.matchId);
  };

  function get(id: string): Internal {
    const it = matches.get(String(id));
    if (!it) throw new Error("Match not found");
    return it;
  }

  function fail(it: Internal, e: unknown) {
    const msg = errMsg(e);
    console.error(`[match ${it.m.id}] ${msg}`);
    it.m.phase = "error";
    it.m.error = msg;
    touch(it);
    saveProof(it);
  }

  function saveProof(it: Internal) {
    if (!it.m.matchId) return;
    try {
      mkdirSync(PROOF_DIR, { recursive: true });
      const out = {
        ...it.m,
        contract: DOMAIN.verifyingContract,
        chainId: DOMAIN.chainId,
        aiDeck: it.m.mode === "ai" ? it.aiDeck : undefined,
        aiDecisions: it.aiLog,
        // Only that a tip was given: the hand the coach read, and the tip that names its cards, are the player's secret
        // (they consented to the coach reading it, not to publication).
        coach: it.coachLog.map(({ seat, wave, tip }) => ({ seat, wave, source: tip.source })),
        savedAt: new Date().toISOString(),
      };
      writeFileSync(join(PROOF_DIR, `match-${it.m.matchId}.json`), JSON.stringify(out, null, 2) + "\n");
    } catch (e) {
      console.warn(`[match ${it.m.id}] proof not saved: ${(e as Error).message}`);
    }
  }

  /** Wait until `cond` holds, waking on any state change or every `ms`. */
  async function waitFor(it: Internal, cond: () => boolean | Promise<boolean>, ms = 3000) {
    while (!(await cond())) {
      await new Promise<void>((r) => {
        const t = setTimeout(r, ms);
        it.wake = () => {
          clearTimeout(t);
          r();
        };
      });
      it.wake = undefined;
    }
  }

  // ------------------------------------------------------------------ AI seat

  async function submitAiDeck(it: Internal) {
    const id = chainId(it);
    const enc = await encryptU8s(relSdk, rel.address, it.aiDeck);
    const deadline = deadlineS();
    const cardsHash = keccak256(concat(enc.handles));
    const sig = await ai.signTypedData({ domain: DOMAIN, types: TYPES, primaryType: "Deck", message: { matchId: id, seat: 1, cardsHash, deadline } });
    it.deckSent[1] = true;
    const w = await rel.write("submitDeck", [id, 1, enc.handles, enc.proof, deadline, sig]);
    it.m.decked[1] = true;
    tx(it, "AI deck (encrypted, FHE dedupe + shuffle + deal)", w);
  }

  async function aiSeal(it: Internal, wave: number) {
    const id = chainId(it);
    const { hand, next } = await handOf(id, 1);
    const clear = await userDecrypt(aiSdk(), [...hand, next]);
    const handIds = hand.map((h) => clear.get(h)!);
    const board = replay(it.m.seed, undefined, it.m.waves, wave * WAVE_TICKS);
    const plan = decide(board, 1, handIds);
    const trap = aiTrap(it.m.waves);
    it.aiLog.push({ wave, hand: handIds, next: clear.get(next)!, plan: `${plan.why}; ambush ${seenFrom(0, LANE_NAMES[trap])} lane (as the human sees it)` });
    const enc = await encryptU8s(relSdk, rel.address, [...plan.plays, trap]);
    const deadline = deadlineS();
    const sig = await ai.signTypedData({
      domain: DOMAIN,
      types: TYPES,
      primaryType: "Seal",
      message: { matchId: id, wave, seat: 1, playA: enc.handles[0], playB: enc.handles[1], trap: enc.handles[2], deadline },
    });
    const w = await rel.write("seal", [id, wave, 1, [enc.handles[0], enc.handles[1], enc.handles[2]], enc.proof, deadline, sig]);
    it.m.sealed[1] = true;
    tx(it, `wave ${wave + 1}: AI seal (encrypted)${resolved(w)}`, w);
  }

  function aiTaunt(it: Internal, wave: number) {
    const board = replay(it.m.seed, undefined, it.m.waves, wave * WAVE_TICKS);
    const last = it.m.waves[wave - 1];
    void taunt({
      wave,
      crowns: crownsOf(board),
      towers: board.towers.map((t) => t.hp),
      lastPlays: last ? describePlays(last.cards, last.spots) : "",
      aiName: AI_NAME,
      revealed: it.m.waves.slice(0, wave).flatMap((w) => w.cards),
    }).then((text) => {
      if (text) {
        it.m.taunts.push({ wave, text });
        touch(it);
      }
    });
  }

  // ------------------------------------------------------------------ coach

  /** The coach decrypts this seat's hand (possible only after the seat's on-chain consent) and suggests plays. */
  async function coachWave(it: Internal, seat: 0 | 1, wave: number) {
    if (!coach || !it.coachOn[seat] || it.coach[seat]?.wave === wave) return;
    try {
      const id = chainId(it);
      const { hand, next } = await handOf(id, seat);
      const clear = await userDecrypt(coachSdk(), [...hand, next]);
      if (!it.coachOn[seat] || it.m.wave !== wave || it.m.phase !== "sealing") return;
      const handIds = hand.map((h) => clear.get(h)!);
      const board = replay(it.m.seed, undefined, it.m.waves, wave * WAVE_TICKS);
      const plan = decide(board, seat, handIds);
      const plays = plan.picks.map((p) => ({ slot: p.slot, spot: p.spot }));
      const spotName = (card: number, spot: number) => seenFrom(seat as 0 | 1, (ROSTER[card].archetype === Archetype.Spell ? SPELL_SPOT_NAMES : UNIT_SPOT_NAMES)[spot]); // the coached player's own left/right
      const pickText = plan.picks.map((p) => `${ROSTER[p.card].ticker} (slot ${p.slot + 1}) at ${spotName(p.card, p.spot)}`).join(", then ") || "save elixir this wave";
      const text = await coachTip({
        wave,
        hand: handIds.map((c) => ROSTER[c].ticker),
        next: ROSTER[clear.get(next)!]?.ticker ?? "?",
        crowns: crownsOf(board),
        towers: board.towers.map((t) => t.hp),
        seat,
        suggestion: pickText,
      });
      const tip: Coach = text ? { wave, plays, text, source: "haiku" } : { wave, plays, text: `Coach: ${pickText} (${plan.why}).`, source: "heuristic" };
      it.coach[seat] = tip;
      it.coachLog.push({ seat, wave, hand: handIds, next: clear.get(next)!, tip });
      touch(it);
    } catch (e) {
      console.warn(`[match ${it.m.id}] coach failed: ${errMsg(e)}`);
    }
  }

  // ------------------------------------------------------------------ lifecycle

  async function run(it: Internal) {
    const m = it.m;
    try {
      const id = chainId(it);
      await it.decksDone;
      // Both decks dealt: the contract opens wave 1.
      await waitFor(it, async () => (await getMatch(id)).phase !== Phase.Deck, 4000);

      for (let wave = 0; wave < (m.suddenDeath ? MAX_WAVES : TOTAL_WAVES); wave++) {
        const c = await getMatch(id);
        if (c.phase !== Phase.Sealing || c.wave !== wave) throw new Error(`expected wave ${wave + 1} to be open on-chain (phase ${c.phase}, wave ${c.wave})`);
        m.wave = wave;
        m.sealed = [false, false];
        m.deadline = (Number(c.waveAt) + WAVE_WINDOW_S) * 1000;
        m.phase = "sealing";
        touch(it);
        for (const s of [0, 1] as const) void coachWave(it, s, wave);
        if (m.seats[1].bot) {
          aiTaunt(it, wave);
          await aiSeal(it, wave);
        }

        // Wait for the human seals (the second one resolves the wave), or close the wave once the window has passed.
        await waitFor(it, () => (m.sealed[0] && m.sealed[1]) || Date.now() > m.deadline! + 5000);
        if (!(m.sealed[0] && m.sealed[1])) {
          for (let i = 0; ; i++) {
            try {
              tx(it, `wave ${wave + 1}: closeWave (missing seal plays nothing, FHE resolve)`, await rel.write("closeWave", [id], { latest: true }));
              break;
            } catch (e) {
              if ((await getMatch(id)).phase !== Phase.Sealing) break;
              if (i > 20) throw e;
              await sleep(6000);
            }
          }
        }
        await waitFor(it, async () => (await getMatch(id)).phase === Phase.Revealing, 2000);

        // Reveal: the KMS decrypts only each play's card and spot, with a proof the contract checks.
        m.phase = "revealing";
        m.deadline = undefined;
        touch(it);
        const hs = await pendingHandles(id);
        const r = await publicDecrypt(relSdk, hs);
        const v = hs.map((h) => Number(r.clearValues[h]));
        tx(it, `wave ${wave + 1}: reveal (KMS proof)`, await rel.write("publishWave", [id, wave, r.abiEncodedClearValues, r.decryptionProof]));
        m.waves.push({ cards: [v[0], v[2], v[4], v[6]], spots: [v[1], v[3], v[5], v[7]] });
        touch(it);

        const n = m.waves.length;
        const last = n === (m.suddenDeath ? MAX_WAVES : TOTAL_WAVES);
        const board = replay(m.seed, undefined, m.waves, last ? resultTick(n) : n * WAVE_TICKS);
        if (board.phase === "ended") break; // a king fell: settle now
        if (last && n === TOTAL_WAVES && needsSuddenDeath(board)) {
          tx(it, "crowns level: sudden death", await rel.write("extendSuddenDeath", [id]));
          m.suddenDeath = true;
          touch(it);
        }
      }

      // Settle: the deterministic engine's result, replayable by anyone from the WaveRevealed events.
      m.phase = "settling";
      touch(it);
      const final = finalResult(replay(m.seed, undefined, m.waves, resultTick(m.waves.length)));
      tx(it, final.winner < 2 ? "settle (+ FHE-random Gems to the winner)" : "settle (draw)", await rel.write("settle", [id, final.winner, final.crowns[0], final.crowns[1], final.hash]));
      m.result = { winner: final.winner, crowns: final.crowns, finalHash: final.hash };
      touch(it);

      if (final.winner < 2) {
        const humanWon = !m.seats[final.winner].bot;
        if (humanWon) m.phase = "chest";
        touch(it);
        const [card, roll] = await chestHandles(id);
        const r = await publicDecrypt(relSdk, [card, roll]);
        tx(it, `${humanWon ? `${m.seats[final.winner].name}'s` : "AI"} chest (FHE random, KMS proof)`, await rel.write("publishChest", [id, r.abiEncodedClearValues, r.decryptionProof]));
        const after = await getMatch(id);
        if (humanWon) m.chest = { card: Number(after.chestCard), rarity: Number(after.chestRarity) };
      }
      m.phase = "over";
      touch(it);
      saveProof(it);
    } catch (e) {
      fail(it, e);
    }
  }

  /** Put the match on-chain (both seats known) and start it. */
  async function start(it: Internal) {
    const w = await rel.write("createMatch", [it.m.seats[0].address, it.m.seats[1].address]);
    const ev = w.logs.find((l) => l.eventName === "MatchCreated");
    if (!ev) throw new Error("MatchCreated event missing");
    const args = ev.args as { matchId: bigint; seed: number };
    it.m.matchId = args.matchId.toString();
    if (!it.m.id) it.m.id = it.m.matchId; // AI matches are keyed by their on-chain id
    it.m.seed = Number(args.seed);
    it.m.phase = "deck";
    tx(it, "createMatch", w);
    if (it.m.seats[1].bot) {
      it.decksDone = submitAiDeck(it);
      it.decksDone.catch((e) => fail(it, e));
    }
    void run(it);
  }

  function seatOf(it: Internal, address: string): 0 | 1 {
    const i = it.m.seats.findIndex((s) => !s.bot && s.address !== zeroAddress && same(s.address, address));
    if (i < 0) throw new Error("You're not in this match");
    return i as 0 | 1;
  }

  function newLobbyCode(): string {
    const A = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    for (;;) {
      const code = [...randomBytes(6)].map((x) => A[x % A.length]).join("");
      if (!matches.has(code)) return code;
    }
  }

  /** A finished match from an earlier relay process, served from its proof file (public fields only). */
  function archived(id: string): MatchView {
    if (!/^\d{1,9}$/.test(String(id))) throw new Error("Match not found");
    let raw: string;
    try {
      raw = readFileSync(join(PROOF_DIR, `match-${id}.json`), "utf8");
    } catch {
      throw new Error("Match not found");
    }
    const p = JSON.parse(raw) as Match & { aiDeck?: unknown; aiDecisions?: unknown; coach?: unknown; contract?: string; savedAt?: string; chainId?: number };
    if (p.contract && !same(p.contract, DOMAIN.verifyingContract)) throw new Error("Match not found");
    const { aiDeck: _d, aiDecisions: _a, coach: _c, contract: _k, savedAt: _s, chainId: _i, ...m } = p;
    return m as Match;
  }

  function view(it: Internal, requester?: string): MatchView {
    if (!requester || !coach) return it.m;
    const seat = it.m.seats.findIndex((s) => !s.bot && s.address !== zeroAddress && same(s.address, requester));
    if (seat < 0) return it.m;
    return { ...it.m, coachOn: it.coachOn[seat], coachAddress: coach.address, ...(it.coachOn[seat] && it.coach[seat] ? { coach: it.coach[seat] } : {}) };
  }

  // ------------------------------------------------------------------ API

  return {
    relayer: rel.address,
    ai: ai.address,
    coach: coach?.address,
    names,

    /** A new match. "ai": createMatch on-chain now and the AI's encrypted deck goes in right away. "friend": a lobby. */
    async create(address: Address, name: string, mode: "ai" | "friend" = "ai"): Promise<Match> {
      if (same(address, ai.address) || same(address, rel.address) || same(address, zeroAddress)) throw new Error("Use your own address");
      const nm = cleanName(name);
      remember(address, nm);
      const now = Date.now();
      const it: Internal = {
        m: {
          id: "",
          mode,
          phase: "lobby",
          seed: 0,
          seats: [{ address, name: nm, bot: false }, mode === "ai" ? { address: ai.address, name: AI_NAME, bot: true } : { address: zeroAddress, name: "", bot: false }],
          decked: [false, false],
          wave: 0,
          waves: [],
          sealed: [false, false],
          suddenDeath: false,
          taunts: [],
          emotes: [],
          txs: [],
          createdAt: now,
        },
        aiDeck: AI_DECKS[Math.floor(Math.random() * AI_DECKS.length)],
        decksDone: Promise.resolve(),
        deckSent: [false, false],
        coachOn: [false, false],
        coach: [undefined, undefined],
        aiLog: [],
        coachLog: [],
        updatedAt: now,
      };
      if (mode === "friend") {
        it.m.id = newLobbyCode();
        matches.set(it.m.id, it);
        return it.m;
      }
      await start(it);
      matches.set(it.m.id, it);
      return it.m;
    },

    /** A friend joins a lobby: only now is the match created on-chain (both seat addresses are fixed there). */
    async join(id: string, address: Address, name: string): Promise<Match> {
      const it = get(id);
      if (it.m.mode !== "friend") throw new Error("Not a friend match");
      if (same(it.m.seats[0].address, address)) throw new Error("You can't join your own match: share the code with a friend");
      if (it.m.seats[1].address !== zeroAddress) {
        if (same(it.m.seats[1].address, address)) return it.m;
        throw new Error("This match is full");
      }
      if (same(address, ai.address) || same(address, rel.address)) throw new Error("Use your own address");
      const nm = cleanName(name);
      remember(address, nm);
      it.m.seats[1] = { address, name: nm, bot: false };
      touch(it);
      try {
        await start(it);
      } catch (e) {
        it.m.seats[1] = { address: zeroAddress, name: "", bot: false };
        touch(it);
        throw e;
      }
      return it.m;
    },

    /** A human's encrypted deck: the browser encrypted it bound to the relayer and signed the 8 handles. */
    async deck(id: string, address: Address, handles: Hex[], proof: Hex, deadline: bigint, sig: Hex): Promise<Match> {
      const it = get(id);
      const seat = seatOf(it, address);
      if (!["deck", "dealing"].includes(it.m.phase) || it.deckSent[seat]) throw new Error(it.deckSent[seat] ? "Deck already submitted" : "Decks aren't open");
      if (handles.length !== 8) throw new Error("A deck is 8 encrypted cards");
      it.deckSent[seat] = true;
      if (it.deckSent[0] && it.deckSent[1]) it.m.phase = "dealing";
      touch(it);
      try {
        const w = await rel.write("submitDeck", [chainId(it), seat, handles, proof, deadline, sig]);
        it.m.decked[seat] = true;
        tx(it, `${it.m.seats[seat].name}'s deck (encrypted, FHE dedupe + shuffle + deal)`, w);
      } catch (e) {
        it.deckSent[seat] = false;
        if (it.m.phase === "dealing") it.m.phase = "deck";
        touch(it);
        throw e;
      }
      return it.m;
    },

    /** A human's two sealed plays for the current wave (encrypted bound to the relayer, EIP-712 signed). */
    async seal(id: string, address: Address, wave: number, playA: Hex, playB: Hex, trap: Hex, proof: Hex, deadline: bigint, sig: Hex): Promise<Match> {
      const it = get(id);
      const seat = seatOf(it, address);
      const m = it.m;
      if (m.phase !== "sealing") throw new Error("Sealing isn't open");
      if (wave !== m.wave) throw new Error(`Wrong wave: wave ${m.wave + 1} is open`);
      if (m.sealed[seat]) throw new Error("You already sealed this wave");
      m.sealed[seat] = true;
      touch(it);
      try {
        const w = await rel.write("seal", [chainId(it), wave, seat, [playA, playB, trap], proof, deadline, sig]);
        tx(it, `wave ${wave + 1}: ${m.seats[seat].name}'s seal (encrypted)${resolved(w)}`, w);
      } catch (e) {
        m.sealed[seat] = false;
        touch(it);
        throw e;
      }
      return m;
    },

    /** Coach consent: the seat signs Coach(matchId, seat, coach, on, deadline); setCoach grants the coach key its hand. */
    async setCoach(id: string, address: Address, on: boolean, deadline: bigint, sig: Hex): Promise<MatchView> {
      if (!coach) throw new Error("Setup required: MEMPIRE_COACH_KEY is missing on the relay");
      const it = get(id);
      const seat = seatOf(it, address);
      const w = await rel.write("setCoach", [chainId(it), seat, coach.address, on, deadline, sig]);
      tx(it, `${it.m.seats[seat].name} ${on ? "opted the coach in (ACL grant)" : "opted the coach out"}`, w);
      it.coachOn[seat] = on;
      if (!on) it.coach[seat] = undefined;
      else if (it.m.phase === "sealing") void coachWave(it, seat, it.m.wave);
      touch(it);
      return view(it, address);
    },

    emote(id: string, address: Address, emote: string): Match {
      const it = get(id);
      const seat = seatOf(it, address);
      if (!(EMOTES as readonly string[]).includes(emote)) throw new Error(`Unknown emote: use one of ${EMOTES.join(", ")}`);
      const recent = it.m.emotes.filter((e) => e.seat === seat && Date.now() - e.at < 2000).length;
      if (recent >= 2) throw new Error("Slow down");
      it.m.emotes.push({ seat, emote, at: Date.now() });
      if (it.m.emotes.length > 100) it.m.emotes.splice(0, it.m.emotes.length - 100);
      const foe = (1 - seat) as 0 | 1;
      if (it.m.seats[foe].bot && Math.random() < 0.4) {
        setTimeout(() => {
          it.m.emotes.push({ seat: foe, emote: EMOTES[Math.floor(Math.random() * EMOTES.length)], at: Date.now() });
          touch(it);
        }, 1200 + Math.floor(Math.random() * 1500));
      }
      touch(it);
      return it.m;
    },

    get(id: string, requester?: string): MatchView {
      if (matches.has(String(id))) return view(get(id), requester);
      return archived(id);
    },

    list(address: string) {
      const rows = [...matches.values()]
        .filter((it) => it.m.seats.some((s) => same(s.address, address)))
        .sort((a, b) => b.m.createdAt - a.m.createdAt)
        .slice(0, 20)
        .map((it) => {
          const mySeat = it.m.seats.findIndex((s) => same(s.address, address));
          const foe = it.m.seats[1 - mySeat];
          return { id: it.m.id, matchId: it.m.matchId ?? null, mode: it.m.mode, foe: foe.name || "(waiting)", foeAddress: foe.address, phase: it.m.phase, winner: it.m.result?.winner ?? null, mySeat, at: it.m.createdAt };
        });
      return { rows };
    },

    stats() {
      return { matches: matches.size, live: [...matches.values()].filter((i) => !["over", "error", "lobby"].includes(i.m.phase)).length };
    },
  };
}

export { NONE };
