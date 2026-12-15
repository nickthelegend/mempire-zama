/**
 * End-to-end on Sepolia (v4): a scripted human (MEMPIRE_E2E_KEY) plays a full Sealed Waves match against the AI seat
 * through the same match engine the HTTP API uses. Like the browser, it encrypts its deck and seals bound to its OWN
 * address and sends them from its own key (the relay only tops up its gas), decrypts its own hand through the KMS, and
 * checks the attacks v4 closes: the relayer can't send my deck for me, and the AI key can't re-use my encrypted deck in a
 * sham match it opens; the relayer and the AI are refused when they try to decrypt my hand. v5: the relayer only
 * proposes the result; if I lost, my script replays the public waves itself and signs the result off from my key (the
 * relayer can't sign for me); if I won, the AI seat signs off. Prints every transaction
 * and writes docs/proof/v4/match-<id>.json.
 *
 *   pnpm --filter @mempire/relay e2e
 */
import { privateKeyToAccount } from "viem/accounts";
import { NONE, ROSTER, STARTER_DECK, WAVE_TICKS, finalResult, replay, resultTick } from "@mempire/sim";

import { decide } from "./ai.ts";
import { handOf, makeWriter, relayer } from "./chain.ts";
import { requireKey } from "./config.ts";
import { createFhe, encryptU8s, tryDecrypt, userDecrypt } from "./fhe.ts";
import { createMatches } from "./matches.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const me = privateKeyToAccount(requireKey("MEMPIRE_E2E_KEY"));
const matches = createMatches();
const sdk = createFhe(me);
const relSdk = createFhe(privateKeyToAccount(requireKey("MEMPIRE_RELAYER_KEY")));
const t0 = Date.now();
const log = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${s}`);
const name = (c: number) => (c === NONE ? "-" : ROSTER[c]?.ticker ?? `#${c}`);
const mine = makeWriter(me);
const rel = relayer();
const aiKey = privateKeyToAccount(requireKey("MEMPIRE_AI_KEY"));
const refused = async (what: string, fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (e) {
    log(`${what}: refused (${((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).split("\n")[0].slice(0, 120)})`);
    return;
  }
  throw new Error(`ATTACK WORKED: ${what}`);
};

let m = await matches.create(me.address, "e2e");
const id = BigInt(m.id);
log(`match ${m.id} created, seed ${m.seed}; me ${me.address} vs AI ${matches.ai}`);

// My deck: encrypted bound to (arena, MY address), so only my own transaction can use it.
const enc = await encryptU8s(sdk, me.address, STARTER_DECK);
log(`my deck encrypted in ${enc.ms} ms (${STARTER_DECK.map(name).join(" ")})`);
await refused("the relayer sends my encrypted deck for me", () => rel.write("submitDeck", [id, 0, enc.handles, enc.proof]));
const shamW = await rel.write("createMatch", [aiKey.address, rel.address]);
const sham = (shamW.logs.find((l) => l.eventName === "MatchCreated")!.args as { matchId: bigint }).matchId;
log(`relayer opened sham match ${sham} with the AI key as seat 0: ${shamW.hash}`);
await refused("the AI key deals itself my encrypted deck in that sham match", () => makeWriter(aiKey).write("submitDeck", [sham, 0, enc.handles, enc.proof]));
const dw = await mine.write("submitDeck", [id, 0, enc.handles, enc.proof]);
m = await matches.deck(m.id, me.address, dw.hash);
log(`my deck sent from my own key: ${dw.hash} (gas ${dw.gas})`);

let probed = false;
let reviewed = false;
const sealedWaves = new Set<number>();
while (!["over", "error"].includes(m.phase)) {
  m = await matches.get(m.id);
  if (m.phase === "review" && m.result && !reviewed) {
    reviewed = true;
    const mine0 = finalResult(replay(m.seed, undefined, m.waves, resultTick(m.waves.length)));
    log(`review: relayer proposed winner ${m.result.winner}, hash ${m.result.finalHash}; my replay: winner ${mine0.winner}, hash ${mine0.hash}`);
    if (mine0.hash !== m.result.finalHash) throw new Error("my replay disagrees with the proposed result");
    if (m.result.winner !== 0) {
      await refused("the relayer signs the result off for me", () => rel.write("accept", [id, 0]));
      const aw = await mine.write("accept", [id, 0]);
      m = await matches.review(m.id, me.address, aw.hash);
      log(`I lost: replay matches, signed the result off from my own key: ${aw.hash} (gas ${aw.gas})`);
    } else {
      await refused("I sign off my own win", () => mine.write("accept", [id, 0]));
      log("I won: the AI seat signs the result off from its own key");
    }
  }
  if (m.phase === "sealing" && !sealedWaves.has(m.wave)) {
    const wave = m.wave;
    sealedWaves.add(wave);
    const { hand, next } = await handOf(id, 0);
    const clear = await userDecrypt(sdk, [...hand, next]);
    const handIds = hand.map((h) => clear.get(h)!);
    log(`wave ${wave + 1}: my hand ${handIds.map(name).join(" ")} | next ${name(clear.get(next)!)}`);
    if (!probed) {
      probed = true;
      // The relayer submitted my deck, but the ACL grants my hand only to me.
      const r = await tryDecrypt(relSdk, hand[0]);
      if (r.ok) throw new Error(`ACL broken: the relayer decrypted my hand (${r.value})`);
      log(`relayer tried to user-decrypt my hand: refused (${r.code}: ${r.message.slice(0, 120)})`);
      const a = await tryDecrypt(createFhe(privateKeyToAccount(requireKey("MEMPIRE_AI_KEY"))), next);
      if (a.ok) throw new Error("ACL broken: the AI seat decrypted my next card");
      log(`AI seat tried to user-decrypt my next card: refused (${a.code})`);
    }
    // I play like the AI's heuristic would, from my seat.
    const plan = decide(replay(m.seed, undefined, m.waves, wave * WAVE_TICKS), 0, handIds);
    const trap = wave % 3; // ambush a lane each wave (left, right, centre, ...)
    const e = await encryptU8s(sdk, me.address, [...plan.plays, trap]);
    const sw = await mine.write("seal", [id, wave, 0, [e.handles[0], e.handles[1], e.handles[2]], e.proof]);
    m = await matches.seal(m.id, me.address, sw.hash);
    log(`wave ${wave + 1}: sealed ${plan.picks.map((p) => `${name(p.card)}@${p.spot}`).join(", ") || "nothing"} (${plan.why})`);
  }
  await sleep(1500);
}

m = await matches.get(m.id);
m.waves.forEach((w, i) => log(`wave ${i + 1} revealed: me ${w.cards.slice(0, 2).map(name).join(",")} @ ${w.spots.slice(0, 2)} | AI ${w.cards.slice(2).map(name).join(",")} @ ${w.spots.slice(2)}`));
for (const t of m.taunts) log(`AI taunt (wave ${t.wave + 1}): ${t.text}`);
for (const t of m.txs) log(`tx ${t.label}: https://sepolia.etherscan.io/tx/${t.hash} (gas ${t.gas})`);
log(`phase ${m.phase}${m.error ? `: ${m.error}` : ""}; result ${JSON.stringify(m.result)}; review ${JSON.stringify(m.review)}; chest ${JSON.stringify(m.chest)}`);
process.exit(m.phase === "over" ? 0 : 1);
