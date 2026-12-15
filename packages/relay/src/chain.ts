import { type Address, type Hex, type LocalAccount, createPublicClient, createWalletClient, http, parseEther, parseEventLogs } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import { mempireAbi } from "../../contracts/abi/MempireArena.ts";
import { CONTRACT, RPC_URL, requireKey } from "./config.ts";

export const Phase = { None: 0, Deck: 1, Sealing: 2, Revealing: 3, Settling: 4, Chest: 5, Over: 6, Review: 7 } as const;
export const WAVE_WINDOW_S = 180;
export const REVIEW_WINDOW_S = 600;
export const DECK_WINDOW_S = 600;
export const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC_URL, { retryCount: 4 }) });
export const contract = { address: CONTRACT, abi: mempireAbi } as const;

export const DOMAIN = { name: "Mempire", version: "1", chainId: sepolia.id, verifyingContract: CONTRACT } as const;
export const TYPES = {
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
} as const;

/** A play byte: hand slot 0-3 (4-7 = no play) and spot 0-7. */
export const playByte = (slot: number, spot: number) => (slot & 7) | ((spot & 7) << 3);

/**
 * Reads are pinned to the newest block this process has seen (its own receipts, players' receipts it verified, or a
 * fresh block number while polling). Public RPCs are load-balanced and a node may lag a few blocks behind, so a read
 * never goes back in time; "header not found" is retried until the node serving it has caught up.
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

/** Moves the pin to the chain head (players now send their own deck and seals, so the relay polls for them). */
export async function syncHead() {
  pin(await publicClient.getBlockNumber());
}

export async function getMatch(id: bigint) {
  return retryRead(() => publicClient.readContract({ ...contract, functionName: "getMatch", args: [id], ...at() }));
}

export async function handOf(id: bigint, seat: number): Promise<{ hand: Hex[]; next: Hex }> {
  const [hand, next] = await retryRead(() => publicClient.readContract({ ...contract, functionName: "handOf", args: [id, seat], ...at() }));
  return { hand: [...hand], next };
}

export async function waveOf(id: bigint, wave: number) {
  return retryRead(() => publicClient.readContract({ ...contract, functionName: "waveOf", args: [id, wave], ...at() }));
}
export async function pendingHandles(id: bigint): Promise<Hex[]> {
  return [...(await retryRead(() => publicClient.readContract({ ...contract, functionName: "pendingHandles", args: [id], ...at() })))];
}

export async function chestHandles(id: bigint): Promise<[Hex, Hex]> {
  const [card, roll] = await retryRead(() => publicClient.readContract({ ...contract, functionName: "chestHandles", args: [id], ...at() }));
  return [card, roll];
}

/** Fixed limits for the FHE-heavy calls (a lagging node's estimate can miss the seal that makes a call resolve the wave). Only gas used is paid. */
export const FHE_GAS: Record<string, bigint> = { submitDeck: 18_000_000n, seal: 18_000_000n, closeWave: 18_000_000n, settle: 1_000_000n, accept: 2_500_000n, finalize: 2_500_000n };

export type TxLog = ReturnType<typeof parseEventLogs<typeof mempireAbi>>;
export type Written = { hash: Hex; logs: TxLog; gas: bigint; block: bigint };

/**
 * The relayer: creates matches, publishes KMS-proven reveals, settles, and tops up players' gas. Since v4 it never sends
 * a player's deck or seal: a seat sends its own, so its encrypted inputs are bound to its own address.
 */
let relayerSingleton: ReturnType<typeof makeWriter> | undefined;
export function relayer() {
  return (relayerSingleton ??= makeWriter(privateKeyToAccount(requireKey("MEMPIRE_RELAYER_KEY"))));
}

/** A gas top-up for a seat that sends its own moves: a whole match costs well under this at Sepolia gas prices. */
export const SEAT_GAS = parseEther("0.001");
export const SEAT_GAS_MIN = parseEther("0.0004");

/** One writer per key, each with its own nonce queue. */
export function makeWriter(account: LocalAccount) {
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });
  let queue: Promise<unknown> = Promise.resolve();
  /** Sends one contract call at a time (one nonce stream; closeWave simulates at the latest block because its check is on block time), simulating first so a revert fails loudly with its reason. */
  async function write(functionName: string, args: readonly unknown[], opts: { latest?: boolean } = {}): Promise<Written> {
    const job = queue.then(async () => {
      // A load-balanced RPC node can answer a call for a block it hasn't seen yet with older state, so a revert that a
      // just-mined transaction should have cleared (BadPhase / BadWave right after a reveal) is retried a few times
      // before it fails loudly.
      let request: unknown;
      for (let i = 0; ; i++) {
        try {
          ({ request } = await retryRead(() => publicClient.simulateContract({ ...contract, account, functionName, args, ...(opts.latest ? {} : at()) } as never)));
          break;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (i >= 5 || !/0x301c306b|0x9760fdab|BadPhase|BadWave/.test(msg)) throw e;
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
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
  /** Tops `to` up to SEAT_GAS when it holds less than SEAT_GAS_MIN. Returns the transfer hash, or null if not needed. */
  async function fund(to: Address): Promise<Hex | null> {
    const job = queue.then(async () => {
      const bal = await publicClient.getBalance({ address: to });
      if (bal >= SEAT_GAS_MIN) return null;
      const hash = await wallet.sendTransaction({ to, value: SEAT_GAS - bal } as never);
      const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 240_000 });
      if (rc.status !== "success") throw new Error(`gas top-up to ${to} failed (${hash})`);
      pin(rc.blockNumber);
      return hash;
    });
    queue = job.catch(() => undefined);
    return job as Promise<Hex | null>;
  }
  return { address: account.address as Address, account, write, fund };
}

/** A seat's own transaction, checked on-chain: sent by `from` to MempireArena, succeeded, and emitted `event`. */
export async function verifySeatTx(hash: Hex, from: Address, event: "DeckSubmitted" | "Sealed" | "Accepted" | "Disputed"): Promise<Written> {
  const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 240_000 });
  if (rc.status !== "success") throw new Error(`That transaction reverted (${hash})`);
  if (rc.from.toLowerCase() !== from.toLowerCase()) throw new Error("That transaction wasn't sent by your player key");
  if (rc.to?.toLowerCase() !== CONTRACT.toLowerCase()) throw new Error("That transaction isn't to MempireArena");
  const logs = parseEventLogs({ abi: mempireAbi, logs: rc.logs });
  if (!logs.some((l) => l.eventName === event)) throw new Error(`No ${event} event in that transaction`);
  pin(rc.blockNumber);
  return { hash, logs, gas: rc.gasUsed, block: rc.blockNumber };
}
