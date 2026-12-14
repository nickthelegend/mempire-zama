import * as THREE from 'three';

/**
 * Unit art for the web arena. The Seeker art is already cut out (RGBA, keyed at build
 * time), so there is no runtime chroma key: a texture loads straight from the card art.
 * A unit's coinId is its roster ticker.
 */
export function artFor(coinId: string): { url: string; fallback: string } {
  const url = `/art/card_${coinId.toLowerCase()}.webp`;
  return { url, fallback: '/ui/avatar_guest.webp' };
}

const loader = new THREE.TextureLoader();
const cache = new Map<string, THREE.Texture>();
const ready = new Map<string, Promise<unknown>>();

export function warmArt(url: string): Promise<unknown> {
  let p = ready.get(url);
  if (!p) {
    p = new Promise((res) => {
      const img = new Image();
      img.onload = () => res(true);
      img.onerror = () => res(false);
      img.src = url;
    });
    ready.set(url, p);
  }
  return p;
}

export function textureFor(url: string, fallback: string, _onKeyed: (t: THREE.Texture) => void): THREE.Texture {
  const hit = cache.get(url);
  if (hit) return hit;
  const t = loader.load(url, undefined, undefined, () => {
    if (fallback === url) return;
    loader.load(fallback, (fb) => {
      t.image = fb.image;
      t.needsUpdate = true;
    });
  });
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  cache.set(url, t);
  return t;
}

/**
 * Sprite sheets: every fighter has a 4x2 atlas at /art/sprites/<ticker>.webp. Row 1 is a 4-frame walk cycle,
 * row 2 is ready, wind-up, strike, follow-through. Frames are 256x320 with the feet pinned to the same spot, so
 * switching frames never shifts the body. The sheet faces right.
 */
export const SHEET_COLS = 4;
export const SHEET_ROWS = 2;
export const FRAME = { walk0: 0, ready: 4, windup: 5, strike: 6, follow: 7 } as const;

const sheets = new Map<string, { tex: THREE.Texture; ok: Promise<boolean> }>();

export function sheetFor(coinId: string): { tex: THREE.Texture; ok: Promise<boolean> } {
  const url = `/art/sprites/${coinId.toLowerCase()}.webp`;
  let s = sheets.get(url);
  if (!s) {
    let done: (v: boolean) => void = () => {};
    const ok = new Promise<boolean>((r) => { done = r; });
    const tex = loader.load(url, () => done(true), undefined, () => done(false));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    // No mipmaps: the per-unit views share one GPU image, and sampled mip levels of the shared atlas came out
    // partly transparent (fighters looked like ghosts). Frames are drawn near their native size, so linear is enough.
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    s = { tex, ok };
    sheets.set(url, s);
  }
  return s;
}

/** A per-unit view of a shared sheet (same GPU image), so each unit can show its own frame. */
export function frameView(sheet: THREE.Texture): THREE.Texture {
  const t = sheet.clone();
  t.repeat.set(1 / SHEET_COLS, 1 / SHEET_ROWS);
  setFrame(t, 0);
  return t;
}

export function setFrame(t: THREE.Texture, i: number): void {
  const c = i % SHEET_COLS;
  const r = Math.floor(i / SHEET_COLS);
  // UV origin is bottom-left; row 0 of the atlas is the top.
  t.offset.set(c / SHEET_COLS, 1 - (r + 1) / SHEET_ROWS);
}
