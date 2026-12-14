import type { Hex } from "viem";
import { create } from "zustand";
import { bindArenaStore, type ArenaState } from "../three/arenaStore.ts";
import { setArenaSkin } from "../three/skin.ts";
import { ROSTER } from "./roster.ts";
import { matchCardOf } from "../sim/index.ts";
import { publicClient } from "./fhe.ts";

/** Every roster card, indexed by card id: freeHand units carry their card id as cardIndex, so this skins any unit. */
const ALL = ROSTER.map((c) => matchCardOf(c.id));
export const useBattleArena = create<ArenaState>(() => ({ sim: null, perspective: 0, playerDeck: ALL, botDeck: ALL }));
bindArenaStore(useBattleArena);
setArenaSkin("neon");

const handAbi = [
  {
    type: "function",
    name: "handOf",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint256" }, { name: "seat", type: "uint8" }],
    outputs: [{ name: "hand", type: "bytes32[4]" }, { name: "next", type: "bytes32" }],
  },
] as const;

/** The encrypted hand handles the contract keeps for a seat: 4 hand slots and the next card in the queue. */
export async function handHandles(contract: Hex, id: string, seat: number): Promise<{ hand: Hex[]; next: Hex }> {
  const [hand, next] = (await publicClient.readContract({ address: contract, abi: handAbi, functionName: "handOf", args: [BigInt(id), seat] })) as unknown as [readonly Hex[], Hex];
  return { hand: [...hand], next };
}
