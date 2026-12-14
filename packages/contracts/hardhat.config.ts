import "@fhevm/hardhat-plugin";
import "@nomicfoundation/hardhat-chai-matchers";
import "@nomicfoundation/hardhat-ethers";
import "@typechain/hardhat";
import * as dotenv from "dotenv";
import type { HardhatUserConfig } from "hardhat/config";

dotenv.config();

// Keys are read by variable name only and never printed. See .env.example.
const deployerKey = process.env.MEMPIRE_RELAYER_KEY;
const sepoliaRpc = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";

const config: HardhatUserConfig = {
  defaultNetwork: "hardhat",
  solidity: {
    version: "0.8.27",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
      viaIR: true,
      metadata: { bytecodeHash: "none" },
    },
  },
  networks: {
    hardhat: { chainId: 31337, allowUnlimitedContractSize: false },
    sepolia: {
      url: sepoliaRpc,
      chainId: 11155111,
      accounts: deployerKey ? [deployerKey] : [],
    },
  },
  mocha: { timeout: 600_000 },
  typechain: { outDir: "types", target: "ethers-v6" },
};

export default config;
