import { ZamaSDK } from "@zama-fhe/sdk";
import { sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { type Address, type Hex, type LocalAccount, createWalletClient, http } from "viem";
import { sepolia } from "viem/chains";

import { CONTRACT, RPC_URL } from "./config.ts";
import { publicClient } from "./chain.ts";

/** A Zama SDK instance bound to one key (or none, for public decryption only). */
export function createFhe(account?: LocalAccount): ZamaSDK {
  const chain = { ...sepoliaFhe, network: RPC_URL } as const;
  const walletClient = account ? createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) }) : undefined;
  const config = createConfig({
    chains: [chain],
    publicClient,
    ...(walletClient ? { walletClient } : {}),
    relayers: { [chain.id]: node() },
  } as Parameters<typeof createConfig>[0]);
  return new ZamaSDK(config);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries only the short post-transaction window where the gateway hasn't seen the new ACL yet. Fails loudly after. */
async function withRetry<T>(label: string, fn: () => Promise<T>, tries = 40): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i === tries - 1) break;
      if (i % 6 === 5) console.warn(`[fhe] ${label} attempt ${i + 1} failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}; retrying`);
      await sleep(Math.min(2500 + i * 1500, 10_000));
    }
  }
  throw new Error(`${label} failed after ${tries} attempts: ${last instanceof Error ? last.message : String(last)}`);
}

export type PublicReveal = { clearValues: Record<string, unknown>; abiEncodedClearValues: Hex; decryptionProof: Hex; ms: number };

/** KMS public decryption of handles the contract made publicly decryptable, with the proof the contract checks. */
export async function publicDecrypt(sdk: ZamaSDK, handles: Hex[], tries = 40): Promise<PublicReveal> {
  const t0 = Date.now();
  const r = await withRetry("public decryption", () => sdk.decryption.decryptPublicValues(handles), tries);
  return { clearValues: r.clearValues, abiEncodedClearValues: r.abiEncodedClearValues, decryptionProof: r.decryptionProof, ms: Date.now() - t0 };
}

/** KMS user decryption with this SDK's own key (the ACL must grant it). */
export async function userDecrypt(sdk: ZamaSDK, handles: Hex[], contract: Address = CONTRACT): Promise<Map<Hex, number>> {
  const r = await withRetry("user decryption", () =>
    sdk.decryption.decryptValues(handles.map((h) => ({ encryptedValue: h, contractAddress: contract }))),
  );
  return new Map(handles.map((h) => [h, Number(r[h as keyof typeof r])]));
}

/** One user-decryption attempt with no retries: used to show that a hand is NOT readable by the relayer. */
export async function tryDecrypt(sdk: ZamaSDK, handle: Hex, contract: Address = CONTRACT): Promise<{ ok: true; value: number } | { ok: false; code: string; message: string }> {
  try {
    const r = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: contract }]);
    return { ok: true, value: Number(r[handle as keyof typeof r]) };
  } catch (e) {
    const err = e as Error & { code?: string };
    return { ok: false, code: err.code ?? err.name ?? "Error", message: err.message ?? String(e) };
  }
}

/** Encrypt several euint8 values in one input proof, bound to (MempireArena, user). `user` must be the address that sends the tx (v4: the seat itself). */
export async function encryptU8s(sdk: ZamaSDK, user: Address, values: number[]): Promise<{ handles: Hex[]; proof: Hex; ms: number }> {
  const t0 = Date.now();
  const r = await withRetry(
    "encryption",
    () => sdk.encrypt({ values: values.map((v) => ({ type: "euint8" as const, value: BigInt(v) })), contractAddress: CONTRACT, userAddress: user }),
    6,
  );
  return { handles: r.encryptedValues as Hex[], proof: r.inputProof as Hex, ms: Date.now() - t0 };
}
