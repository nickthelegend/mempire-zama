import { type Hex, type LocalAccount, BaseError, ContractFunctionRevertedError, createWalletClient, http } from "viem";
import { sepolia } from "viem/chains";

import { mempireAbi } from "../../../contracts/abi/MempireArena.ts";
import { RPC_URL } from "./config.ts";
import { publicClient } from "./fhe.ts";

/** FHE-heavy calls get a fixed gas limit: a lagging RPC node's estimate can miss the seal that makes a call resolve the wave. */
const GAS: Record<string, bigint> = { submitDeck: 18_000_000n, seal: 18_000_000n, accept: 2_500_000n, dispute: 300_000n };

/** Plain words for MempireArena's custom errors. */
const WORDS: Record<string, string> = {
  NotSeat: "This key isn't seated in that match.",
  AlreadyDealt: "Your deck is already on-chain.",
  AlreadySealed: "You already sealed this wave.",
  BadPhase: "Too late: this wave is closed.",
  BadWave: "That wave is over.",
  NotLoser: "Only the losing seat signs a result off.",
};

/**
 * Sends one of YOUR moves to MempireArena from your own player key. Since v4 the encrypted inputs are bound to your
 * address, so nobody else (not the relay) can carry, replay or censor them; the relay only tops up your gas.
 * Simulates first so a revert comes back in plain words, then waits for the receipt.
 */
export async function sendMove(account: LocalAccount, contract: Hex, functionName: "submitDeck" | "seal" | "accept" | "dispute", args: readonly unknown[]): Promise<{ hash: Hex; block: bigint }> {
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });
  try {
    await publicClient.simulateContract({ address: contract, abi: mempireAbi, functionName, args, account } as never);
  } catch (e) {
    const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    const name = rev instanceof ContractFunctionRevertedError ? rev.data?.errorName : undefined;
    if (name && WORDS[name]) throw Object.assign(new Error(WORDS[name]), { code: name });
    const msg = (e as { shortMessage?: string }).shortMessage ?? (e as Error).message;
    if (/insufficient funds/i.test(msg)) throw new Error("Your player key is out of Sepolia gas. Open Home in a new tab and start a battle: the relay tops your key up, then come back here (this battle keeps running).");
    throw new Error(msg.split("\n")[0]);
  }
  const hash = await wallet.writeContract({ address: contract, abi: mempireAbi, functionName, args, gas: GAS[functionName] } as never);
  const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (rc.status !== "success") throw new Error(`Your ${functionName === "submitDeck" ? "deck" : functionName} reverted on-chain (${hash.slice(0, 10)}…)`);
  return { hash, block: rc.blockNumber };
}

/** Whether a seat's deck is already dealt (a reload or a second tab must not send it twice). */
export async function dealtOnChain(contract: Hex, matchId: string, seat: number): Promise<boolean> {
  const m = (await publicClient.readContract({ address: contract, abi: mempireAbi, functionName: "getMatch", args: [BigInt(matchId)] })) as { dealt: readonly boolean[] };
  return !!m.dealt[seat];
}

/** The pinned arena (VITE_ARENA_ADDRESS) must match what the relay reports, and its on-chain relayer must match too. */
export async function checkArena(pinned: Hex | undefined, reported: Hex, relayer: Hex) {
  if (pinned && pinned.toLowerCase() !== reported.toLowerCase()) throw new Error(`The relay points at a different arena (${reported}) than this app's ${pinned}. Not playing.`);
  const onchain = (await publicClient.readContract({ address: reported, abi: mempireAbi, functionName: "relayer" })) as Hex;
  if (onchain.toLowerCase() !== relayer.toLowerCase()) throw new Error("The relay's address doesn't match the arena's on-chain relayer. Not playing.");
}
