/**
 * Matches: one human (seat 0) against the AI seat (seat 1), every move on Sepolia.
 *
 * On-chain (MempireArena, Zama FHEVM): both encrypted decks, the FHE shuffle and deal, every sealed wave, the FHE
 * resolution of each play out of the hidden hand, the KMS-proven reveals, the result and the chest.
 * Here: the AI seat's decisions, replaying the deterministic battle to settle it, and the HTTP-facing match state.
 *
 * What this relay can and cannot see: it holds the AI seat's key, so it can decrypt the AI's own hand. It can never
 * decrypt the human's deck, hand, next card or sealed plays: the FHE ACL grants those to the human's address only, and
 * a play's card and spot become public only after both seats have sealed.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Address, type Hex, keccak256, concat } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { ZamaSDK } from "@zama-fhe/sdk";
import {
  AI_DECKS, MAX_WAVES, NONE, TOTAL_WAVES, WAVE_TICKS, type Wave, crownsOf, finalResult, needsSuddenDeath, replay, resultTick,
} from "@mempire/sim";

import { decide, describePlays, taunt } from "./ai.ts";
import { DOMAIN, Phase, TYPES, WAVE_WINDOW_S, chestHandles, getMatch, handOf, pendingHandles, relayer, type Written } from "./chain.ts";
import { PROOF_DIR, requireKey } from "./config.ts";
import { createFhe, encryptU8s, publicDecrypt, userDecrypt } from "./fhe.ts";

export type MatchPhase = "deck" | "dealing" | "sealing" | "revealing" | "settling" | "chest" | "over" | "error";
type Tx = { label: string; hash: Hex; gas: number; at: number };
export type Match = {
  id: string;
  phase: MatchPhase;
  error?: string;
  seed: number;
  seats: { address: Address; name: string; bot: boolean }[];
  wave: number;
  waves: Wave[];
  sealed: [boolean, boolean];
  deadline?: number;
  suddenDeath: boolean;
  result?: { winner: 0 | 1 | 2; crowns: [number, number]; finalHash: Hex };
  chest?: { card: number; rarity: number };
  taunts: { wave: number; text: string }[];
  txs: Tx[];
};

type Internal = {
  m: Match;
  aiDeck: number[];
  aiDeckDone: Promise<void>;
  humanDeckSent: boolean;
  wake?: () => void;
  aiLog: { wave: number; hand: number[]; next: number; plan: string }[];
  createdAt: number;
  updatedAt: number;
};

export const AI_NAME = "Mempire AI";
const resolved = (w: Written) => (w.logs.some((l) => l.eventName === "WaveResolved") ? " + FHE resolve" : "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errMsg = (e: unknown) => ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? String(e)).slice(0, 400);

export function createMatches() {
  const rel = relayer();
  const ai = privateKeyToAccount(requireKey("MEMPIRE_AI_KEY"));
  const relSdk = createFhe(rel.account); // public decryption + encrypting the AI's inputs (bound to the relayer)
  let aiSdkCache: ZamaSDK | undefined;
  const aiSdk = () => (aiSdkCache ??= createFhe(ai));
  const matches = new Map<string, Internal>();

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
    try {
      mkdirSync(PROOF_DIR, { recursive: true });
      const out = { ...it.m, contract: DOMAIN.verifyingContract, chainId: DOMAIN.chainId, aiDeck: it.aiDeck, aiDecisions: it.aiLog, savedAt: new Date().toISOString() };
      writeFileSync(join(PROOF_DIR, `match-${it.m.id}.json`), JSON.stringify(out, null, 2) + "\n");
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
    const id = BigInt(it.m.id);
    const enc = await encryptU8s(relSdk, rel.address, it.aiDeck);
    const deadline = deadlineS();
    const cardsHash = keccak256(concat(enc.handles));
    const sig = await ai.signTypedData({ domain: DOMAIN, types: TYPES, primaryType: "Deck", message: { matchId: id, seat: 1, cardsHash, deadline } });
    const w = await rel.write("submitDeck", [id, 1, enc.handles, enc.proof, deadline, sig]);
    tx(it, "AI deck (encrypted, FHE shuffle + deal)", w);
  }

  async function aiSeal(it: Internal, wave: number) {
    const id = BigInt(it.m.id);
    const { hand, next } = await handOf(id, 1);
    const clear = await userDecrypt(aiSdk(), [...hand, next]);
    const handIds = hand.map((h) => clear.get(h)!);
    const board = replay(it.m.seed, undefined, it.m.waves, wave * WAVE_TICKS);
    const plan = decide(board, 1, handIds);
    it.aiLog.push({ wave, hand: handIds, next: clear.get(next)!, plan: plan.why });
    const enc = await encryptU8s(relSdk, rel.address, plan.plays);
    const deadline = deadlineS();
    const sig = await ai.signTypedData({
      domain: DOMAIN,
      types: TYPES,
      primaryType: "Seal",
      message: { matchId: id, wave, seat: 1, playA: enc.handles[0], playB: enc.handles[1], deadline },
    });
    const w = await rel.write("seal", [id, wave, 1, enc.handles[0], enc.handles[1], enc.proof, deadline, sig]);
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
    }).then((text) => {
      if (text) {
        it.m.taunts.push({ wave, text });
        touch(it);
      }
    });
  }

  // ------------------------------------------------------------------ lifecycle

  async function run(it: Internal) {
    const m = it.m;
    const id = BigInt(m.id);
    try {
      await it.aiDeckDone;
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
        aiTaunt(it, wave);
        await aiSeal(it, wave);

        // Wait for the human's seal (its tx resolves the wave), or close the wave once the window has passed.
        await waitFor(it, () => m.sealed[0] || Date.now() > m.deadline! + 5000);
        if (!m.sealed[0]) {
          for (let i = 0; ; i++) {
            try {
              tx(it, `wave ${wave + 1}: closeWave (no human seal, FHE resolve)`, await rel.write("closeWave", [id], { latest: true }));
              break;
            } catch (e) {
              if (m.sealed[0]) break;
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
      tx(it, "settle", await rel.write("settle", [id, final.winner, final.crowns[0], final.crowns[1], final.hash]));
      m.result = { winner: final.winner, crowns: final.crowns, finalHash: final.hash };
      touch(it);

      if (final.winner < 2) {
        const humanWon = final.winner === 0;
        if (humanWon) m.phase = "chest";
        touch(it);
        const [card, roll] = await chestHandles(id);
        const r = await publicDecrypt(relSdk, [card, roll]);
        tx(it, `${humanWon ? "your" : "AI"} chest (FHE random, KMS proof)`, await rel.write("publishChest", [id, r.abiEncodedClearValues, r.decryptionProof]));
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

  function seatOf(it: Internal, address: string) {
    if (it.m.seats[0].address.toLowerCase() !== address.toLowerCase()) throw new Error("You're not in this match");
    return 0;
  }

  // ------------------------------------------------------------------ API

  return {
    relayer: rel.address,
    ai: ai.address,

    /** A new match against the AI: createMatch on-chain, then the AI's encrypted deck goes in right away. */
    async create(address: Address, name: string): Promise<Match> {
      if (address.toLowerCase() === ai.address.toLowerCase() || address.toLowerCase() === rel.address.toLowerCase()) throw new Error("Use your own address");
      const nm = String(name || "you").replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 16) || "you";
      const w = await rel.write("createMatch", [address, ai.address]);
      const ev = w.logs.find((l) => l.eventName === "MatchCreated");
      if (!ev) throw new Error("MatchCreated event missing");
      const args = ev.args as { matchId: bigint; seed: number };
      const now = Date.now();
      const it: Internal = {
        m: {
          id: args.matchId.toString(),
          phase: "deck",
          seed: Number(args.seed),
          seats: [
            { address, name: nm, bot: false },
            { address: ai.address, name: AI_NAME, bot: true },
          ],
          wave: 0,
          waves: [],
          sealed: [false, false],
          suddenDeath: false,
          taunts: [],
          txs: [],
        },
        aiDeck: AI_DECKS[Math.floor(Math.random() * AI_DECKS.length)],
        aiDeckDone: Promise.resolve(),
        humanDeckSent: false,
        aiLog: [],
        createdAt: now,
        updatedAt: now,
      };
      matches.set(it.m.id, it);
      tx(it, "createMatch", w);
      it.aiDeckDone = submitAiDeck(it);
      it.aiDeckDone.catch((e) => fail(it, e));
      void run(it);
      return it.m;
    },

    /** The human's encrypted deck: the browser encrypted it bound to the relayer and signed the 8 handles. */
    async deck(id: string, address: Address, handles: Hex[], proof: Hex, deadline: bigint, sig: Hex): Promise<Match> {
      const it = get(id);
      const seat = seatOf(it, address);
      if (it.m.phase !== "deck" || it.humanDeckSent) throw new Error("Deck already submitted");
      if (handles.length !== 8) throw new Error("A deck is 8 encrypted cards");
      it.humanDeckSent = true;
      it.m.phase = "dealing";
      touch(it);
      try {
        const w = await rel.write("submitDeck", [BigInt(id), seat, handles, proof, deadline, sig]);
        tx(it, "your deck (encrypted, FHE shuffle + deal)", w);
      } catch (e) {
        it.humanDeckSent = false;
        if (it.m.phase === "dealing") it.m.phase = "deck";
        touch(it);
        throw e;
      }
      return it.m;
    },

    /** The human's two sealed plays for the current wave (encrypted bound to the relayer, EIP-712 signed). */
    async seal(id: string, address: Address, wave: number, playA: Hex, playB: Hex, proof: Hex, deadline: bigint, sig: Hex): Promise<Match> {
      const it = get(id);
      const seat = seatOf(it, address);
      const m = it.m;
      if (m.phase !== "sealing") throw new Error("Sealing isn't open");
      if (wave !== m.wave) throw new Error(`Wrong wave: wave ${m.wave + 1} is open`);
      if (m.sealed[seat]) throw new Error("You already sealed this wave");
      m.sealed[seat] = true;
      touch(it);
      try {
        const w = await rel.write("seal", [BigInt(id), wave, seat, playA, playB, proof, deadline, sig]);
        tx(it, `wave ${wave + 1}: your seal (encrypted)${resolved(w)}`, w);
      } catch (e) {
        m.sealed[seat] = false;
        touch(it);
        throw e;
      }
      return m;
    },

    get(id: string): Match {
      return get(id).m;
    },

    stats() {
      return { matches: matches.size, live: [...matches.values()].filter((i) => !["over", "error"].includes(i.m.phase)).length };
    },
  };
}

export { NONE };
