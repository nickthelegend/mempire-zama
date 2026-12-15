/**
 * Matches: a human (seat 0) against the AI seat or a friend (seat 1), every move on Sepolia.
 *
 * On-chain (MempireArena, Zama FHEVM): both encrypted decks, the FHE duplicate check, shuffle and deal, every sealed
 * wave, the FHE resolution of each play out of the hidden hand, the KMS-proven reveals, the result, the chest and the
 * winner's encrypted Gems (ERC-7984). Here: the AI seat's decisions, the opt-in coach, emotes, replaying the
 * deterministic battle to settle it, and the HTTP-facing match state.
 *
 * What this relay can and cannot see: it holds the AI seat's key, so it can decrypt the AI's own hand. It holds the
 * coach key, which can decrypt a seat's hand only after that seat signs a Coach consent on-chain, and (contract rule)
 * only once the other seat has sealed that wave. It can never decrypt a human's deck, hand or sealed plays otherwise:
 * the FHE ACL grants those to the player's address only, and a play's card and spot become public only after both
 * seats have sealed. Since v4 it never even carries them: each seat sends its own deck and seals (their input proofs are
 * bound to the seat's address), and the relay only tops up the seat's gas and watches the chain.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Address, type Hex, concat, keccak256, recoverMessageAddress, toHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { ZamaSDK } from "@zama-fhe/sdk";
import {
  AI_DECKS, MAX_WAVES, NONE, ROSTER, TOTAL_WAVES, WAVE_TICKS, type Wave, crownsOf, finalResult, needsSuddenDeath, replay,
  resultTick, SPELL_SPOT_NAMES, UNIT_SPOT_NAMES, Archetype, LANE_NAMES, seenFrom,
} from "@mempire/sim";

import { aiTrap, coachTip, decide, describePlays, taunt } from "./ai.ts";
import { DECK_WINDOW_S, DOMAIN, Phase, REVIEW_WINDOW_S, WAVE_WINDOW_S, chestHandles, getMatch, handOf, makeWriter, waveOf, pendingHandles, relayer, syncHead, verifySeatTx, type Written } from "./chain.ts";
import { PROOF_DIR, STATE_DIR, requireKey } from "./config.ts";
import { createFhe, encryptU8s, publicDecrypt, userDecrypt } from "./fhe.ts";

export type MatchPhase = "lobby" | "deck" | "dealing" | "sealing" | "revealing" | "settling" | "review" | "chest" | "over" | "error";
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
  /** v5: the relayer only proposes the result; the losing seat signs it off (or disputes) from its own key. */
  review?: { until: number; accepted: [boolean, boolean]; disputed?: boolean; finalized?: boolean };
  /** Ended by timeout (a deck never came, or nobody settled): nothing was paid. */
  voided?: boolean;
  chest?: { card: number; rarity: number };
  taunts: { wave: number; text: string }[];
  emotes: { seat: 0 | 1; emote: string; at: number }[];
  txs: Tx[];
  createdAt: number;
};
/** What a seat signs (EIP-191) to read its own coach tips: the tips name cards in its hand. */
export const coachMessage = (matchId: string, address: string) => `Mempire: show my coach tips for match ${matchId} (${address.toLowerCase()})`;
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
  const aiW = makeWriter(ai); // the AI seat sends its own deck and seals, like any player
  void rel.fund(ai.address).catch((e) => console.warn(`[relay] AI gas top-up failed: ${errMsg(e)}`));
  const coachKey = process.env.MEMPIRE_COACH_KEY as Hex | undefined;
  // One coach key per seat (the contract refuses one coach for both seats, so a tip can never carry the other hand).
  const coaches = coachKey ? ([privateKeyToAccount(coachKey), privateKeyToAccount(keccak256(concat([coachKey, toHex("mempire-coach-seat-1")])))] as const) : undefined;
  const coach = coaches?.[0];
  const relSdk = createFhe(rel.account); // public decryption
  let aiSdkCache: ZamaSDK | undefined;
  const aiSdk = () => (aiSdkCache ??= createFhe(ai));
  const coachSdkCache: (ZamaSDK | undefined)[] = [undefined, undefined];
  const coachSdk = (seat: 0 | 1) => (coachSdkCache[seat] ??= createFhe(coaches![seat]));
  const matches = new Map<string, Internal>();
  const provenSigs = new Set<string>();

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

  // Live matches are saved on every change, so a relay restart resumes them from the chain instead of dropping them.
  const liveDir = join(STATE_DIR, "live");
  const pending = new Set<Internal>();
  let flushT: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    flushT = undefined;
    for (const it of pending) {
      const f = join(liveDir, `${it.m.id}.json`);
      try {
        mkdirSync(liveDir, { recursive: true });
        if (it.m.phase === "over" || it.m.phase === "error") rmSync(f, { force: true });
        else writeFileSync(f, JSON.stringify({ contract: DOMAIN.verifyingContract, m: it.m, aiDeck: it.aiDeck, deckSent: it.deckSent, coachOn: it.coachOn, aiLog: it.aiLog, coachLog: it.coachLog }));
      } catch (e) {
        console.warn(`[match ${it.m.id}] live state not saved: ${(e as Error).message}`);
      }
    }
    pending.clear();
  }
  const touch = (it: Internal) => {
    it.updatedAt = Date.now();
    it.wake?.();
    if (it.m.id) {
      pending.add(it);
      flushT ??= setTimeout(flush, 500);
    }
  };
  const tx = (it: Internal, label: string, w: Written) => {
    it.m.txs.push({ label, hash: w.hash, gas: Number(w.gas), at: Date.now() });
    console.log(`[match ${it.m.id}] ${label}: ${w.hash} (gas ${w.gas})`);
    touch(it);
  };
  const chainId = (it: Internal) => {
    if (!it.m.matchId) throw new Error("This match isn't on-chain yet (waiting for a friend to join)");
    return BigInt(it.m.matchId);
  };

  function get(id: string): Internal {
    const it = matches.get(String(id));
    if (!it) throw new Error("Match not found");
    return it;
  }

  /** Plain words for the failures a player can actually hit; the raw message stays in the relay log. */
  function friendly(raw: string): string {
    const rules: [RegExp, string][] = [
      [/insufficient funds|exceeds the balance/i, "The relayer is out of Sepolia ETH for gas. Setup required: top it up, then start a new battle."],
      [/NOT_ENTITLED|not entitled/i, "The Zama KMS refused a decryption this key isn't allowed to read."],
      [/relayer|KMS|gateway|decrypt/i, "Zama's decryption service didn't answer in time. Your moves are safe on-chain; start a rematch to keep playing."],
      [/BadPhase|0x301c306b|BadWave|0x9760fdab/i, "The chain moved on before this step landed (another transaction got there first)."],
      [/timeout|timed out|fetch failed|ECONN|503|502|429/i, "The Sepolia RPC stopped answering for a while. Your moves are safe on-chain; start a rematch to keep playing."],
    ];
    const hit = rules.find(([re]) => re.test(raw));
    return hit ? hit[1] : raw;
  }

  function fail(it: Internal, e: unknown) {
    const raw = errMsg(e);
    const msg = friendly(raw);
    if (msg !== raw) console.error(`[match ${it.m.id}] raw: ${raw}`);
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
    await rel.fund(ai.address);
    const enc = await encryptU8s(relSdk, ai.address, it.aiDeck);
    it.deckSent[1] = true;
    const w = await aiW.write("submitDeck", [id, 1, enc.handles, enc.proof]);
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
    const enc = await encryptU8s(relSdk, ai.address, [...plan.plays, trap]);
    const w = await aiW.write("seal", [id, wave, 1, [enc.handles[0], enc.handles[1], enc.handles[2]], enc.proof]);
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
      const clear = await userDecrypt(coachSdk(seat), [...hand, next]);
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

  /**
   * Drive a match by following the chain: every step reads the on-chain phase first, so a relay that restarts mid-match
   * picks up exactly where the contract is (waves already revealed are read back with waveOf).
   */
  async function run(it: Internal, resume = false) {
    const m = it.m;
    try {
      const id = chainId(it);
      if (resume) {
        await syncHead();
        const c = await getMatch(id);
        const waves: Wave[] = [];
        for (let w = 0; w < Number(c.wave) && c.phase !== Phase.Deck; w++) {
          const [cards, spots] = await waveOf(id, w);
          waves.push({ cards: cards.map(Number), spots: spots.map(Number) });
        }
        m.waves = waves;
        m.suddenDeath = Number(c.waves) > TOTAL_WAVES;
        m.decked = [c.dealt[0], c.dealt[1]];
        if (m.seats[1].bot && c.phase === Phase.Deck && !c.dealt[1] && !it.deckSent[1]) it.decksDone = submitAiDeck(it);
        console.log(`[match ${m.id}] resumed at on-chain phase ${c.phase}, ${waves.length} waves revealed`);
        touch(it);
      }
      await it.decksDone;
      // Both decks dealt (each seat sends its own): the contract opens wave 1.
      let voidedAt = false;
      await waitFor(it, async () => {
        await syncHead();
        const c = await getMatch(id);
        for (const s of [0, 1] as const) if (c.dealt[s] && !it.m.decked[s]) {
          it.m.decked[s] = true;
          touch(it);
        }
        if (c.phase !== Phase.Deck) return true;
        // A deck that never comes (a friend who never sent theirs, a closed tab): anyone may void the match after
        // DECK_WINDOW, and the relay does, so nobody waits forever.
        const until = (Number(c.createdAt) + DECK_WINDOW_S) * 1000;
        if (m.deadline !== until) {
          m.deadline = until;
          touch(it);
        }
        if (Date.now() > until + 5000) {
          tx(it, "void: a deck never arrived (nothing paid)", await rel.write("voidMatch", [id], { latest: true }));
          voidedAt = true;
          return true;
        }
        return false;
      }, 4000);
      if (voidedAt) {
        m.voided = true;
        m.deadline = undefined;
        m.phase = "over";
        touch(it);
        return;
      }

      const ended = () => m.waves.length > 0 && replay(m.seed, undefined, m.waves, m.waves.length * WAVE_TICKS).phase === "ended";
      for (;;) {
        await syncHead();
        const c = await getMatch(id);
        const wave = Number(c.wave);

        if (c.phase === Phase.Sealing) {
          if (ended()) break; // a king fell in the last revealed wave: settle now
          m.wave = wave;
          m.sealed = [c.sealedBy[0], c.sealedBy[1]];
          m.deadline = (Number(c.waveAt) + WAVE_WINDOW_S) * 1000;
          m.phase = "sealing";
          touch(it);
          for (const s of [0, 1] as const) void coachWave(it, s, wave);
          if (m.seats[1].bot && !c.sealedBy[1]) {
            if (!m.taunts.some((t) => t.wave === wave)) aiTaunt(it, wave);
            await aiSeal(it, wave);
          }

          // Wait for the human seals, sent by the players themselves (the second one resolves the wave), or close the
          // wave once the window has passed. The chain is the source of truth: a seal the browser didn't report counts.
          let open = true;
          await waitFor(it, async () => {
            if (m.sealed[0] && m.sealed[1]) return true;
            await syncHead();
            const c = await getMatch(id);
            if (c.phase !== Phase.Sealing || Number(c.wave) !== wave) {
              open = false;
              m.sealed = [true, true];
              touch(it);
              return true;
            }
            for (const s of [0, 1] as const) if (c.sealedBy[s] && !m.sealed[s]) {
              m.sealed[s] = true;
              touch(it);
            }
            return Date.now() > m.deadline! + 5000;
          }, 3000);
          if (open && !(m.sealed[0] && m.sealed[1])) {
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
          await waitFor(it, async () => {
            await syncHead();
            return (await getMatch(id)).phase !== Phase.Sealing;
          }, 2000);
          continue;
        }

        if (c.phase === Phase.Revealing) {
          // Reveal: the KMS decrypts only each play's card and spot, with a proof the contract checks.
          m.wave = wave;
          m.phase = "revealing";
          m.sealed = [true, true];
          m.deadline = undefined;
          touch(it);
          const hs = await pendingHandles(id);
          const r = await publicDecrypt(relSdk, hs);
          const v = hs.map((h) => Number(r.clearValues[h]));
          // A lagging RPC node can simulate this against state from before the wave closed (BadPhase). Retry at the
          // latest head while the chain still says this wave is waiting for its reveal; stop if it moved on.
          for (let i = 0; ; i++) {
            try {
              tx(it, `wave ${wave + 1}: reveal (KMS proof)`, await rel.write("publishWave", [id, wave, r.abiEncodedClearValues, r.decryptionProof], { latest: i > 0 }));
              break;
            } catch (e) {
              await syncHead();
              const now = await getMatch(id);
              if (now.phase !== Phase.Revealing || Number(now.wave) !== wave || i > 20) throw e;
              await sleep(6000);
            }
          }
          m.waves = m.waves.slice(0, wave);
          m.waves.push({ cards: [v[0], v[2], v[4], v[6]], spots: [v[1], v[3], v[5], v[7]] });
          touch(it);
          continue;
        }

        if (c.phase === Phase.Settling && Number(c.waves) === TOTAL_WAVES && !ended()) {
          const board = replay(m.seed, undefined, m.waves, resultTick(m.waves.length));
          if (needsSuddenDeath(board)) {
            tx(it, "crowns level: sudden death", await rel.write("extendSuddenDeath", [id]));
            m.suddenDeath = true;
            touch(it);
            continue;
          }
        }
        break;
      }

      // Settle: the deterministic engine's result, replayable by anyone from the WaveRevealed events.
      const final = finalResult(replay(m.seed, undefined, m.waves, resultTick(m.waves.length)));
      let c = await getMatch(id);
      if (c.phase === Phase.Settling || c.phase === Phase.Sealing) {
        m.phase = "settling";
        m.deadline = undefined;
        touch(it);
        tx(it, final.winner < 2 ? "propose the result (paid on the loser's sign-off, or after a 10-min dispute window)" : "propose a draw", await rel.write("settle", [id, final.winner, final.crowns[0], final.crowns[1], final.hash]));
        c = await getMatch(id);
      }
      const winner = Number(c.winner) as 0 | 1 | 2;
      m.result = { winner, crowns: [Number(c.crowns0), Number(c.crowns1)], finalHash: c.finalHash as Hex };
      touch(it);

      // Review: the losing seat (both for a draw) replays the public waves itself and signs off, or disputes. The AI
      // seat signs off a result it lost straight away (its key is held by the relay); a human signs from the result screen, and if
      // nobody answers the relay finalises once REVIEW_WINDOW is over.
      if (c.phase === Phase.Review) {
        m.phase = "review";
        m.review = { until: (Number(c.settledAt) + REVIEW_WINDOW_S) * 1000, accepted: [c.accepted[0], c.accepted[1]] };
        touch(it);
        for (const s of [0, 1] as const) {
          if (m.seats[s].bot && s !== winner && !c.accepted[s]) {
            tx(it, `${m.seats[s].name} signs off the result it lost (key held by the relay)`, await aiW.write("accept", [id, s]));
          }
        }
        await waitFor(it, async () => {
          await syncHead();
          const k = await getMatch(id);
          const acc: [boolean, boolean] = [k.accepted[0], k.accepted[1]];
          if (acc[0] !== m.review!.accepted[0] || acc[1] !== m.review!.accepted[1]) {
            m.review = { ...m.review!, accepted: acc };
            touch(it);
          }
          if (k.phase !== Phase.Review) return true;
          if (Date.now() > m.review!.until + 5000) {
            tx(it, "finalize: review window passed with no dispute", await rel.write("finalize", [id], { latest: true }));
            return true;
          }
          return false;
        }, 3000);
        c = await getMatch(id);
        m.review = { ...m.review, accepted: [c.accepted[0], c.accepted[1]], disputed: c.disputed, finalized: !c.disputed };
        touch(it);
      }
      if (c.disputed) {
        m.phase = "over";
        touch(it);
        saveProof(it);
        return;
      }

      if (winner < 2) {
        const humanWon = !m.seats[winner].bot;
        if (humanWon) m.phase = "chest";
        touch(it);
        if (c.phase !== Phase.Over) {
          const [card, roll] = await chestHandles(id);
          const r = await publicDecrypt(relSdk, [card, roll]);
          tx(it, `${humanWon ? `${m.seats[winner].name}'s` : "AI"} chest (FHE random, KMS proof)`, await rel.write("publishChest", [id, r.abiEncodedClearValues, r.decryptionProof]));
        }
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

  function view(it: Internal, requester?: string, proven = false): MatchView {
    if (!requester || !coach) return it.m;
    const seat = it.m.seats.findIndex((s) => !s.bot && s.address !== zeroAddress && same(s.address, requester));
    if (seat < 0) return it.m;
    // The tip names cards in the seat's hand, so it is only served to a request signed by that seat's key.
    return { ...it.m, coachOn: it.coachOn[seat], coachAddress: coaches![seat].address, ...(proven && it.coachOn[seat] && it.coach[seat] ? { coach: it.coach[seat] } : {}) };
  }

  // ------------------------------------------------------------------ API

  // Resume the matches that were live when the relay last stopped.
  try {
    for (const f of readdirSync(liveDir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const { contract: c, ...saved } = JSON.parse(readFileSync(join(liveDir, f), "utf8")) as { contract: string } & Pick<Internal, "m" | "aiDeck" | "deckSent" | "coachOn" | "aiLog" | "coachLog">;
        if (!same(c, DOMAIN.verifyingContract)) continue; // a match on an older arena
        const it: Internal = { ...saved, decksDone: Promise.resolve(), coach: [undefined, undefined], updatedAt: Date.now() };
        it.m.error = undefined;
        matches.set(it.m.id, it);
        if (it.m.matchId) void run(it, true);
      } catch (e) {
        console.warn(`[relay] could not resume ${f}: ${errMsg(e)}`);
      }
    }
  } catch {
    /* no live matches */
  }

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
      // v4: the player sends its own deck and seals, so its key gets a little Sepolia ETH for gas first.
      await rel.fund(address);
      if (mode === "friend") {
        it.m.id = newLobbyCode();
        matches.set(it.m.id, it);
        touch(it); // saved, so an invite link survives a relay restart
        return it.m;
      }
      await start(it);
      matches.set(it.m.id, it);
      return it.m;
    },

    /** Tops up a player's gas: since v4 a seat sends its own encrypted deck and seals. */
    fund: (address: Address) => rel.fund(address),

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
      await rel.fund(address);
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

    /** A player sent its own encrypted deck (submitDeck from its key): the relay checks the receipt and records it. */
    async deck(id: string, address: Address, hash: Hex): Promise<Match> {
      const it = get(id);
      const seat = seatOf(it, address);
      if (it.m.txs.some((t) => t.hash === hash)) return it.m;
      const w = await verifySeatTx(hash, address, "DeckSubmitted");
      const ev = w.logs.find((l) => l.eventName === "DeckSubmitted")!.args as { matchId: bigint; seat: number };
      if (ev.matchId !== chainId(it) || Number(ev.seat) !== seat) throw new Error("That deck is for another match or seat");
      it.deckSent[seat] = true;
      it.m.decked[seat] = true;
      if (it.m.decked[0] && it.m.decked[1] && it.m.phase === "deck") it.m.phase = "dealing";
      tx(it, `${it.m.seats[seat].name}'s deck, sent by their own key (encrypted, FHE dedupe + shuffle + deal)`, w);
      return it.m;
    },

    /** A player sent its own sealed plays (seal from its key): the relay checks the receipt and records it. */
    async seal(id: string, address: Address, hash: Hex): Promise<Match> {
      const it = get(id);
      const seat = seatOf(it, address);
      const m = it.m;
      if (m.txs.some((t) => t.hash === hash)) return m;
      const w = await verifySeatTx(hash, address, "Sealed");
      const ev = w.logs.find((l) => l.eventName === "Sealed")!.args as { matchId: bigint; wave: number; seat: number };
      if (ev.matchId !== chainId(it) || Number(ev.seat) !== seat) throw new Error("That seal is for another match or seat");
      if (Number(ev.wave) === m.wave) m.sealed[seat] = true;
      tx(it, `wave ${Number(ev.wave) + 1}: ${m.seats[seat].name}'s seal, sent by their own key (encrypted)${resolved(w)}`, w);
      return m;
    },

    /** Coach consent: the seat signs Coach(matchId, seat, coach, on, deadline); setCoach grants the coach key its hand. */
    async setCoach(id: string, address: Address, on: boolean, deadline: bigint, sig: Hex): Promise<MatchView> {
      if (!coach) throw new Error("Setup required: MEMPIRE_COACH_KEY is missing on the relay");
      const it = get(id);
      const seat = seatOf(it, address);
      const w = await rel.write("setCoach", [chainId(it), seat, coaches![seat].address, on, deadline, sig]);
      tx(it, `${it.m.seats[seat].name} ${on ? "opted the coach in (ACL grant)" : "opted the coach out"}`, w);
      it.coachOn[seat] = on;
      if (!on) it.coach[seat] = undefined;
      else if (it.m.phase === "sealing") void coachWave(it, seat, it.m.wave);
      touch(it);
      return view(it, address, true);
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

    /** A match. With `address` + `sig` (the seat's signature over coachMessage), the seat's own coach tip is included. */
    async get(id: string, requester?: string, sig?: string): Promise<MatchView> {
      if (!matches.has(String(id))) return archived(id);
      const it = get(id);
      let proven = false;
      if (requester && sig && /^0x[0-9a-fA-F]{130}$/.test(sig)) {
        const k = `${chainId(it)}:${requester.toLowerCase()}:${sig}`;
        if (provenSigs.has(k)) proven = true;
        else {
          const signer = await recoverMessageAddress({ message: coachMessage(String(chainId(it)), requester), signature: sig as Hex }).catch(() => zeroAddress);
          proven = same(signer, requester);
          if (proven) provenSigs.add(k);
        }
      }
      return view(it, requester, proven);
    },

    /** A losing seat signed the result off (accept) or disputed it, from its own key: checked on-chain and logged. */
    async review(id: string, address: Address, hash: Hex): Promise<Match> {
      const it = get(id);
      const seat = seatOf(it, address);
      if (it.m.txs.some((t) => t.hash === hash)) return it.m;
      const w = await verifySeatTx(hash, address, "Accepted").catch(() => verifySeatTx(hash, address, "Disputed"));
      const ev = w.logs.find((l) => l.eventName === "Accepted" || l.eventName === "Disputed")!;
      const args = ev.args as { matchId: bigint; seat: number };
      if (args.matchId !== chainId(it) || Number(args.seat) !== seat) throw new Error("That transaction is for another match or seat");
      tx(it, ev.eventName === "Accepted" ? `${it.m.seats[seat].name} replayed the battle and signed the result off (own key)` : `${it.m.seats[seat].name} disputed the result (own key): nothing is paid`, w);
      it.wake?.();
      return it.m;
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
