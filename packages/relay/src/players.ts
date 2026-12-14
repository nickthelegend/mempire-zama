/**
 * Player-level endpoints: on-chain stats, encrypted Gems (ERC-7984) and skins, the daily streak claim, the skin shop
 * and the leaderboard. Every number here is read from MempireArena / MempireGems; the encrypted ones are returned as
 * handles for the browser to user-decrypt with the player's own key (the relay can't read them).
 */
import { type Address, type Hex, zeroHash } from "viem";

import { gemsAbi } from "../../contracts/abi/MempireGems.ts";
import { contract, publicClient, relayer } from "./chain.ts";
import { DEPLOY_BLOCK, GEMS } from "./config.ts";

export const SKIN_NAMES = ["Classic Daylight", "Golden Hour", "Frozen Ledger"] as const; // ids 1..3; the free default arena (Neon Night) is not sold
export const SKIN_PRICES = [60, 90, 120] as const;
const today = () => Math.floor(Date.now() / 86_400_000);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const orNull = (h: Hex) => (h === zeroHash ? null : h);

export function createPlayers(names: Map<string, string>) {
  const rel = relayer();
  const gems = GEMS ? ({ address: GEMS, abi: gemsAbi } as const) : undefined;
  const requireGems = () => {
    if (!gems) throw new Error("Setup required: MempireGems is not deployed (deployments/sepolia.json has no MempireGems)");
    return gems;
  };

  async function stats(a: Address) {
    const g = requireGems();
    const [[games, wins], owned, lastDay, streak, skins, bal] = await Promise.all([
      publicClient.readContract({ ...contract, functionName: "statsOf", args: [a] }),
      publicClient.readContract({ ...contract, functionName: "ownedOf", args: [a] }),
      publicClient.readContract({ ...contract, functionName: "lastDay", args: [a] }),
      publicClient.readContract({ ...contract, functionName: "streak", args: [a] }),
      publicClient.readContract({ ...contract, functionName: "skinsOf", args: [a] }),
      publicClient.readContract({ ...g, functionName: "confidentialBalanceOf", args: [a] }),
    ]);
    const ld = Number(lastDay);
    return {
      games: Number(games),
      wins: Number(wins),
      owned: owned.map(Number),
      streak: Number(streak),
      lastDay: ld === 0 ? -1 : ld,
      claimedToday: ld === today(),
      gemsHandle: orNull(bal as Hex),
      gemsContract: g.address,
      skinHandles: skins.map((h) => orNull(h as Hex)),
      skinContract: contract.address,
      prices: [...SKIN_PRICES],
    };
  }

  let board: { at: number; rows: { address: Address; name: string; games: number; wins: number }[] } | undefined;

  return {
    stats,

    relayerBalance: (a: Address) => publicClient.getBalance({ address: a }),

    /** Daily streak claim, signed by the player: Daily(address player, uint32 day, uint64 deadline). */
    async daily(player: Address, day: number, deadline: bigint, sig: Hex) {
      requireGems();
      if (!Number.isInteger(day) || day !== today()) throw new Error(`day must be today's UTC day number (${today()})`);
      const w = await rel.write("claimDaily", [player, day, deadline, sig]);
      return { tx: { label: "daily claim (+ ERC-7984 mint)", hash: w.hash, gas: Number(w.gas) }, ...(await stats(player)) };
    },

    /** Skin purchase, signed by the player: BuySkin(address player, uint8 skin, uint64 deadline). */
    async buy(player: Address, skin: number, deadline: bigint, sig: Hex) {
      requireGems();
      if (![1, 2, 3].includes(skin)) throw new Error("skin must be 1 (Classic Daylight), 2 (Golden Hour) or 3 (Frozen Ledger)");
      const w = await rel.write("buySkin", [player, skin, deadline, sig]);
      return { tx: { label: `buy ${SKIN_NAMES[skin - 1]} skin (encrypted balance check)`, hash: w.hash, gas: Number(w.gas) }, skin, ...(await stats(player)) };
    },

    /** Top 20 by on-chain wins among every address that has played on this arena. */
    async leaderboard() {
      if (board && Date.now() - board.at < 20_000) return { rows: board.rows };
      const logs = await publicClient.getContractEvents({ ...contract, eventName: "MatchCreated", fromBlock: DEPLOY_BLOCK, toBlock: "latest" });
      const addrs = new Set<string>([...names.keys()]);
      for (const l of logs) {
        const a = l.args as { seat0?: Address; seat1?: Address };
        if (a.seat0) addrs.add(a.seat0.toLowerCase());
        if (a.seat1) addrs.add(a.seat1.toLowerCase());
      }
      const rows = await Promise.all(
        [...addrs].map(async (a) => {
          const [games, wins] = await publicClient.readContract({ ...contract, functionName: "statsOf", args: [a as Address] });
          return { address: a as Address, name: names.get(a) ?? short(a), games: Number(games), wins: Number(wins) };
        }),
      );
      rows.sort((x, y) => y.wins - x.wins || y.games - x.games || x.address.localeCompare(y.address));
      board = { at: Date.now(), rows: rows.filter((r) => r.games > 0).slice(0, 20) };
      return { rows: board.rows };
    },
  };
}
