import { config as loadEnv } from "dotenv";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Address, Hex } from "viem";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(here, "..", "..", "..");

// Keys live in gitignored .env files and are read by variable name only. Nothing here prints them.
loadEnv({ path: join(REPO_ROOT, "packages", "relay", ".env"), quiet: true });
loadEnv({ path: join(REPO_ROOT, "packages", "contracts", ".env"), quiet: true });
// Optional extra env file (e.g. a machine-wide API key file), named by MEMPIRE_EXTRA_ENV.
if (process.env.MEMPIRE_EXTRA_ENV) loadEnv({ path: process.env.MEMPIRE_EXTRA_ENV.replace(/^~(?=\/)/, homedir()), quiet: true });

export const RPC_URL = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const deployment = JSON.parse(
  readFileSync(join(REPO_ROOT, "packages", "contracts", "deployments", "sepolia.json"), "utf8"),
) as { MempireArena: Address; MempireGems?: Address; block: number };
export const CONTRACT: Address = (process.env.MEMPIRE_ADDRESS as Address | undefined) ?? deployment.MempireArena;
/** MempireGems (ERC-7984), v2. Undefined on a v1 deployment. */
export const GEMS: Address | undefined = (process.env.MEMPIRE_GEMS_ADDRESS as Address | undefined) ?? deployment.MempireGems;
export const DEPLOY_BLOCK = BigInt(deployment.block);
export const PORT = Number(process.env.MEMPIRE_RELAY_PORT ?? 8797);
export const STATE_DIR = process.env.MEMPIRE_STATE_DIR ?? join(REPO_ROOT, "packages", "relay", "state");
export const PROOF_DIR = process.env.MEMPIRE_PROOF_DIR ?? join(REPO_ROOT, "docs", "proof", "v5");
export const LLM_MODEL = process.env.MEMPIRE_LLM_MODEL ?? "claude-haiku-5-5";

export function requireKey(name: string): Hex {
  const v = process.env[name];
  if (!v) throw new Error(`Setup required: ${name} is missing. Run \`pnpm --filter @mempire/contracts keys\` to create packages/contracts/.env.`);
  return v as Hex;
}
