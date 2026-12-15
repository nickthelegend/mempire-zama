/**
 * Mempire relay: runs the AI seat, reveals each wave with the KMS proof, proposes results and opens chests. Players send
 * their own encrypted decks and seals (and sign results off) from their own keys; the relay tops their gas up. See API.md.
 *
 *   pnpm --filter @mempire/relay start      -> http://localhost:8797/api/info
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type Address, type Hex, formatEther, isAddress } from "viem";

import { DOMAIN, contract } from "./chain.ts";
import { CONTRACT, GEMS, LLM_MODEL, PORT } from "./config.ts";
import { createMatches } from "./matches.ts";
import { createPlayers } from "./players.ts";

const matches = createMatches();
const players = createPlayers(matches.names);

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

/** New matches top up a fresh player key with Sepolia gas, so they are rate limited per client: a script can't drain
 *  the relayer. 8 new matches (or joins) per 10 minutes per IP. */
const recent = new Map<string, number[]>();
function limit(req: IncomingMessage) {
  const ip = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "?").split(",")[0].trim();
  const now = Date.now();
  const hits = (recent.get(ip) ?? []).filter((t) => now - t < 600_000);
  if (hits.length >= 8) throw new Error("Too many new battles from here: try again in a few minutes");
  hits.push(now);
  recent.set(ip, hits);
  if (recent.size > 5000) for (const [k, v] of recent) if (now - v[v.length - 1] > 600_000) recent.delete(k);
}

createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204, {});
  const url = new URL(req.url ?? "/", "http://x");
  const parts = url.pathname.split("/").filter(Boolean); // api, matches, ID, action
  try {
    if (req.method === "GET" && url.pathname === "/api/info") {
      const bal = await players.relayerBalance(matches.relayer);
      return send(res, 200, {
        contract: CONTRACT,
        gems: GEMS ?? null,
        relayer: matches.relayer,
        relayerEth: formatEther(bal),
        ai: matches.ai,
        coach: matches.coach ?? "Setup required: MEMPIRE_COACH_KEY",
        llm: process.env.ANTHROPIC_API_KEY ? LLM_MODEL : "Setup required: ANTHROPIC_API_KEY",
        signDomain: { name: DOMAIN.name, version: DOMAIN.version, chainId: DOMAIN.chainId, verifyingContract: contract.address },
        ...matches.stats(),
      });
    }
    if (req.method === "GET" && url.pathname === "/api/leaderboard") return send(res, 200, await players.leaderboard());
    if (req.method === "GET" && parts[0] === "api" && parts[1] === "stats" && parts[2]) return send(res, 200, await players.stats(addr(parts[2])));
    if (req.method === "POST" && url.pathname === "/api/daily") {
      const b = await body(req);
      return send(res, 200, await players.daily(addr(b.address), Number(b.day), big(b.deadline, "deadline"), sig(b.sig)));
    }
    if (req.method === "POST" && url.pathname === "/api/shop/buy") {
      const b = await body(req);
      return send(res, 200, await players.buy(addr(b.address), Number(b.skin), big(b.deadline, "deadline"), sig(b.sig)));
    }
    if (parts[0] !== "api" || parts[1] !== "matches") return send(res, 404, { error: "not found" });
    const requester = url.searchParams.get("address") ?? undefined;
    if (req.method === "GET" && !parts[2]) return send(res, 200, matches.list(addr(requester)));
    if (req.method === "GET" && parts[2] && !parts[3]) return send(res, 200, await matches.get(parts[2], requester, url.searchParams.get("sig") ?? undefined));
    if (req.method !== "POST") return send(res, 404, { error: "not found" });
    const b = await body(req);
    if (!parts[2]) {
      limit(req);
      const mode = b.mode === "friend" ? "friend" : "ai";
      return send(res, 200, await matches.create(addr(b.address), String(b.name ?? ""), mode));
    }
    const id = parts[2];
    switch (parts[3]) {
      case "join":
        limit(req);
        return send(res, 200, await matches.join(id, addr(b.address), String(b.name ?? "")));
      case "coach":
        if (typeof b.on !== "boolean") throw new Error("on must be true or false");
        return send(res, 200, await matches.setCoach(id, addr(b.address), b.on, big(b.deadline, "deadline"), sig(b.sig)));
      case "emote":
        return send(res, 200, matches.emote(id, addr(b.address), String(b.emote ?? "")));
      case "deck":
        return send(res, 200, await matches.deck(id, addr(b.address), handle(b.hash, "hash")));
      case "seal":
        return send(res, 200, await matches.seal(id, addr(b.address), handle(b.hash, "hash")));
      case "review":
        return send(res, 200, await matches.review(id, addr(b.address), handle(b.hash, "hash")));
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
