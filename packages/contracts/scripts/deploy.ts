/**
 * Deploys MempireArena (the deployer is the relayer) and records it in deployments/<network>.json.
 *   pnpm deploy:sepolia   (needs MEMPIRE_RELAYER_KEY in packages/contracts/.env, funded with Sepolia ETH)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { ethers, network } from "hardhat";
import { join } from "path";

async function main() {
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("Setup required: MEMPIRE_RELAYER_KEY is missing in packages/contracts/.env (run pnpm keys)");
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`network ${network.name}, deployer ${deployer.address}, balance ${ethers.formatEther(balance)} ETH`);
  if (balance === 0n) throw new Error(`Setup required: fund ${deployer.address} with Sepolia ETH`);

  const z = await (await ethers.getContractFactory("MempireArena")).deploy(deployer.address);
  const rc = await z.deploymentTransaction()!.wait();
  const out = {
    network: network.name,
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    MempireArena: await z.getAddress(),
    relayer: deployer.address,
    deployTx: z.deploymentTransaction()!.hash,
    block: rc!.blockNumber,
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
  };
  const dir = join(__dirname, "..", "deployments");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${network.name}.json`);
  if (existsSync(file)) {
    const histFile = join(dir, `${network.name}-history.json`);
    const hist = existsSync(histFile) ? JSON.parse(readFileSync(histFile, "utf8")) : [];
    hist.push(JSON.parse(readFileSync(file, "utf8")));
    writeFileSync(histFile, JSON.stringify(hist, null, 2) + "\n");
  }
  writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
