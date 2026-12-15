/**
 * Deploys MempireArena (the deployer is the relayer) and MempireGems (ERC-7984, minted only by the arena), links
 * them, and records both in deployments/<network>.json (the previous deployment moves to <network>-history.json).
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
  const arena = await z.getAddress();
  console.log(`MempireArena ${arena} (${z.deploymentTransaction()!.hash})`);
  // MempireGems (ERC-7984) names the arena as its only minter; the arena links it once.
  const g = await (await ethers.getContractFactory("MempireGems")).deploy(arena);
  await g.deploymentTransaction()!.wait();
  const gems = await g.getAddress();
  console.log(`MempireGems ${gems} (${g.deploymentTransaction()!.hash})`);
  const link = await (await z.setGems(gems)).wait();
  const out = {
    network: network.name,
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    version: 5,
    MempireArena: arena,
    MempireGems: gems,
    relayer: deployer.address,
    deployTx: z.deploymentTransaction()!.hash,
    gemsDeployTx: g.deploymentTransaction()!.hash,
    setGemsTx: link!.hash,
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
