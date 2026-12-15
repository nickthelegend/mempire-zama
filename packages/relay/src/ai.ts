/**
 * The AI seat's brain. It sees exactly what a human in its seat sees: the public board (replayed from the revealed
 * waves) and its OWN hand and next card, which it user-decrypts through the KMS with its own key. It never sees the
 * other seat's hand: the FHE ACL doesn't allow it.
 *
 * Plays are a deterministic heuristic ported from Mempire's bot: spell a cluster or a finishable tower, defend the lane
 * that's being pushed, otherwise push the lane where the enemy princess is weaker, tank in front, support behind.
 * Taunts are an optional Claude Haiku line from the public board; if the call fails there is no taunt.
 */
import {
  ARCHETYPES, Archetype, FP, NONE, PLAY_GAP_TICKS, RIVER_BOT, RIVER_TOP, ROSTER, type SimState, WAVE_TICKS, elixirOf,
  fp, fpDist, laneOfSpot, spotToXY,
} from "@mempire/sim";

import { LLM_MODEL } from "./config.ts";
import { playByte } from "./chain.ts";

export type Seat = 0 | 1;
export type Plan = { plays: [number, number]; picks: { card: number; slot: number; spot: number }[]; why: string };

const NO_PLAY = playByte(4, 0);
const DEFEND = [Archetype.Splash, Archetype.Ranged, Archetype.Swarm, Archetype.Tank, Archetype.Support];
const ATTACK_LEAD = [Archetype.Tank, Archetype.Swarm, Archetype.Splash, Archetype.Ranged, Archetype.Support];
const ATTACK_BACK = [Archetype.Support, Archetype.Ranged, Archetype.Splash, Archetype.Swarm, Archetype.Tank];

const archOf = (card: number) => ROSTER[card].archetype;
const enemyTowers = (seat: Seat) => (seat === 0 ? [3, 4, 5] : [0, 1, 2]);
const onMyHalf = (seat: Seat, y: number) => (seat === 0 ? y < RIVER_TOP : y > RIVER_BOT);

/** How much a spell on spot `s` would hit: enemy units in radius, and enemy towers it could finish. */
function spellValue(state: SimState, seat: Seat, spot: number): number {
  const { x, y } = spotToXY(seat, Archetype.Spell, spot);
  const r = ARCHETYPES[Archetype.Spell].splashFP;
  let v = 0;
  for (const u of state.units) if (u.owner !== seat && u.hp > 0 && fpDist(x, y, u.x, u.y) <= r + fp(0.35)) v += u.archetype === Archetype.Swarm ? 1 : 1.5;
  for (const i of enemyTowers(seat)) {
    const t = state.towers[i];
    if (t.hp > 0 && fpDist(x, y, t.x, t.y) <= r + fp(1.2)) v += t.hp <= 128 ? 4 : 0.5;
  }
  return v;
}

/**
 * Pick up to two plays for `seat` at the start of `wave`, from the board at that wave's first tick and the seat's hand.
 * Elixir is planned the way the engine spends it: play A at the wave tick, play B 8 ticks later.
 */
export function decide(state: SimState, seat: Seat, hand: number[]): Plan {
  const perTick = state.format.elixirPerTickFP;
  let elixir = Math.min(state.format.elixirCapFP, state.players[seat].elixirFP + perTick); // play A's tick regenerates first
  const used = new Set<number>();
  const picks: Plan["picks"] = [];
  const why: string[] = [];
  const afford = (card: number, budget: number) => elixirOf(card) * FP <= budget;
  const pick = (prefs: number[], budget: number, exclude: Set<number>) => {
    for (const a of prefs) {
      const slot = hand.findIndex((c, i) => !exclude.has(i) && c !== NONE && archOf(c) === a && afford(c, budget));
      if (slot >= 0) return slot;
    }
    return -1;
  };
  const take = (slot: number, spot: number, reason: string) => {
    used.add(slot);
    picks.push({ card: hand[slot], slot, spot });
    elixir -= elixirOf(hand[slot]) * FP;
    why.push(reason);
  };

  // 1. Spell: the best spot if it's worth it.
  const spellSlot = hand.findIndex((c) => c !== NONE && archOf(c) === Archetype.Spell && afford(c, elixir));
  if (spellSlot >= 0) {
    let best = -1;
    let bestV = 0;
    for (let s = 0; s < 8; s++) {
      const v = spellValue(state, seat, s);
      if (v > bestV) [best, bestV] = [s, v];
    }
    if (best >= 0 && bestV >= 3) take(spellSlot, best, `spell on spot ${best}`);
  }

  // 2. Defend the lane being pushed.
  const threats = state.units
    .filter((u) => u.owner !== seat && u.hp > 0 && onMyHalf(seat, u.y))
    .sort((a, b) => (seat === 0 ? a.y - b.y : b.y - a.y) || a.id - b.id);
  let lane: 0 | 1;
  if (threats.length > 0 && picks.length < 2) {
    lane = threats[0].x < fp(9) ? 0 : 1;
    const slot = pick(DEFEND, elixir, used);
    if (slot >= 0) take(slot, lane === 0 ? 1 : 4, `defend ${lane === 0 ? "left" : "right"}`);
  } else {
    // 3. Push the lane where the enemy princess is weaker (or already down).
    const [l, r] = enemyTowers(seat).map((i) => state.towers[i].hp);
    lane = l <= 0 ? 0 : r <= 0 ? 1 : l <= r ? 0 : 1;
  }

  // 4. Fill the wave: a lead card at the bridge, a back-liner behind it.
  if (picks.length < 2) {
    const leading = picks.length === 0;
    const budget = leading ? elixir : elixir + PLAY_GAP_TICKS * perTick;
    const slot = pick(leading ? ATTACK_LEAD : ATTACK_BACK, budget, used);
    if (slot >= 0) {
      const a = archOf(hand[slot]);
      const front = a === Archetype.Tank || a === Archetype.Swarm;
      take(slot, front ? (lane === 0 ? 2 : 5) : lane === 0 ? 1 : 4, `${front ? "lead" : "back up"} ${lane === 0 ? "left" : "right"}`);
    }
  }
  if (picks.length === 1) {
    const slot = pick(ATTACK_BACK, elixir + PLAY_GAP_TICKS * perTick, used);
    if (slot >= 0) take(slot, lane === 0 ? 1 : 4, `support ${lane === 0 ? "left" : "right"}`);
  }

  const plays: [number, number] = [NO_PLAY, NO_PLAY];
  picks.forEach((p, i) => (plays[i] = playByte(p.slot, p.spot)));
  return { plays, picks, why: why.join(", ") || "save elixir" };
}

// ------------------------------------------------------------------ taunts

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * True if `text` names a roster card (ticker or name) that isn't in `revealed`. A taunt that names an unrevealed card
 * would look like a leak even when it's a guess, so such taunts are dropped.
 */
export function namesHiddenCard(text: string, revealed: number[]): boolean {
  const ok = new Set(revealed);
  return ROSTER.some((c, id) => {
    if (ok.has(id)) return false;
    const words = [c.ticker, c.name].filter((w) => w && w.length >= 2);
    return words.some((w) => new RegExp(`(^|[^A-Za-z0-9])\\$?${esc(w)}(?![A-Za-z0-9])`, "i").test(text));
  });
}

export async function taunt(input: { wave: number; crowns: [number, number]; towers: number[]; lastPlays: string; aiName: string; revealed: number[] }): Promise<string | undefined> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return undefined;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const system = `You are ${input.aiName}, the AI opponent in Mempire, a Clash Royale-style card battle where the fighters are coins, stocks and memes. Write ONE short Gen Z trash-talk line (max 14 words) to the human before this wave. Playful, never offensive, no hashtags, no quotes, no emojis except at most one. Don't reveal or guess any hidden cards, and never name a card unless it appears in the plays already revealed below.`;
    const user = `Wave ${input.wave + 1}. Crowns: you ${input.crowns[1]}, human ${input.crowns[0]}. Tower HP (human L, R, king, you L, R, king): ${input.towers.join(", ")}. Last wave: ${input.lastPlays || "nothing yet, the match just started"}.`;
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: LLM_MODEL, max_tokens: 120, thinking: { type: "disabled" }, system, messages: [{ role: "user", content: user }] }),
    });
    const j = (await r.json()) as { content?: { type: string; text?: string }[]; error?: { message?: string } };
    if (!r.ok) throw new Error(`LLM ${r.status}: ${j.error?.message ?? "error"}`);
    const text = (j.content ?? []).map((c) => c.text ?? "").join("").replace(/[\r\n]+/g, " ").replace(/^["']|["']$/g, "").trim().slice(0, 140);
    if (text && namesHiddenCard(text, input.revealed)) {
      console.warn(`[ai] taunt dropped: it named a card that hasn't been revealed`);
      return undefined;
    }
    return text || undefined;
  } catch (e) {
    console.warn(`[ai] taunt failed, none shown: ${(e as Error).message.slice(0, 160)}`);
    return undefined;
  } finally {
    clearTimeout(t);
  }
}

/** One Claude Haiku call; undefined on any failure (callers show no LLM text rather than a fake one). */
async function haiku(system: string, user: string, label: string): Promise<string | undefined> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return undefined;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: LLM_MODEL, max_tokens: 120, thinking: { type: "disabled" }, system, messages: [{ role: "user", content: user }] }),
    });
    const j = (await r.json()) as { content?: { type: string; text?: string }[]; error?: { message?: string } };
    if (!r.ok) throw new Error(`LLM ${r.status}: ${j.error?.message ?? "error"}`);
    const text = (j.content ?? []).map((c) => c.text ?? "").join("").replace(/[\r\n]+/g, " ").replace(/^["']|["']$/g, "").trim().slice(0, 220);
    return text || undefined;
  } catch (e) {
    console.warn(`[ai] ${label} failed: ${(e as Error).message.slice(0, 160)}`);
    return undefined;
  } finally {
    clearTimeout(t);
  }
}

/** The opt-in coach's tip: Haiku explains the heuristic's suggested plays for the seat's own (decrypted) hand. */
export async function coachTip(input: { wave: number; hand: string[]; next: string; crowns: [number, number]; towers: number[]; seat: 0 | 1; suggestion: string }) {
  const me = input.seat;
  const system = `You are a friendly Clash Royale-style coach in Mempire, where fighters are coins, stocks and memes. The player opted you in, so you can see their hidden hand. In ONE or two short sentences (max 35 words), tell them what to play this wave and why. Use the suggested plays. Name cards by ticker and never mention slot numbers (the player doesn't see them). Plain words, no emojis, no markdown.`;
  const user = `Wave ${input.wave + 1}. Their hand: ${input.hand.join(", ")}; next card: ${input.next}. Crowns: them ${input.crowns[me]}, opponent ${input.crowns[1 - me]}. Tower HP (seat 0 L, R, king, seat 1 L, R, king; they are seat ${me}): ${input.towers.join(", ")}. Suggested: ${input.suggestion}.`;
  return haiku(system, user, "coach tip");
}

/**
 * The AI's ambush: it reads your habits. It traps the lane where your revealed units went most (recent waves count
 * double), with a 30% chance of a random lane so it can't be farmed. Wave 1 is a guess. Only the AI's own key and
 * the contract ever see it: a miss is never revealed.
 */
export function aiTrap(waves: { cards: number[]; spots: number[] }[], rnd = Math.random): number {
  const score = [0, 0, 0];
  waves.forEach((w, wi) => {
    for (let i = 0; i < 2; i++) {
      const c = w.cards[i];
      if (c === NONE || c >= ROSTER.length || ROSTER[c].archetype === 5) continue;
      score[laneOfSpot(w.spots[i])] += wi >= waves.length - 2 ? 2 : 1;
    }
  });
  const best = score.indexOf(Math.max(...score));
  if (score[best] === 0 || rnd() < 0.3) return Math.floor(rnd() * 3);
  return best;
}

export const describePlays = (cards: number[], spots: number[]) =>
  cards
    .map((c, i) => (c === NONE || c >= ROSTER.length ? null : `${i < 2 ? "human" : "AI"} played ${ROSTER[c].ticker} (${["Tank", "Swarm", "Ranged", "Splash", "Support", "Spell"][ROSTER[c].archetype]}) at spot ${spots[i] & 7}${spots[i] & 8 ? " and walked into an ambush" : ""}${spots[i] & 16 ? " with a surge" : ""}`))
    .filter(Boolean)
    .join("; ");

export { WAVE_TICKS };
