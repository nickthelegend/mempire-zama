import { useEffect, useState } from "react";
import type { Hex } from "viem";
import type { Stats } from "./api.ts";
import { player } from "./burner.ts";
import { readMine } from "./fhe.ts";
import { setArenaSkin } from "../three/skin.ts";

/** Arena skins. Neon Night is free; the rest are bought with confidential Gems (skin id = index in the shop). */
export const SKINS = [
  { id: 0, key: "neon", name: "Neon Night", price: 0, art: "/ui/skin-neon.jpg" },
  { id: 1, key: "default", name: "Classic Daylight", price: 60, art: "/ui/skin-default.jpg" },
  { id: 2, key: "golden", name: "Golden Hour", price: 90, art: "/ui/skin-golden.jpg" },
  { id: 3, key: "frozen", name: "Frozen Ledger", price: 120, art: "/ui/skin-frozen.jpg" },
] as const;

const EQUIP = "mempire.skin.v1";
export function equippedSkin(): number {
  try {
    const n = Number(localStorage.getItem(EQUIP) ?? "0");
    return n >= 0 && n < SKINS.length ? n : 0;
  } catch {
    return 0;
  }
}
export function equipSkin(id: number) {
  try {
    localStorage.setItem(EQUIP, String(id));
  } catch {
    /* ignore */
  }
}
/** Call before an arena mounts: textures are painted once per mount. */
export const applyEquippedSkin = () => setArenaSkin(SKINS[equippedSkin()].key);

// The last balance this tab decrypted, shown in the top bar until hidden (it never leaves the browser).
let shown: number | null = null;
const subs = new Set<(v: number | null) => void>();
const publish = (v: number | null) => {
  shown = v;
  subs.forEach((f) => f(v));
};
export function useShownGems() {
  const [v, setV] = useState(shown);
  useEffect(() => {
    subs.add(setV);
    return () => void subs.delete(setV);
  }, []);
  return v;
}

/** Decrypt your Gems balance with your own key (the token is ERC-7984: nobody else can read it). */
export function useGemsReveal() {
  const [gems, setGems] = useState<{ value: number; ms: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function reveal(stats: Stats | null) {
    if (!stats?.gemsContract) return setErr("Setup required: the relay doesn't report a Gems contract yet.");
    if (!stats.gemsHandle) {
      publish(0);
      return setGems({ value: 0, ms: 0 });
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await readMine(player(), stats.gemsContract, [stats.gemsHandle as Hex]);
      setGems({ value: r.values[0], ms: r.ms });
      publish(r.values[0]);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return { gems, busy, err, reveal, hide: () => (setGems(null), publish(null)) };
}

/** Which skins you own: each is an encrypted bool only your key can decrypt. */
export async function revealSkins(stats: Stats): Promise<boolean[]> {
  if (!stats.skinContract || !stats.skinHandles) throw new Error("Setup required: the relay doesn't report skins yet.");
  const hs = stats.skinHandles.map((h, i) => ({ h, i })).filter((x) => !!x.h) as { h: Hex; i: number }[];
  const owned = [true, false, false, false];
  if (!hs.length) return owned;
  const r = await readMine(player(), stats.skinContract, hs.map((x) => x.h));
  hs.forEach((x, k) => {
    owned[x.i + 1] = r.values[k] !== 0;
  });
  return owned;
}
