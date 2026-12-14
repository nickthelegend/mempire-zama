import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  Archetype, FP, NONE, ROSTER, Replayer, TOTAL_WAVES, WAVE_TICKS, crownsOf, elixirOf, finalResult, hashState,
  matchCardOf, playTick, replay, resultTick, spotToXY, type Wave,
} from '../src/index';

const id = (t: string) => ROSTER.find((c) => c.ticker === t)!.id;
const none: Wave = { cards: [NONE, NONE, NONE, NONE], spots: [0, 0, 0, 0] };
// A lively scripted match: both seats push lanes every wave.
const WAVES: Wave[] = [
  { cards: [id('ETH'), id('BTC'), id('CHILLGUY'), id('POPCAT')], spots: [2, 1, 5, 4] },
  { cards: [id('WIF'), NONE, id('HARAMBE'), id('BONK')], spots: [2, 0, 5, 0] },
  { cards: [id('NVDA'), id('SOL'), id('SPY'), id('GIGA')], spots: [5, 4, 2, 1] },
  { cards: [id('PEPE'), id('DOGE'), id('MOG'), id('PNUT')], spots: [1, 2, 0, 1] },
];

test('replaying twice gives the same state hash', () => {
  const a = finalResult(replay(42, undefined, WAVES, resultTick(TOTAL_WAVES)));
  const b = finalResult(replay(42, undefined, WAVES, resultTick(TOTAL_WAVES)));
  assert.deepEqual(a, b);
  assert.match(a.hash, /^0x[0-9a-f]{64}$/);
  const c = finalResult(replay(43, undefined, WAVES, resultTick(TOTAL_WAVES)));
  assert.notEqual(a.hash, c.hash, 'seed feeds the hash');
});

test('Replayer stepping incrementally matches replay() at every wave boundary, even as waves arrive', () => {
  const r = new Replayer(7);
  for (let w = 0; w < WAVES.length; w++) {
    r.setWaves(WAVES.slice(0, w + 1));
    for (let t = w * WAVE_TICKS; t <= (w + 1) * WAVE_TICKS; t += 37) r.stepTo(t);
    r.stepTo((w + 1) * WAVE_TICKS);
    assert.equal(hashState(r.state), hashState(replay(7, undefined, WAVES.slice(0, w + 1), (w + 1) * WAVE_TICKS)));
  }
  // Stepping past a wave and then learning it restarts cleanly.
  const late = new Replayer(7);
  late.stepTo(3 * WAVE_TICKS);
  late.setWaves(WAVES);
  late.stepTo(resultTick(4));
  assert.equal(hashState(late.state), hashState(replay(7, undefined, WAVES, resultTick(4))));
});

test('a wave of NONE plays is harmless: nothing spawns, elixir just regenerates', () => {
  const s = replay(1, undefined, [none, none], 2 * WAVE_TICKS);
  assert.equal(s.units.length, 0);
  assert.equal(s.spells.length, 0);
  assert.equal(s.players[0].elixirFP, 10 * FP, 'elixir caps at 10');
  assert.deepEqual(crownsOf(s), [0, 0]);
  const empty = replay(1, undefined, [], 2 * WAVE_TICKS);
  assert.equal(hashState(s), hashState(empty));
});

test('plays land at their tick and spot; spells go to the enemy half', () => {
  const eth = id('ETH');
  const s = replay(5, undefined, [{ cards: [eth, NONE, NONE, NONE], spots: [2, 0, 0, 0] }], playTick(0, 0) + 1);
  assert.equal(s.units.length, 1);
  assert.equal(s.units[0].owner, 0);
  assert.equal(s.units[0].cardIndex, eth);
  const spell = ROSTER.find((c) => c.archetype === Archetype.Spell)!.id;
  const xy0 = spotToXY(0, Archetype.Spell, 2);
  const xy1 = spotToXY(1, Archetype.Spell, 2);
  assert.ok(xy0.y > 16 * FP && xy1.y < 16 * FP, 'king spell targets the other half for each seat');
  const u0 = spotToXY(0, Archetype.Tank, 7);
  const u1 = spotToXY(1, Archetype.Tank, 7);
  assert.ok(u0.y < 15 * FP && u1.y > 17 * FP, 'units drop on their own half');
  const s2 = replay(5, undefined, [{ cards: [NONE, NONE, spell, NONE], spots: [0, 0, 2, 0] }], 2);
  assert.equal(s2.spells.length, 1);
  assert.equal(s2.spells[0].owner, 1);
});

test('overspend fizzles: a play you cannot afford does nothing and costs nothing', () => {
  // Start: 6 elixir. ETH (tank, 4) then NVDA (tank, 4) 8 ticks later: the second can't be paid for.
  const eth = id('ETH');
  const nvda = id('NVDA');
  assert.equal(elixirOf(eth) + elixirOf(nvda), 8);
  const s = replay(9, undefined, [{ cards: [eth, nvda, NONE, NONE], spots: [2, 5, 0, 0] }], playTick(0, 1) + 1);
  assert.equal(s.units.filter((u) => u.owner === 0).length, 1, 'only the first tank spawned');
  // Elixir after: 6 - 4 + 9 ticks of regen (25 fp each).
  assert.equal(s.players[0].elixirFP, 6 * FP - 4 * FP + 9 * Math.floor(FP / 40));
  // Two 3-cost cards fit.
  const wif = id('WIF');
  const btc = id('BTC');
  const s3 = replay(9, undefined, [{ cards: [wif, btc, NONE, NONE], spots: [2, 1, 0, 0] }], playTick(0, 1) + 1);
  assert.equal(s3.units.filter((u) => u.owner === 0).length, 4 + 1);
});

test('finalResult: winner and crowns come from the towers', () => {
  const s = replay(42, undefined, WAVES, resultTick(TOTAL_WAVES));
  const r = finalResult(s);
  assert.ok([0, 1, 2].includes(r.winner));
  if (r.winner === 2) assert.equal(r.crowns[0], r.crowns[1]);
  else if (s.phase === 'ended') assert.ok(r.crowns[r.winner] >= r.crowns[1 - r.winner]);
  assert.equal(matchCardOf(id('BTC')).coinId, 'BTC');
  assert.equal(matchCardOf(id('BTC')).level, 1);
});
