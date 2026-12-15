/**
 * End-to-end v2 on Sepolia, through the same match engine and player endpoints the HTTP API uses:
 *   1. An AI match where player A opts the coach in (EIP-712 Coach consent → setCoach ACL grant) and follows its tips.
 *   2. A friend match, A vs B, run at the same time: B submits a deck of 8 copies of one card (the contract swaps in
 *      the starter deck under FHE), B seals nothing, A attacks. Emotes both ways.
 *   3. Daily streak claims for A and B (ERC-7984 Gems mint).
 *   4. The skin shop: B (short on Gems) buys neon and gets nothing; A (won a match) buys neon and owns it. Both read
 *      their encrypted balance and "owns" flag with their own key; the relayer is refused.
 * v5: coach tips are served only to a request signed by the seat's key; each seat has its own coach key; every result
 * is proposed by the relayer and signed off by the losing seat's own key after its own replay.
 * Writes docs/proof/match-<id>.json per match and docs/proof/e2e-v2.json.
 *
 *   pnpm --filter @mempire/relay e2e:v2
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Hex, type PrivateKeyAccount, zeroHash } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { NONE, ROSTER, STARTER_DECK, WAVE_TICKS, finalResult, replay, resultTick } from "@mempire/sim";

import { decide } from "./ai.ts";
import { DOMAIN, TYPES, handOf, makeWriter, playByte } from "./chain.ts";
import { CONTRACT, GEMS, PROOF_DIR, requireKey } from "./config.ts";
import { createFhe, encryptU8s, tryDecrypt, userDecrypt } from "./fhe.ts";
import { coachMessage, createMatches, type Match } from "./matches.ts";
import { createPlayers } from "./players.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const A = privateKeyToAccount(requireKey("MEMPIRE_E2E_KEY"));
const B = privateKeyToAccount(requireKey("MEMPIRE_E2E2_KEY"));
const matches = createMatches();
const players = createPlayers(matches.names);
const sdkA = createFhe(A);
const sdkB = createFhe(B);
const relSdk = createFhe(privateKeyToAccount(requireKey("MEMPIRE_RELAYER_KEY")));
const t0 = Date.now();
const log = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${s}`);
const name = (c: number) => (c === NONE ? "-" : ROSTER[c]?.ticker ?? `#${c}`);
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 900);
const proof: Record<string, unknown> = { contract: CONTRACT, gems: GEMS, players: { A: A.address, B: B.address }, startedAt: new Date().toISOString() };
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`CHECK FAILED: ${what}`);
  log(`ok: ${what}`);
};

async function sendDeck(m: Match, me: PrivateKeyAccount, sdk: ReturnType<typeof createFhe>, deck: number[]) {
  const id = BigInt(m.matchId!);
  const seat = m.seats.findIndex((s) => s.address === me.address);
  const enc = await encryptU8s(sdk, me.address, deck);
  const w = await makeWriter(me).write("submitDeck", [id, seat, enc.handles, enc.proof]);
  await matches.deck(m.id, me.address, w.hash);
  log(`[${m.id}] ${me === A ? "A" : "B"} deck sent: ${deck.map(name).join(" ")}`);
}

async function sealPlays(m: Match, me: PrivateKeyAccount, sdk: ReturnType<typeof createFhe>, wave: number, plays: [number, number]) {
  const id = BigInt(m.matchId!);
  const seat = m.seats.findIndex((s) => s.address === me.address);
  // Each seat ambushes a lane too (wave-dependent, so some waves hit and some miss).
  const trap = (wave + seat) % 3;
  const e = await encryptU8s(sdk, me.address, [...plays, trap]);
  const w = await makeWriter(me).write("seal", [id, wave, seat, [e.handles[0], e.handles[1], e.handles[2]], e.proof]);
  await matches.seal(m.id, me.address, w.hash);
}

async function myHand(m: Match, seat: number, sdk: ReturnType<typeof createFhe>) {
  const { hand, next } = await handOf(BigInt(m.matchId!), seat);
  const clear = await userDecrypt(sdk, [...hand, next]);
  return { hand, next, ids: hand.map((h) => clear.get(h)!), nextId: clear.get(next)! };
}

/** Review: a losing human seat replays the public waves, checks the proposed hash and signs the result off. */
const signedOff = new Set<string>();
async function review(m: Match) {
  if (m.phase !== "review" || !m.result || signedOff.has(m.id)) return;
  const mine = finalResult(replay(m.seed, undefined, m.waves, resultTick(m.waves.length)));
  check(mine.hash === m.result.finalHash, `[${m.id}] my replay gives the proposed hash ${mine.hash.slice(0, 10)} (winner ${m.result.winner})`);
  signedOff.add(m.id);
  for (const [seat, p] of m.seats.entries()) {
    if (p.bot || seat === m.result.winner) continue;
    const me = [A, B].find((k) => k.address === p.address)!;
    const w = await makeWriter(me).write("accept", [BigInt(m.matchId!), seat]);
    await matches.review(m.id, me.address, w.hash);
    log(`[${m.id}] ${me === A ? "A" : "B"} signed the result off from its own key: ${w.hash}`);
  }
}

// ------------------------------------------------------------------ 1. AI match with the coach

async function aiMatch() {
  let m = await matches.create(A.address, "e2e-A", "ai");
  log(`[${m.id}] AI match created (seed ${m.seed})`);
  await sendDeck(m, A, sdkA, STARTER_DECK);
  // Coach consent: A signs Coach(matchId, seat 0, coach, on); the relay submits setCoach.
  const dl = deadline();
  const coach = matches.coach!;
  const sig = await A.signTypedData({ domain: DOMAIN, types: TYPES, primaryType: "Coach", message: { matchId: BigInt(m.matchId!), seat: 0, coach, on: true, deadline: dl } });
  await matches.setCoach(m.id, A.address, true, dl, sig);
  log(`[${m.id}] coach ${coach} opted in on-chain`);
  matches.emote(m.id, A.address, "lfg");
  const tips: unknown[] = [];
  const done = new Set<number>();
  const sigA = await A.signMessage({ message: coachMessage(m.matchId!, A.address) });
  while (!["over", "error"].includes(m.phase)) {
    m = await matches.get(m.id);
    await review(m);
    if (m.phase === "sealing" && !done.has(m.wave) && !m.sealed[0]) {
      const wave = m.wave;
      done.add(wave);
      // Wait (up to 40 s) for the coach's tip for this wave, then follow it.
      let v = await matches.get(m.id, A.address, sigA);
      for (let i = 0; i < 40 && v.coach?.wave !== wave; i++) {
        await sleep(1000);
        v = await matches.get(m.id, A.address, sigA);
      }
      check(v.coachOn === true, `wave ${wave + 1}: coach is on for A`);
      const other = await matches.get(m.id, B.address);
      check(other.coach === undefined, `wave ${wave + 1}: coach tip is hidden from anyone but A`);
      const unsigned = await matches.get(m.id, A.address);
      check(unsigned.coach === undefined, `wave ${wave + 1}: asking with A's address but no A signature gets no tip`);
      const forged = await matches.get(m.id, A.address, await B.signMessage({ message: coachMessage(m.matchId!, A.address) }));
      check(forged.coach === undefined, `wave ${wave + 1}: B signing as A gets no tip`);
      const mine = await myHand(m, 0, sdkA);
      let plays: [number, number];
      if (v.coach?.wave === wave) {
        log(`[${m.id}] wave ${wave + 1} coach (${v.coach.source}): ${v.coach.text}`);
        tips.push(v.coach);
        plays = [4, 4].map((n, i) => (v.coach!.plays[i] ? playByte(v.coach!.plays[i].slot, v.coach!.plays[i].spot) : playByte(n, 0))) as [number, number];
      } else {
        log(`[${m.id}] wave ${wave + 1}: no coach tip in time; playing my own`);
        plays = decide(replay(m.seed, undefined, m.waves, wave * WAVE_TICKS), 0, mine.ids).plays;
      }
      await sealPlays(m, A, sdkA, wave, plays);
      log(`[${m.id}] wave ${wave + 1}: A hand ${mine.ids.map(name).join(" ")}, sealed ${plays.map((p) => (p & 7) < 4 ? `${name(mine.ids[p & 7])}@${p >> 3}` : "-").join(", ")}`);
    }
    await sleep(1500);
  }
  check(m.phase === "over", `[${m.id}] AI match finished on-chain (${m.error ?? JSON.stringify(m.result)})`);
  check(tips.length > 0, `[${m.id}] the coach suggested plays from A's decrypted hand (${tips.length} waves)`);
  return { id: m.id, result: m.result, review: m.review, chest: m.chest, coachTips: tips, emotes: m.emotes, txs: m.txs };
}

// ------------------------------------------------------------------ 2. Friend match

async function friendMatch() {
  let m = await matches.create(A.address, "e2e-A", "friend");
  check(m.phase === "lobby" && m.seats[1].name === "", `friend lobby ${m.id} is open with an empty seat`);
  m = await matches.join(m.id, B.address, "e2e-B");
  log(`[${m.id}] B joined; on-chain match ${m.matchId}, seed ${m.seed}`);
  // B tries to sneak in 8 copies of NVDA: the contract replaces the deck with the starter deck, under FHE.
  const nvda = ROSTER.find((c) => c.ticker === "NVDA")!.id;
  await Promise.all([sendDeck(m, A, sdkA, STARTER_DECK), sendDeck(m, B, sdkB, Array(8).fill(nvda))]);
  matches.emote(m.id, A.address, "gm");
  matches.emote(m.id, B.address, "gg");
  let checked = false;
  const done = new Set<number>();
  while (!["over", "error"].includes(m.phase)) {
    m = await matches.get(m.id);
    await review(m);
    if (m.phase === "sealing" && !done.has(m.wave)) {
      const wave = m.wave;
      done.add(wave);
      const a = await myHand(m, 0, sdkA);
      if (!checked) {
        checked = true;
        const b = await myHand(m, 1, sdkB);
        const starter = new Set(STARTER_DECK);
        check([...b.ids, b.nextId].every((c) => starter.has(c)), `[${m.id}] B's 8x NVDA deck was dealt as the starter deck: ${b.ids.map(name).join(" ")} | ${name(b.nextId)}`);
        const r1 = await tryDecrypt(sdkB, a.hand[0]);
        check(!r1.ok, `[${m.id}] B can't decrypt A's hand (${r1.ok ? "" : r1.code})`);
        const r2 = await tryDecrypt(createFhe(privateKeyToAccount(requireKey("MEMPIRE_COACH_KEY"))), b.hand[0]);
        check(!r2.ok, `[${m.id}] the coach can't decrypt B's hand without B's consent (${r2.ok ? "" : r2.code})`);
      }
      const plays = decide(replay(m.seed, undefined, m.waves, wave * WAVE_TICKS), 0, a.ids).plays;
      await Promise.all([sealPlays(m, A, sdkA, wave, plays), sealPlays(m, B, sdkB, wave, [playByte(4, 0), playByte(4, 0)])]);
      log(`[${m.id}] wave ${wave + 1}: A sealed ${plays.map((p) => ((p & 7) < 4 ? `${name(a.ids[p & 7])}@${p >> 3}` : "-")).join(", ")}; B sealed nothing`);
    }
    await sleep(1500);
  }
  check(m.phase === "over", `[${m.id}] friend match finished on-chain (${m.error ?? JSON.stringify(m.result)})`);
  return { id: m.id, matchId: m.matchId, result: m.result, review: m.review, chest: m.chest, emotes: m.emotes, txs: m.txs };
}

// ------------------------------------------------------------------ run

const [ai, friend] = await Promise.all([aiMatch(), friendMatch()]);
proof.aiMatch = ai;
proof.friendMatch = friend;

// 3. Daily claims.
const day = Math.floor(Date.now() / 86_400_000);
const dailies: unknown[] = [];
for (const [label, p] of [["A", A], ["B", B]] as const) {
  const before = await players.stats(p.address);
  if (before.claimedToday) {
    log(`${label} already claimed today (streak ${before.streak}); skipping`);
    dailies.push({ player: label, skipped: "already claimed today", streak: before.streak });
    continue;
  }
  const dl = deadline();
  const sig = await p.signTypedData({ domain: DOMAIN, types: TYPES, primaryType: "Daily", message: { player: p.address, day, deadline: dl } });
  const r = await players.daily(p.address, day, dl, sig);
  check(r.claimedToday && r.streak >= 1, `${label} daily claim: streak ${r.streak} (${r.tx.hash})`);
  dailies.push({ player: label, tx: r.tx, streak: r.streak, day });
}
proof.daily = dailies;

// 4. Shop: B (short) then A (enough).
async function balance(p: PrivateKeyAccount, sdk: ReturnType<typeof createFhe>) {
  const s = await players.stats(p.address);
  return s.gemsHandle ? (await userDecrypt(sdk, [s.gemsHandle], GEMS!)).get(s.gemsHandle)! : 0;
}
async function buy(label: string, p: PrivateKeyAccount, sdk: ReturnType<typeof createFhe>, skin: number) {
  const before = await balance(p, sdk);
  const dl = deadline();
  const sig = await p.signTypedData({ domain: DOMAIN, types: TYPES, primaryType: "BuySkin", message: { player: p.address, skin, deadline: dl } });
  const r = await players.buy(p.address, skin, dl, sig);
  const h = r.skinHandles[skin - 1] as Hex;
  const owns = (await userDecrypt(sdk, [h])).get(h)! === 1;
  const after = await balance(p, sdk);
  log(`${label} bought skin ${skin} with ${before} Gems: owns=${owns}, balance ${before} -> ${after} (${r.tx.hash})`);
  return { player: label, skin, before, after, owns, tx: r.tx, ownsHandle: h };
}
const shop: unknown[] = [];
const bBal = await balance(B, sdkB);
const aBal = await balance(A, sdkA);
log(`Gems (user-decrypted by each player): A ${aBal}, B ${bBal}`);
const gh = (await players.stats(A.address)).gemsHandle;
if (gh) {
  const r = await tryDecrypt(relSdk, gh, GEMS!);
  check(!r.ok, `the relayer can't decrypt A's Gems balance (${r.ok ? "" : r.code})`);
}
if (bBal < 60) {
  const x = await buy("B", B, sdkB, 1);
  check(!x.owns && x.after === x.before, "B is short: no skin, nothing burned, no revert");
  shop.push(x);
} else log(`B has ${bBal} Gems, enough for neon; skipping the short-balance check for B`);
if (aBal >= 60) {
  const x = await buy("A", A, sdkA, 1);
  check(x.owns && x.after === x.before - 60, "A has enough: owns neon, 60 Gems burned");
  shop.push(x);
} else throw new Error(`A has only ${aBal} Gems (needs 60 for neon): A lost both matches`);
proof.shop = shop;
proof.finishedAt = new Date().toISOString();
mkdirSync(PROOF_DIR, { recursive: true });
writeFileSync(join(PROOF_DIR, "e2e-v2.json"), JSON.stringify(proof, null, 2) + "\n");
for (const t of [...ai.txs, ...friend.txs]) log(`tx ${t.label}: https://sepolia.etherscan.io/tx/${t.hash} (gas ${t.gas})`);
log("e2e v2 passed");
process.exit(0);
