import { type Hex, type LocalAccount } from "viem";
import { sepolia } from "viem/chains";

const domain = (contract: Hex) => ({ name: "Mempire", version: "1", chainId: sepolia.id, verifyingContract: contract }) as const;
export const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 900);

/** A play byte: hand slot in bits 0-2 (4+ = no play), drop spot in bits 3-5. */
export const playByte = (slot: number | null, spot: number) => (slot === null ? 7 : (slot & 7) | ((spot & 7) << 3));

const V2 = {
  Daily: [
    { name: "player", type: "address" },
    { name: "day", type: "uint32" },
    { name: "deadline", type: "uint64" },
  ],
  BuySkin: [
    { name: "player", type: "address" },
    { name: "skin", type: "uint8" },
    { name: "deadline", type: "uint64" },
  ],
  Coach: [
    { name: "matchId", type: "uint256" },
    { name: "seat", type: "uint8" },
    { name: "coach", type: "address" },
    { name: "on", type: "bool" },
    { name: "deadline", type: "uint64" },
  ],
} as const;
type Dom = { name: string; version: string; verifyingContract: Hex };
const dom2 = (d: Dom) => ({ name: d.name, version: d.version, chainId: sepolia.id, verifyingContract: d.verifyingContract }) as const;

export const signDaily = (acc: LocalAccount, d: Dom, player: Hex, day: number, dl: bigint) =>
  acc.signTypedData!({ domain: dom2(d), types: V2, primaryType: "Daily", message: { player, day, deadline: dl } });
export const signBuySkin = (acc: LocalAccount, d: Dom, player: Hex, skin: number, dl: bigint) =>
  acc.signTypedData!({ domain: dom2(d), types: V2, primaryType: "BuySkin", message: { player, skin, deadline: dl } });
export const signCoach = (acc: LocalAccount, contract: Hex, matchId: bigint, seat: number, coach: Hex, on: boolean, dl: bigint) =>
  acc.signTypedData!({ domain: domain(contract), types: V2, primaryType: "Coach", message: { matchId, seat, coach, on, deadline: dl } });
