/**
 * Creates the keys Mempire needs in packages/contracts/.env (gitignored) if they are missing:
 * MEMPIRE_RELAYER_KEY deploys MempireArena and relays every signed move (players hold no ETH).
 * MEMPIRE_AI_KEY is the AI seat: it signs only its own deck and seals, and decrypts only its own hand.
 * MEMPIRE_E2E_KEY and MEMPIRE_E2E2_KEY are the scripted humans of the end-to-end Sepolia runs (they only sign).
 * MEMPIRE_COACH_KEY is the opt-in coach: it decrypts a seat's hand only after that seat signs a Coach consent.
 * Prints addresses only, never keys.
 *
 *   pnpm --filter @mempire/contracts keys
 */
import { Wallet } from "ethers";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

const envPath = join(__dirname, "..", ".env");
const names = ["MEMPIRE_RELAYER_KEY", "MEMPIRE_AI_KEY", "MEMPIRE_E2E_KEY", "MEMPIRE_E2E2_KEY", "MEMPIRE_COACH_KEY"];
let text = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
for (const name of names) {
  const line = text.split("\n").find((l) => l.startsWith(`${name}=`));
  let key = line?.slice(name.length + 1).trim();
  if (!key) {
    key = Wallet.createRandom().privateKey;
    text += (text.endsWith("\n") || text === "" ? "" : "\n") + `${name}=${key}\n`;
  }
  console.log(`${name.replace(/_KEY$/, "")}: ${new Wallet(key).address}`);
}
writeFileSync(envPath, text, { mode: 0o600 });
