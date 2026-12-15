import type { Hex } from "viem";
import { API } from "./config.ts";

export type Seat = { address: Hex; name: string; bot: boolean };
export type Wave = { cards: number[]; spots: number[] };
export type Tx = { label: string; hash: Hex; gas?: string | number; at: number };
export type Phase = "lobby" | "deck" | "dealing" | "sealing" | "revealing" | "settling" | "review" | "chest" | "over" | "error";
export type Match = {
  id: string;
  phase: Phase;
  error?: string;
  seed: number;
  seats: Seat[];
  wave: number;
  waves: Wave[];
  sealed: [boolean, boolean];
  deadline?: number;
  suddenDeath: boolean;
  result?: { winner: 0 | 1 | 2; crowns: [number, number]; finalHash: Hex };
  /** v5: the relayer proposes the result; the losing seat signs it off (or disputes) from its own key. */
  review?: { until: number; accepted: [boolean, boolean]; disputed?: boolean; finalized?: boolean };
  voided?: boolean;
  chest?: { card: number; rarity: number };
  taunts: { wave: number; text: string }[];
  txs: Tx[];
  mode?: "ai" | "friend";
  matchId?: string; // on-chain id: sign with this (equals id for AI matches; a friend lobby gets one on join)
  decked?: [boolean, boolean];
  emotes?: { seat: 0 | 1; emote: Emote; at: number }[];
  coach?: { wave: number; plays: { slot: number; spot: number }[]; text: string; source?: "haiku" | "heuristic" };
  coachOn?: boolean;
  coachAddress?: Hex;
};
export const EMOTES = ["gg", "gm", "lfg", "wagmi", "hodl"] as const;
export type Emote = (typeof EMOTES)[number];
export type SignDomain = { name: string; version: string; verifyingContract: Hex };
export type Info = { contract: Hex; relayer: Hex; relayerEth: string; ai: Hex; llm: boolean | string; live: boolean | number; gems?: Hex; coach?: Hex; signDomain?: SignDomain };
export type Stats = {
  games: number; wins: number; owned: number[];
  streak?: number; lastDay?: number; claimedToday?: boolean;
  gemsHandle?: Hex | null; gemsContract?: Hex; skinHandles?: (Hex | null)[]; skinContract?: Hex; prices?: number[];
};
export type BoardRow = { address: Hex; name: string; games: number; wins: number };
export type MyMatch = { id: string; matchId?: string; mode?: "ai" | "friend"; foeAddress?: Hex; foe: string; phase: Phase; winner?: number; mySeat: number; at: number };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    // Only bodies need a content type; a plain GET then skips the CORS preflight (half the requests while polling).
    const headers = init?.body ? { "content-type": "application/json", ...(init?.headers ?? {}) } : init?.headers;
    res = await fetch(`${API}${path}`, { ...init, headers });
  } catch {
    throw new Error("Can't reach the Mempire relay. Check your connection and try again.");
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* not json */
  }
  if (!res.ok) {
    const err = (body as { error?: string } | null)?.error;
    // No JSON error means the relay itself didn't answer (down, restarting, or a proxy error page).
    const msg = err ?? (res.status >= 500 || !text || text.trimStart().startsWith("<") ? `The Mempire relay isn't answering (HTTP ${res.status}). Try again in a minute.` : text.slice(0, 200));
    throw new Error(msg);
  }
  return body as T;
}

export const api = {
  info: () => call<Info>("/api/info"),
  create: (address: Hex, name: string, mode: "ai" | "friend" = "ai") => call<Match>("/api/matches", { method: "POST", body: JSON.stringify({ address, name, mode }) }),
  match: (id: string, address?: Hex, sig?: Hex) => call<Match>(`/api/matches/${id}${address ? `?address=${address}${sig ? `&sig=${sig}` : ""}` : ""}`),
  join: (id: string, address: Hex, name: string) => call<Match>(`/api/matches/${id}/join`, { method: "POST", body: JSON.stringify({ address, name }) }),
  emote: (id: string, address: Hex, emote: Emote) => call<Match>(`/api/matches/${id}/emote`, { method: "POST", body: JSON.stringify({ address, emote }) }),
  coach: (id: string, body: { address: Hex; on: boolean; deadline: string; sig: Hex }) => call<Match>(`/api/matches/${id}/coach`, { method: "POST", body: JSON.stringify(body) }),
  daily: (body: { address: Hex; day: number; deadline: string; sig: Hex }) => call<{ tx?: Hex; streak?: number }>("/api/daily", { method: "POST", body: JSON.stringify(body) }),
  buy: (body: { address: Hex; skin: number; deadline: string; sig: Hex }) => call<{ tx?: Hex }>("/api/shop/buy", { method: "POST", body: JSON.stringify(body) }),
  leaderboard: () => call<{ rows: BoardRow[] }>("/api/leaderboard"),
  myMatches: (address: Hex) => call<{ rows: MyMatch[] }>(`/api/matches?address=${address}`),
  /** Tell the relay about a deck / seal you sent from your own key (it checks the receipt on-chain). */
  deck: (id: string, body: { address: Hex; hash: Hex }) => call<Match>(`/api/matches/${id}/deck`, { method: "POST", body: JSON.stringify(body) }),
  seal: (id: string, body: { address: Hex; hash: Hex }) => call<Match>(`/api/matches/${id}/seal`, { method: "POST", body: JSON.stringify(body) }),
  review: (id: string, body: { address: Hex; hash: Hex }) => call<Match>(`/api/matches/${id}/review`, { method: "POST", body: JSON.stringify(body) }),
  stats: (addr: Hex) => call<Stats>(`/api/stats/${addr}`),
};
