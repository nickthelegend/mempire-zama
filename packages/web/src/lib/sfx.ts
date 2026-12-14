/** The Seeker app's own sound set (public/sfx), plus the battle music bed. Mute is remembered. */
const MUTE = "mempire.muted.v1";
type Name = "click" | "deploy" | "tower" | "victory" | "defeat" | "chest" | "reward" | "coin" | "error";
const cache = new Map<Name, HTMLAudioElement>();
let muted = (() => {
  try {
    return localStorage.getItem(MUTE) === "1";
  } catch {
    return false;
  }
})();
const subs = new Set<(m: boolean) => void>();
export const isMuted = () => muted;
export const onMuted = (f: (m: boolean) => void) => (subs.add(f), () => void subs.delete(f));
export function setMuted(m: boolean) {
  muted = m;
  try {
    localStorage.setItem(MUTE, m ? "1" : "0");
  } catch {
    /* ignore */
  }
  if (m) music(false);
  subs.forEach((f) => f(m));
}
export function sfx(name: Name, volume = 0.6) {
  if (muted) return;
  let a = cache.get(name);
  if (!a) {
    a = new Audio(`/sfx/sfx_${name}.mp3`);
    cache.set(name, a);
  }
  const n = a.cloneNode(true) as HTMLAudioElement;
  n.volume = volume;
  void n.play().catch(() => {});
}
let bed: HTMLAudioElement | null = null;
export function music(on: boolean) {
  if (on && !muted) {
    bed ??= Object.assign(new Audio("/sfx/music_battle.m4a"), { loop: true, volume: 0.22 });
    void bed.play().catch(() => {});
  } else bed?.pause();
}
export const buzz = (ms: number | number[]) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* ignore */
  }
};
