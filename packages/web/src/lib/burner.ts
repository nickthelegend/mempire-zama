import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

/**
 * Your player key. It lives only in this browser (localStorage). It signs your deck and your sealed plays, and your
 * user-decryption permit: that permit is what lets the Zama KMS show YOUR hand to you and nobody else. It sends your
 * encrypted deck and seals itself (their input proofs are bound to this address); the relay tops it up with a little
 * Sepolia ETH for gas when a battle starts.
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

/** The raw player key, for the user's own backup (Profile sheet → copy). Never log or render it. */
export const exportKey = (): `0x${string}` => {
  player();
  return mem as `0x${string}`;
};
/** Replaces this browser's player key with a backed-up one. Throws a readable error if the key is malformed. */
export function importKey(raw: string): `0x${string}` {
  const k = raw.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error("A key is 0x followed by 64 hex characters.");
  let address: `0x${string}`;
  try {
    address = privateKeyToAccount(k as `0x${string}`).address;
  } catch {
    throw new Error("That isn't a valid private key.");
  }
  try {
    localStorage.setItem(KEY, k);
  } catch {
    throw new Error("This browser blocks storage, so the key can't be saved.");
  }
  mem = k as `0x${string}`;
  return address;
}
