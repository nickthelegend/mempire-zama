import type { ZamaSDK } from "@zama-fhe/sdk";
import { type Hex, type LocalAccount, createPublicClient, createWalletClient, http } from "viem";
import { sepolia } from "viem/chains";

import { RPC_URL } from "./config.ts";

export const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC_URL, { retryCount: 4 }) });

/** The Zama SDK (FHEVM on Sepolia), loaded on demand: it carries the KMS WASM, so the first use is slower. */
let sdkPromise: Promise<ZamaSDK> | null = null;
export function getSdk(account: LocalAccount): Promise<ZamaSDK> {
  sdkPromise ??= (async () => {
    const [{ ZamaSDK }, { web }, { createConfig }, { sepolia: sepoliaFhe }] = await Promise.all([
      import("@zama-fhe/sdk"),
      import("@zama-fhe/sdk/web"),
      import("@zama-fhe/sdk/viem"),
      import("@zama-fhe/sdk/chains"),
    ]);
    const chain = { ...sepoliaFhe, network: RPC_URL } as const;
    const walletClient = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });
    const config = createConfig({ chains: [chain], publicClient, walletClient, relayers: { [chain.id]: web() } } as Parameters<typeof createConfig>[0]);
    return new ZamaSDK(config);
  })();
  return sdkPromise;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One user-decryption request, no retries: exactly what the KMS answers (used for the "peek" test). */
export async function tryRead(account: LocalAccount, contract: Hex, handle: Hex) {
  const sdk = await getSdk(account);
  const t0 = performance.now();
  try {
    const r = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: contract }]);
    return { ok: true as const, value: Number(r[handle as keyof typeof r]), ms: Math.round(performance.now() - t0) };
  } catch (e) {
    const err = e as Error & { code?: string };
    return { ok: false as const, code: err?.code ?? err?.name ?? "Error", message: err?.message ?? String(e), ms: Math.round(performance.now() - t0) };
  }
}

/** User-decrypt your own hand (granted to your key at the deal), retrying the short post-transaction ACL window. */
export async function readMine(account: LocalAccount, contract: Hex, handles: Hex[]): Promise<{ values: number[]; ms: number }> {
  const sdk = await getSdk(account);
  const t0 = performance.now();
  let last: unknown;
  for (let i = 0; i < 8; i++) {
    try {
      const r = await sdk.decryption.decryptValues(handles.map((h) => ({ encryptedValue: h, contractAddress: contract })));
      return { values: handles.map((h) => Number(r[h as keyof typeof r])), ms: Math.round(performance.now() - t0) };
    } catch (e) {
      last = e;
      await sleep(2500 + i * 1500);
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/**
 * Encrypt bytes in the browser, bound to (MempireArena, YOUR address): FHE.fromExternal accepts the proof only in a
 * transaction you send yourself, so nobody can carry, replay or re-use your ciphertexts.
 */
export async function encryptU8s(account: LocalAccount, contract: Hex, values: number[]) {
  const sdk = await getSdk(account);
  const t0 = performance.now();
  const r = await sdk.encrypt({
    values: values.map((v) => ({ type: "euint8" as const, value: BigInt(v) })),
    contractAddress: contract,
    userAddress: account.address,
  });
  return { handles: r.encryptedValues as Hex[], proof: r.inputProof as Hex, ms: Math.round(performance.now() - t0) };
}
