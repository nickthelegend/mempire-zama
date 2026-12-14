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
