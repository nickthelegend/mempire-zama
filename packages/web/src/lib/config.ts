export const RPC_URL = (import.meta.env.VITE_SEPOLIA_RPC_URL as string | undefined) ?? "https://ethereum-sepolia-rpc.publicnode.com";
export const API = (import.meta.env.VITE_API_URL as string | undefined) ?? "";
export const EXPLORER = "https://sepolia.etherscan.io";
export const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
export const addrUrl = (a: string) => `${EXPLORER}/address/${a}`;
export const short = (s: string, n = 4) => (s.length > 2 * n + 4 ? `${s.slice(0, n + 2)}…${s.slice(-n)}` : s);
