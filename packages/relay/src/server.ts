/**
 * Mempire relay: runs the AI seat and submits every signed move to Sepolia. Players hold no ETH. See API.md.
 *
 *   pnpm --filter @mempire/relay start      -> http://localhost:8797/api/info
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type Address, type Hex, formatEther, isAddress } from "viem";

import { contract, publicClient } from "./chain.ts";
import { CONTRACT, LLM_MODEL, PORT } from "./config.ts";
import { createMatches } from "./matches.ts";

const matches = createMatches();

function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (c) => {
      s += c;
      if (s.length > 400_000) reject(new Error("body too large"));
    });
    req.on("end", () => {
      try {
        resolve(s ? JSON.parse(s) : {});
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
  });
}

function send(res: ServerResponse, code: number, data: unknown) {
  res.writeHead(code, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "cache-control": "no-store",
  });
  res.end(code === 204 ? undefined : JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

const addr = (v: unknown): Address => {
  if (typeof v !== "string" || !isAddress(v)) throw new Error("address is required");
  return v;
};
const hex = (v: unknown, name: string): Hex => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]*$/.test(v)) throw new Error(`${name} must be hex`);
  return v as Hex;
};
const handle = (v: unknown, name: string): Hex => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${name} must be a 32-byte handle`);
  return v as Hex;
};
const sig = (v: unknown) => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(v)) throw new Error("sig must be a 65-byte hex signature");
  return v as Hex;
};
const big = (v: unknown, name: string) => {
  if ((typeof v !== "string" && typeof v !== "number") || !/^\d+$/.test(String(v))) throw new Error(`${name} is required`);
  return BigInt(v);
};

createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204, {});
  const url = new URL(req.url ?? "/", "http://x");
  const parts = url.pathname.split("/").filter(Boolean); // api, matches, ID, action
  try {
    if (req.method === "GET" && url.pathname === "/api/info") {
      const bal = await publicClient.getBalance({ address: matches.relayer });
      return send(res, 200, {
        contract: CONTRACT,
        relayer: matches.relayer,
        relayerEth: formatEther(bal),
        ai: matches.ai,
        llm: process.env.ANTHROPIC_API_KEY ? LLM_MODEL : "Setup required: ANTHROPIC_API_KEY",
        ...matches.stats(),
      });
    }
    if (req.method === "GET" && parts[0] === "api" && parts[1] === "stats" && parts[2]) {
      const a = addr(parts[2]);
      const [[games, wins], owned] = await Promise.all([
        publicClient.readContract({ ...contract, functionName: "statsOf", args: [a] }),
        publicClient.readContract({ ...contract, functionName: "ownedOf", args: [a] }),
      ]);
      return send(res, 200, { games: Number(games), wins: Number(wins), owned: owned.map(Number) });
    }
    if (parts[0] !== "api" || parts[1] !== "matches") return send(res, 404, { error: "not found" });
    if (req.method === "GET" && parts[2] && !parts[3]) return send(res, 200, matches.get(parts[2]));
    if (req.method !== "POST") return send(res, 404, { error: "not found" });
    const b = await body(req);
    if (!parts[2]) return send(res, 200, await matches.create(addr(b.address), String(b.name ?? "")));
    const id = parts[2];
    switch (parts[3]) {
      case "deck": {
        if (!Array.isArray(b.handles) || b.handles.length !== 8) throw new Error("handles must be 8 encrypted cards");
        const handles = b.handles.map((h, i) => handle(h, `handles[${i}]`));
        return send(res, 200, await matches.deck(id, addr(b.address), handles, hex(b.proof, "proof"), big(b.deadline, "deadline"), sig(b.sig)));
      }
      case "seal":
        return send(
          res,
          200,
          await matches.seal(id, addr(b.address), Number(b.wave), handle(b.playA, "playA"), handle(b.playB, "playB"), hex(b.proof, "proof"), big(b.deadline, "deadline"), sig(b.sig)),
        );
      default:
        return send(res, 404, { error: "not found" });
    }
  } catch (e) {
    const err = e as Error & { shortMessage?: string };
    const msg = err.shortMessage ?? err.message ?? String(e);
    console.error(`[relay] ${url.pathname}: ${msg.slice(0, 300)}`);
    return send(res, msg === "Match not found" ? 404 : 400, { error: msg.slice(0, 400) });
  }
}).listen(PORT, () => console.log(`[relay] MempireArena ${CONTRACT}, relayer ${matches.relayer}, AI ${matches.ai}, http://localhost:${PORT}`));
