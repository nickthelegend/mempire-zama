import { type Address, type Hex, createPublicClient, createWalletClient, http, parseEventLogs } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import { mempireAbi } from "../../contracts/abi/MempireArena.ts";
import { CONTRACT, RPC_URL, requireKey } from "./config.ts";

export const Phase = { None: 0, Deck: 1, Sealing: 2, Revealing: 3, Settling: 4, Chest: 5, Over: 6 } as const;
export const WAVE_WINDOW_S = 180;
export const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC_URL, { retryCount: 4 }) });
export const contract = { address: CONTRACT, abi: mempireAbi } as const;

export const DOMAIN = { name: "Mempire", version: "1", chainId: sepolia.id, verifyingContract: CONTRACT } as const;
export const TYPES = {
  Deck: [
    { name: "matchId", type: "uint256" },
    { name: "seat", type: "uint8" },
    { name: "cardsHash", type: "bytes32" },
    { name: "deadline", type: "uint64" },
  ],
  Coach: [
    { name: "matchId", type: "uint256" },
    { name: "seat", type: "uint8" },
    { name: "coach", type: "address" },
    { name: "on", type: "bool" },
    { name: "deadline", type: "uint64" },
  ],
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
  Seal: [
    { name: "matchId", type: "uint256" },
    { name: "wave", type: "uint8" },
    { name: "seat", type: "uint8" },
    { name: "playA", type: "bytes32" },
    { name: "playB", type: "bytes32" },
    { name: "trap", type: "bytes32" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

/** A play byte: hand slot 0-3 (4-7 = no play) and spot 0-7. */
export const playByte = (slot: number, spot: number) => (slot & 7) | ((spot & 7) << 3);

/**
 * The relayer sends nearly every write to MempireArena (players only sign), so the chain state at its last receipt's
 * block is the latest state that matters. Public RPCs are load-balanced and a node may lag a few blocks behind, so reads
 * and simulations are pinned to that block (retrying "header not found" until the node serving it has caught up).
 */
let pinned: bigint | undefined;
export const pin = (b: bigint) => {
  if (!pinned || b > pinned) pinned = b;
};
export const at = () => (pinned ? { blockNumber: pinned } : {});

export async function retryRead<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (i >= 8 || !/header not found|unknown block|missing trie node|block not found/i.test(msg)) throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

export async function getMatch(id: bigint) {
  return retryRead(() => publicClient.readContract({ ...contract, functionName: "getMatch", args: [id], ...at() }));
}

export async function handOf(id: bigint, seat: number): Promise<{ hand: Hex[]; next: Hex }> {
  const [hand, next] = await retryRead(() => publicClient.readContract({ ...contract, functionName: "handOf", args: [id, seat], ...at() }));
  return { hand: [...hand], next };
}

export async function pendingHandles(id: bigint): Promise<Hex[]> {
  return [...(await retryRead(() => publicClient.readContract({ ...contract, functionName: "pendingHandles", args: [id], ...at() })))];
}

export async function chestHandles(id: bigint): Promise<[Hex, Hex]> {
  const [card, roll] = await retryRead(() => publicClient.readContract({ ...contract, functionName: "chestHandles", args: [id], ...at() }));
  return [card, roll];
}

const FHE_GAS: Record<string, bigint> = { submitDeck: 15_000_000n, seal: 12_000_000n, closeWave: 12_000_000n, settle: 2_500_000n };

export type TxLog = ReturnType<typeof parseEventLogs<typeof mempireAbi>>;
export type Written = { hash: Hex; logs: TxLog; gas: bigint; block: bigint };

/** The relayer: pays gas for every move. Players and the AI seat only sign (EIP-712); they never hold ETH. */
let relayerSingleton: ReturnType<typeof makeRelayer> | undefined;
/** One relayer per process: a single nonce queue for every writer. */
export function relayer() {
  return (relayerSingleton ??= makeRelayer());
}

function makeRelayer() {
  const account = privateKeyToAccount(requireKey("MEMPIRE_RELAYER_KEY"));
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });
  let queue: Promise<unknown> = Promise.resolve();
  /** Sends one contract call at a time (one nonce stream; closeWave simulates at the latest block because its check is on block time), simulating first so a revert fails loudly with its reason. */
  async function write(functionName: string, args: readonly unknown[], opts: { latest?: boolean } = {}): Promise<Written> {
    const job = queue.then(async () => {
      const { request } = await retryRead(() => publicClient.simulateContract({ ...contract, account, functionName, args, ...(opts.latest ? {} : at()) } as never));
      // Public RPCs are load-balanced: a lagging node's gas estimate can miss the seal that makes this call resolve the
      // wave under FHE (7M+ gas), so the FHE-heavy calls get a fixed limit. Only gas used is paid.
      const fixed = FHE_GAS[functionName];
      const hash = await wallet.writeContract((fixed ? { ...(request as object), gas: fixed } : request) as never);
      const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 240_000 });
      if (rc.status !== "success") throw new Error(`${functionName} reverted onchain (${hash})`);
      pin(rc.blockNumber);
      return { hash, logs: parseEventLogs({ abi: mempireAbi, logs: rc.logs }), gas: rc.gasUsed, block: rc.blockNumber };
    });
    queue = job.catch(() => undefined);
    return job as Promise<Written>;
  }
  return { address: account.address as Address, account, write };
}
