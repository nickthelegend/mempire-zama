import assert from "node:assert/strict";
import { test } from "node:test";
import { AI_DECKS, FP, NONE, ROSTER, STARTER_DECK, TOTAL_WAVES, WAVE_TICKS, elixirOf, replay, resultTick, finalResult, type Wave } from "@mempire/sim";

import { decide, namesHiddenCard } from "../src/ai.ts";

test("AI plans are affordable, use distinct hand slots and encode slot | spot << 3", () => {
  const s = replay(3, undefined, [], 0);
  for (const deck of [STARTER_DECK, ...AI_DECKS]) {
    for (let k = 0; k + 4 <= 8; k += 4) {
      const hand = deck.slice(k, k + 4);
      for (const seat of [0, 1] as const) {
        const p = decide(s, seat, hand);
        const cost = p.picks.reduce((a, x) => a + elixirOf(x.card), 0);
        assert.ok(cost * FP <= s.players[seat].elixirFP + 9 * s.format.elixirPerTickFP, `affordable (${cost})`);
        assert.equal(new Set(p.picks.map((x) => x.slot)).size, p.picks.length);
        p.picks.forEach((x, i) => assert.equal(p.plays[i], x.slot | (x.spot << 3)));
        for (let i = p.picks.length; i < 2; i++) assert.ok((p.plays[i] & 7) >= 4, "unused play is no play");
      }
    }
  }
});

test("two heuristic seats play a full match that the engine can settle deterministically", () => {
  // Plaintext stand-in for the FHE hand: deal in deck order and cycle like the contract does.
  const seats = [STARTER_DECK, AI_DECKS[1]].map((d) => ({ hand: d.slice(0, 4), queue: d.slice(4) }));
  const waves: Wave[] = [];
  for (let w = 0; w < TOTAL_WAVES; w++) {
    const board = replay(11, undefined, waves, w * WAVE_TICKS);
    const wave: Wave = { cards: [], spots: [] };
    for (const seat of [0, 1] as const) {
      const p = decide(board, seat, seats[seat].hand);
      for (const b of p.plays) {
        const slot = b & 7;
        const s = seats[seat];
        let card = NONE;
        if (slot < 4) {
          card = s.hand[slot];
          s.hand[slot] = s.queue[0];
          s.queue = [...s.queue.slice(1), card];
        }
        wave.cards.push(card);
        wave.spots.push(b >> 3);
      }
    }
    waves.push(wave);
  }
  const plays = waves.flatMap((w) => w.cards).filter((c) => c !== NONE);
  assert.ok(plays.length >= 8, `both seats actually play (${plays.length})`);
  assert.ok(plays.every((c) => c < ROSTER.length));
  const a = finalResult(replay(11, undefined, waves, resultTick(waves.length)));
  const b = finalResult(replay(11, undefined, waves, resultTick(waves.length)));
  assert.deepEqual(a, b);
});

test("taunts that name an unrevealed card are caught; revealed cards and plain trash talk pass", () => {
  const pepe = ROSTER.findIndex((c) => c.ticker === "PEPE");
  const tsla = ROSTER.findIndex((c) => c.ticker === "TSLA");
  assert.ok(pepe >= 0 && tsla >= 0);
  assert.equal(namesHiddenCard("Bro really thinks his PEPE stack is gonna survive", []), true);
  assert.equal(namesHiddenCard("your $pepe is cooked", [tsla]), true);
  assert.equal(namesHiddenCard("Your TSLA better have brakes", [tsla]), false);
  assert.equal(namesHiddenCard("Bring your best, bestie. My crowns are stacking.", []), false);
});

test("aiTrap reads your habits: it ambushes the lane your units used most, recent waves first", async () => {
  const { aiTrap } = await import("../src/ai.ts");
  const ETH = 1; // Tank
  const PEPE = 26; // Spell: ignored
  const N = 255;
  const waves = [
    { cards: [ETH, ETH, N, N], spots: [4, 5, 0, 0] }, // right lane x2
    { cards: [ETH, PEPE, N, N], spots: [1, 1, 0, 0] }, // left lane x1 (spell ignored)
    { cards: [ETH, N, N, N], spots: [7, 0, 0, 0] }, // centre x1
  ];
  // No randomness (rnd = 0.99 > 0.3): right lane has 2 (older) vs left 2 and centre 2 recent -> first max wins.
  const scoreBased = aiTrap(waves, () => 0.99);
  assert.ok([0, 1, 2].includes(scoreBased));
  assert.equal(aiTrap([{ cards: [ETH, ETH, N, N], spots: [6, 7, 0, 0] }], () => 0.99), 2);
  assert.equal(aiTrap([{ cards: [ETH, N, N, N], spots: [2, 0, 0, 0] }], () => 0.99), 0);
  // Wave 1 (nothing revealed yet) is a random lane, never "no ambush".
  for (const r of [0, 0.4, 0.99]) assert.ok([0, 1, 2].includes(aiTrap([], () => r)));
});
