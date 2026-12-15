/**
 * End-to-end on Sepolia: a scripted human (MEMPIRE_E2E_KEY, signs only) plays a full Sealed Waves match against the AI
 * seat through the same match engine the HTTP API uses. It encrypts its deck and seals exactly as the browser does
 * (encrypt bound to the relayer, EIP-712 signature by the player), decrypts its own hand through the KMS, and checks
 * that the relayer is refused when it tries to decrypt that hand. Prints every transaction and writes
 * docs/proof/match-<id>.json.
 *
 *   pnpm --filter @mempire/relay e2e
 */
import { concat, keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { NONE, ROSTER, STARTER_DECK, WAVE_TICKS, replay } from "@mempire/sim";

import { decide } from "./ai.ts";
import { DOMAIN, TYPES, handOf } from "./chain.ts";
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
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 900);

let m = await matches.create(me.address, "e2e");
const id = BigInt(m.id);
log(`match ${m.id} created, seed ${m.seed}; me ${me.address} vs AI ${matches.ai}`);

// My deck: encrypted in this process with my key's SDK, bound to the relayer (it submits), signed by me.
const enc = await encryptU8s(sdk, matches.relayer, STARTER_DECK);
const cardsHash = keccak256(concat(enc.handles));
const dl = deadline();
const deckSig = await me.signTypedData({ domain: DOMAIN, types: TYPES, primaryType: "Deck", message: { matchId: id, seat: 0, cardsHash, deadline: dl } });
m = await matches.deck(m.id, me.address, enc.handles, enc.proof, dl, deckSig);
log(`my deck sent (${STARTER_DECK.map(name).join(" ")}), encrypted in ${enc.ms} ms`);

let probed = false;
const sealedWaves = new Set<number>();
while (!["over", "error"].includes(m.phase)) {
  m = matches.get(m.id);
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
    const e = await encryptU8s(sdk, matches.relayer, [...plan.plays, trap]);
    const sdl = deadline();
    const sig = await me.signTypedData({
      domain: DOMAIN,
      types: TYPES,
      primaryType: "Seal",
      message: { matchId: id, wave, seat: 0, playA: e.handles[0], playB: e.handles[1], trap: e.handles[2], deadline: sdl },
    });
    m = await matches.seal(m.id, me.address, wave, e.handles[0], e.handles[1], e.handles[2], e.proof, sdl, sig);
    log(`wave ${wave + 1}: sealed ${plan.picks.map((p) => `${name(p.card)}@${p.spot}`).join(", ") || "nothing"} (${plan.why})`);
  }
  await sleep(1500);
}

m = matches.get(m.id);
m.waves.forEach((w, i) => log(`wave ${i + 1} revealed: me ${w.cards.slice(0, 2).map(name).join(",")} @ ${w.spots.slice(0, 2)} | AI ${w.cards.slice(2).map(name).join(",")} @ ${w.spots.slice(2)}`));
for (const t of m.taunts) log(`AI taunt (wave ${t.wave + 1}): ${t.text}`);
for (const t of m.txs) log(`tx ${t.label}: https://sepolia.etherscan.io/tx/${t.hash} (gas ${t.gas})`);
log(`phase ${m.phase}${m.error ? `: ${m.error}` : ""}; result ${JSON.stringify(m.result)}; chest ${JSON.stringify(m.chest)}`);
process.exit(m.phase === "over" ? 0 : 1);
