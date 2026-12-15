/** The battles this browser key played, newest first (the chain keeps the real record; this is just the list). */
export type Played = { id: string; matchId?: string; foe: string; at: number; result?: "win" | "loss" | "draw" };
const KEY = "mempire.matches.v1";
export function playedMatches(): Played[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Played[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
export function rememberMatch(p: Played) {
  const list = playedMatches().filter((m) => m.id !== p.id);
  const prev = playedMatches().find((m) => m.id === p.id);
  list.unshift({ ...prev, ...p, at: prev?.at ?? p.at, result: p.result ?? prev?.result });
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    /* ignore */
  }
}
/** Drop a battle the relay no longer knows (it never reached the chain's end), so Home stops linking to it. */
export function forgetMatch(id: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify(playedMatches().filter((m) => m.id !== id)));
    if (localStorage.getItem("mempire.lastMatch.v1") === id) localStorage.removeItem("mempire.lastMatch.v1");
  } catch {
    /* ignore */
  }
}
