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
// Web Audio: iOS Safari blocks <audio> plays that don't come straight from a tap (everything during a wave's playback),
// so files are decoded once into buffers and played through one AudioContext, unlocked by the first touch.
type Ctx = AudioContext;
let ctx: Ctx | null = null;
const buffers = new Map<Name, AudioBuffer | "loading">();
function audio(): Ctx | null {
  if (ctx) return ctx;
  const C = (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as typeof AudioContext | undefined;
  if (!C) return null;
  ctx = new C();
  return ctx;
}
if (typeof window !== "undefined") {
  const unlock = () => {
    const a = audio();
    if (a && a.state !== "running") void a.resume();
    // a silent one-sample buffer finishes the unlock on older iOS
    if (a) {
      const b = a.createBufferSource();
      b.buffer = a.createBuffer(1, 1, 22050);
      b.connect(a.destination);
      b.start(0);
    }
  };
  for (const ev of ["pointerdown", "touchend", "keydown"]) window.addEventListener(ev, unlock, { passive: true });
}
function load(name: Name) {
  const a = audio();
  if (!a || buffers.has(name)) return;
  buffers.set(name, "loading");
  fetch(`/sfx/sfx_${name}.mp3`)
    .then((r) => r.arrayBuffer())
    .then((b) => a.decodeAudioData(b))
    .then((buf) => buffers.set(name, buf))
    .catch(() => buffers.delete(name));
}
export function sfx(name: Name, volume = 0.6) {
  if (muted) return;
  const a = audio();
  const buf = buffers.get(name);
  if (a && buf && buf !== "loading") {
    const src = a.createBufferSource();
    const g = a.createGain();
    g.gain.value = volume;
    src.buffer = buf;
    src.connect(g).connect(a.destination);
    src.start();
    return;
  }
  load(name);
  let el = cache.get(name);
  if (!el) {
    el = new Audio(`/sfx/sfx_${name}.mp3`);
    cache.set(name, el);
  }
  const n = el.cloneNode(true) as HTMLAudioElement;
  n.volume = volume;
  void n.play().catch(() => {});
}
/** Preload every file so the first battle sounds are instant. */
export function preloadSfx() {
  (["click", "deploy", "tower", "victory", "defeat", "chest", "reward", "coin", "error"] as Name[]).forEach(load);
}

// Small synthesized cues for the battle itself (no files): hits, deaths, spells, the countdown, the reveal and crowns.
type Tone = "hit" | "death" | "spell" | "tick" | "tickHot" | "reveal" | "crown";
let lastHit = 0;
export function tone(kind: Tone, volume = 0.5) {
  if (muted) return;
  const a = audio();
  if (!a || a.state !== "running") return;
  const t0 = a.currentTime;
  if (kind === "hit") {
    if (t0 - lastHit < 0.06) return; // a swarm fight would otherwise be white noise
    lastHit = t0;
  }
  const out = a.createGain();
  out.gain.value = volume;
  out.connect(a.destination);
  const osc = (type: OscillatorType, f0: number, f1: number, start: number, dur: number, peak: number) => {
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t0 + start);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + start + dur);
    g.gain.setValueAtTime(0.0001, t0 + start);
    g.gain.exponentialRampToValueAtTime(peak, t0 + start + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
    o.connect(g).connect(out);
    o.start(t0 + start);
    o.stop(t0 + start + dur + 0.02);
  };
  const noise = (dur: number, freq: number, peak: number, q = 1) => {
    const n = a.createBuffer(1, Math.ceil(a.sampleRate * dur), a.sampleRate);
    const d = n.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const src = a.createBufferSource();
    const f = a.createBiquadFilter();
    const g = a.createGain();
    src.buffer = n;
    f.type = "bandpass";
    f.frequency.value = freq;
    f.Q.value = q;
    g.gain.value = peak;
    src.connect(f).connect(g).connect(out);
    src.start(t0);
  };
  switch (kind) {
    case "hit":
      noise(0.07, 1800, 0.5, 0.8);
      osc("triangle", 180, 70, 0, 0.09, 0.35);
      break;
    case "death":
      osc("square", 520, 90, 0, 0.28, 0.12);
      noise(0.18, 600, 0.3);
      break;
    case "spell":
      noise(0.45, 900, 0.6, 0.6);
      osc("sawtooth", 220, 880, 0, 0.35, 0.08);
      break;
    case "tick":
      osc("square", 1400, 1400, 0, 0.035, 0.12);
      break;
    case "tickHot":
      osc("square", 1900, 1900, 0, 0.05, 0.18);
      break;
    case "reveal":
      osc("triangle", 523, 523, 0, 0.18, 0.3);
      osc("triangle", 784, 784, 0.12, 0.22, 0.3);
      osc("triangle", 1047, 1047, 0.24, 0.4, 0.32);
      break;
    case "crown":
      [659, 784, 988, 1319].forEach((f, i) => osc("triangle", f, f, i * 0.08, 0.3, 0.3));
      noise(0.5, 4000, 0.15, 0.4);
      break;
  }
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
