/**
 * Sealed Waves: Mempire's deterministic engine driven by the plays the contract reveals.
 *
 * On-chain (MempireArena on Sepolia), each seat seals up to two plays per wave under FHE. The contract picks each
 * play's card out of the seat's encrypted hand and publishes only `card` and `spot`. Everything here is a pure
 * function of (seed, revealed waves), so anyone can replay a match from the contract's events and check the
 * winner, crowns and final hash the relay settled.
 *
 * Timing: wave w's plays land at tick w * WAVE_TICKS + j * PLAY_GAP_TICKS (j = 0 for play A, 1 for play B), seat 0
 * before seat 1. Four waves of 20 s are regulation; if crowns are level the engine goes to overtime and a fifth
 * sudden-death wave is played.
 */
import { ARCHETYPE_COST, ROSTER, ROSTER_SIZE } from '../../contracts/shared/roster';
import { ARENA_H, createMatch, hashState, stepSim } from './engine';
import { FP, fp } from './fixed';
import { Archetype, FORMATS, TICKS_PER_SEC } from './types';
import type { InputEvent, MatchCard, SimState } from './types';

export const WAVE_TICKS = 20 * TICKS_PER_SEC; // 400
export const TOTAL_WAVES = 4;
export const SUDDEN_DEATH_WAVE = 4; // 0-based index of the fifth wave
export const MAX_WAVES = 5;
export const PLAYS_PER_WAVE = 2;
export const PLAY_GAP_TICKS = 8;
export const NONE = 255;
export const SPOTS = 8;
export const SEALED_FORMAT = FORMATS.sealed;

export type Wave = { cards: number[]; spots: number[] };
export type Seat = 0 | 1;

/** A roster card as the engine sees it: level 1, archetype and trait from the roster, coinId = ticker. */
export function matchCardOf(cardId: number): MatchCard {
  const c = ROSTER[cardId];
  if (!c) throw new Error(`unknown card ${cardId}`);
  return {
    coinId: c.ticker,
    name: c.ticker,
    archetype: c.archetype as MatchCard['archetype'],
    trait: c.trait as MatchCard['trait'],
    level: 1,
  };
}

/** Elixir cost of a roster card (whole elixir). */
export const elixirOf = (cardId: number) => ARCHETYPE_COST[ROSTER[cardId].archetype];

// Unit drop spots on your own half, as seat 0 (bottom; seat 1 mirrors y). x is absolute: "left" is the x = 3.5 lane
// for both seats.
const UNIT_SPOTS: [number, number][] = [
  [3.5, 3.5], // 0 left lane, back
  [3.5, 9], // 1 left lane, mid
  [3.5, 13.5], // 2 left lane, front (at the bridge)
  [14.5, 3.5], // 3 right lane, back
  [14.5, 9], // 4 right lane, mid
  [14.5, 13.5], // 5 right lane, front
  [9, 5], // 6 centre, back
  [9, 12], // 7 centre, front
];
// Spell targets on the enemy half, as seat 0 (the enemy is on top; seat 1 mirrors y).
const SPELL_SPOTS: [number, number][] = [
  [3.5, 26], // 0 enemy left princess
  [14.5, 26], // 1 enemy right princess
  [9, 29.5], // 2 enemy king
  [3.5, 18], // 3 left bridge (their side)
  [14.5, 18], // 4 right bridge (their side)
  [9, 22], // 5 centre
  [3.5, 29.5], // 6 left back
  [14.5, 29.5], // 7 right back
];
export const UNIT_SPOT_NAMES = ['left back', 'left mid', 'left bridge', 'right back', 'right mid', 'right bridge', 'centre back', 'centre front'] as const;
export const SPELL_SPOT_NAMES = ['left princess', 'right princess', 'king', 'left bridge', 'right bridge', 'centre', 'left back', 'right back'] as const;

/** Where a play lands, in fixed-point tiles. Spots are taken mod 8. */
export function spotToXY(seat: Seat, archetype: number, spot: number): { x: number; y: number } {
  const table = archetype === Archetype.Spell ? SPELL_SPOTS : UNIT_SPOTS;
  const [tx, ty] = table[((spot % SPOTS) + SPOTS) % SPOTS];
  const x = fp(tx);
  const y = fp(ty);
  return { x, y: seat === 0 ? y : ARENA_H - y };
}

/** Fog-of-war bits in a revealed spot byte (contract: spot | ambushed << 3 | surge << 4) → engine flags. */
export const AMBUSHED_BIT = 8;
export const SURGED_BIT = 16;
export const fogOf = (spotByte: number) => ((spotByte & AMBUSHED_BIT) ? 1 : 0) | ((spotByte & SURGED_BIT) ? 2 : 0);
/** Ambush lanes: 0 left, 1 right, 2 centre, 3 none. Unit spots 0-2 left, 3-5 right, 6-7 centre. */
export const NO_TRAP = 3;
export const LANE_NAMES = ['left', 'right', 'centre'] as const;
/**
 * Spot and lane names are in world x ("left" = x 3.5). Seat 0's camera looks down the field from the low-z end, so on
 * its screen world-left is on the right. Every name a player reads goes through this, so "left" means their left.
 */
export const seenFrom = (seat: 0 | 1, name: string): string =>
  seat === 1 ? name : name.replace(/\b(left|right|Left|Right)\b/g, (m) => ({ left: 'right', right: 'left', Left: 'Right', Right: 'Left' })[m as 'left']);
export const laneOfSpot = (spot: number) => ((spot & 7) < 3 ? 0 : (spot & 7) < 6 ? 1 : 2);

/** The tick a wave's play lands on. */
export const playTick = (wave: number, play: number) => wave * WAVE_TICKS + play * PLAY_GAP_TICKS;
/** Step to this tick to evaluate the result after `waves` waves (the end check runs on the bell tick itself). */
export const resultTick = (waves: number) => waves * WAVE_TICKS + 1;

/** The input events of the revealed waves. NONE (255) or an out-of-range card is no play. */
export function eventsOf(waves: Wave[]): InputEvent[] {
  const out: InputEvent[] = [];
  waves.forEach((w, wi) => {
    for (let seat = 0 as Seat; seat < 2; seat = (seat + 1) as Seat) {
      for (let j = 0; j < PLAYS_PER_WAVE; j++) {
        const i = seat * PLAYS_PER_WAVE + j;
        const card = w.cards[i];
        if (card === undefined || card === NONE || card >= ROSTER_SIZE) continue;
        const mc = matchCardOf(card);
        const raw = w.spots[i] ?? 0;
        const { x, y } = spotToXY(seat, mc.archetype, raw & 7);
        const flags = fogOf(raw);
        out.push({ tick: playTick(wi, j), player: seat, deckIndex: card, x, y, card: mc, ...(flags ? { flags } : {}) });
      }
    }
  });
  return out;
}

/** Decks are irrelevant in freeHand play (cards travel with the plays); eight level-1 cards keep towers at level 1. */
const placeholderDeck = () => [0, 1, 2, 3, 4, 5, 6, 7].map(matchCardOf);

export function newSealedMatch(seed: number): SimState {
  return createMatch(seed >>> 0, [placeholderDeck(), placeholderDeck()], SEALED_FORMAT);
}

/**
 * Incremental replay for animation: step forward tick by tick without restarting from tick 0. Produces exactly the
 * same states as replay(): if new waves change any input at or before the current tick, it restarts.
 */
export class Replayer {
  readonly seed: number;
  private _state: SimState;
  private byTick = new Map<number, InputEvent[]>();
  private key = '';

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this._state = newSealedMatch(this.seed);
  }

  get state(): SimState {
    return this._state;
  }

  setWaves(waves: Wave[]): void {
    const events = eventsOf(waves);
    const key = JSON.stringify(events.map((e) => [e.tick, e.player, e.deckIndex, e.x, e.y]));
    if (key === this.key) return;
    const prev = this.byTick;
    const next = new Map<number, InputEvent[]>();
    for (const e of events) {
      const l = next.get(e.tick);
      if (l) l.push(e);
      else next.set(e.tick, [e]);
    }
    // Restart if any already-stepped tick's inputs changed.
    const ticks = new Set([...prev.keys(), ...next.keys()]);
    let restart = false;
    for (const t of ticks) {
      if (t >= this._state.tick) continue;
      if (JSON.stringify((prev.get(t) ?? []).map((e) => [e.player, e.deckIndex, e.x, e.y])) !== JSON.stringify((next.get(t) ?? []).map((e) => [e.player, e.deckIndex, e.x, e.y]))) {
        restart = true;
        break;
      }
    }
    this.byTick = next;
    this.key = key;
    if (restart) this._state = newSealedMatch(this.seed);
  }

  /** Step until state.tick === tick (or the match ends). No-op if already past. */
  stepTo(tick: number): void {
    const s = this._state;
    while (s.tick < tick && s.phase !== 'ended') stepSim(s, this.byTick.get(s.tick) ?? []);
  }
}

/** Replay a match from its seed and revealed waves up to (not including) `untilTick`. */
export function replay(seed: number, _decks: unknown, waves: Wave[], untilTick: number): SimState {
  const r = new Replayer(seed);
  r.setWaves(waves);
  r.stepTo(untilTick);
  return r.state;
}

/** Crowns per seat: enemy princess towers destroyed (1 each), or 3 if the enemy king fell. */
export function crownsOf(state: SimState): [number, number] {
  const c = (enemyBase: number) => {
    if (state.towers[enemyBase + 2].hp <= 0) return 3;
    return (state.towers[enemyBase].hp <= 0 ? 1 : 0) + (state.towers[enemyBase + 1].hp <= 0 ? 1 : 0);
  };
  return [c(3), c(0)];
}

/** True when regulation ended with crowns level: the relay opens the sudden-death wave. */
export const needsSuddenDeath = (state: SimState) => state.phase === 'overtime';

export type FinalResult = { winner: 0 | 1 | 2; crowns: [number, number]; hash: `0x${string}`; tick: number };

/** The settled result: winner (2 = draw), crowns, and the state hash (FNV-1a, padded to bytes32). */
export function finalResult(state: SimState): FinalResult {
  const crowns = crownsOf(state);
  let winner: 0 | 1 | 2;
  if (state.winner === 0 || state.winner === 1) winner = state.winner;
  else if (state.winner === -2) winner = 2;
  else winner = crowns[0] === crowns[1] ? 2 : crowns[0] > crowns[1] ? 0 : 1;
  const hash = `0x${hashState(state).toString(16).padStart(64, '0')}` as const;
  return { winner, crowns, hash, tick: state.tick };
}

/** Current elixir of a seat, in whole elixir (floored). */
export const elixirNow = (state: SimState, seat: Seat) => Math.floor(state.players[seat].elixirFP / FP);
