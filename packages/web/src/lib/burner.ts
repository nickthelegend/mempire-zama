import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

/**
 * Your player key. It lives only in this browser (localStorage). It signs your deck and your sealed plays, and your
 * user-decryption permit: that permit is what lets the Zama KMS show YOUR hand to you and nobody else. It holds no
 * ETH; the Mempire relay submits your signed moves and pays the gas.
 */
const KEY = "mempire.player.v1";
const PROFILE = "mempire.profile.v1";
const DECK = "mempire.deck.v1";

let mem: `0x${string}` | null = null;
export function player() {
  let k: `0x${string}` | null = mem;
  try {
    k = (localStorage.getItem(KEY) as `0x${string}` | null) ?? k;
  } catch {
    /* storage blocked: an in-memory key for this tab */
  }
  if (!k) {
    k = generatePrivateKey();
    try {
      localStorage.setItem(KEY, k);
    } catch {
      /* ignore */
    }
  }
  mem = k;
  return privateKeyToAccount(k);
}

function load<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

export type Profile = { name: string };
export const loadProfile = (): Profile => load<Profile>(PROFILE, { name: "" });
const PROFILE_EVENT = "mempire:profile";
export const saveProfile = (p: Profile) => {
  save(PROFILE, p);
  window.dispatchEvent(new Event(PROFILE_EVENT));
};
/** Calls back whenever the profile is saved; returns the unsubscribe. */
export const onProfile = (cb: () => void) => {
  window.addEventListener(PROFILE_EVENT, cb);
  return () => window.removeEventListener(PROFILE_EVENT, cb);
};
export const loadDeck = (fallback: number[]): number[] => {
  const d = load<number[] | null>(DECK, null);
  return Array.isArray(d) && d.length === 8 && new Set(d).size === 8 && d.every((x) => Number.isInteger(x) && x >= 0 && x < 32) ? d : fallback;
};
export const saveDeck = (d: number[]) => save(DECK, d);
