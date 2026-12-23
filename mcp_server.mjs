#!/usr/bin/env node
// mcp_server.mjs
// Zero-dependency MCP server (stdio JSON-RPC 2.0) for Polymarket + Kalshi +
// Hyperliquid trading intelligence and unsigned builder-code order intents.

import readline from "node:readline";
import { pathToFileURL } from "node:url";
import {
  fetchPolymarketMarkets,
  fetchPolymarketBuilders,
  fetchKalshiMarkets,
  fetchHyperliquidMetaAndCtxs,
} from "./lib/clients.mjs";
import {
  findPolymarketComplementArb,
  matchCrossVenueSpreads,
  rankHyperliquidFunding,
} from "./lib/analytics.mjs";
import {
  buildHyperliquidOrderWithBuilder,
  buildPolymarketOrderWithBuilder,
  DEFAULT_HL_BUILDER,
} from "./lib/builder_orders.mjs";

export const SERVER_INFO = {
  name: "pred-perp-mcp",
  version: "0.1.0",
};

export const TOOLS = [
  {
    name: "polymarket_scan_markets",
    description:
      "Scan active Polymarket markets (read-only Gamma API) and flag complement arbitrage where YES + NO < 0.995. Returns normalized markets plus deterministic arb candidates.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 500, default: 30, description: "Max markets to fetch." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "kalshi_scan_markets",
    description:
      "Scan open Kalshi markets (read-only Trade API v2), normalized to dollar prices with volume and open interest.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 1000, default: 30, description: "Max markets to fetch." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "cross_venue_spread_radar",
    description:
      "Fetch Polymarket + Kalshi markets, deterministically match equivalent questions via token overlap, and rank candidate pairs by absolute YES-probability spread in bps.",
    inputSchema: {
      type: "object",
      properties: {
        polyLimit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
        kalshiLimit: { type: "integer", minimum: 1, maximum: 1000, default: 50 },
        minOverlap: { type: "number", minimum: 0, maximum: 1, default: 0.35 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "hyperliquid_market_snapshot",
    description:
      "Snapshot Hyperliquid perpetuals (read-only Info API): mark/oracle prices, hourly funding, annualized funding APR, and basis in bps, ranked positive/negative.",
    inputSchema: {
      type: "object",
      properties: {
        topN: { type: "integer", minimum: 1, maximum: 100, default: 10 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "builder_leaderboard_intel",
    description:
      "Fetch Polymarket builder-code leaderboard for a given time period (read-only Data API).",
    inputSchema: {
      type: "object",
      properties: {
        timePeriod: { type: "string", enum: ["day", "week", "month", "all"], default: "week" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "build_hyperliquid_order_with_builder",
    description:
      "Construct an UNSIGNED Hyperliquid order payload with builder fee (tenths of bps, clamped to protocol max 100 = 10 bps), a one-time approveBuilderFee action, and fee disclosure. Non-custodial: never signs or submits.",
    inputSchema: {
      type: "object",
      properties: {
        coin: { type: "string", description: "Perp coin symbol, e.g. BTC." },
        isBuy: { type: "boolean" },
        limitPx: { type: "number", exclusiveMinimum: 0 },
        sz: { type: "number", exclusiveMinimum: 0 },
        reduceOnly: { type: "boolean", default: false },
        builderAddress: { type: "string", default: DEFAULT_HL_BUILDER },
        feeTenthsBps: { type: "integer", minimum: 0, maximum: 100, default: 30 },
      },
      required: ["coin", "isBuy", "limitPx", "sz"],
      additionalProperties: false,
    },
  },
  {
    name: "build_polymarket_order_with_builder",
    description:
      "Construct an UNSIGNED Polymarket CLOB order payload with builder attribution metadata and fee disclosure (taker cap 100 bps, maker cap 50 bps). Non-custodial: never signs or submits.",
    inputSchema: {
      type: "object",
      properties: {
        tokenId: { type: "string" },
        side: { type: "string", enum: ["BUY", "SELL"] },
        price: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
        size: { type: "number", exclusiveMinimum: 0 },
        builderCode: { type: "string", default: "" },
        feeBps: { type: "number", minimum: 0, default: 25 },
        orderType: { type: "string", enum: ["taker", "maker"], default: "taker" },
      },
      required: ["tokenId", "side", "price", "size"],
      additionalProperties: false,
    },
  },
];

function ok(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function fail(message) {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message }) }],
    isError: true,
  };
}

/**
 * Create tool handlers with injectable fetch for tests.
 */
export function createHandlers({ fetchFn = globalThis.fetch } = {}) {
  return {
    async polymarket_scan_markets(args = {}) {
      const limit = args.limit ?? 30;
      const markets = await fetchPolymarketMarkets({ limit, fetchFn });
      const complementArb = findPolymarketComplementArb(markets);
      return {
        count: markets.length,
        complementArbCount: complementArb.length,
        complementArb,
        markets,
      };
    },
    async kalshi_scan_markets(args = {}) {
      const limit = args.limit ?? 30;
      const markets = await fetchKalshiMarkets({ limit, fetchFn });
      return { count: markets.length, markets };
    },
    async cross_venue_spread_radar(args = {}) {
      const polyLimit = args.polyLimit ?? 50;
      const kalshiLimit = args.kalshiLimit ?? 50;
      const minOverlap = args.minOverlap ?? 0.35;
      const [polyMarkets, kalshiMarkets] = await Promise.all([
        fetchPolymarketMarkets({ limit: polyLimit, fetchFn }),
        fetchKalshiMarkets({ limit: kalshiLimit, fetchFn }),
      ]);
      const matches = matchCrossVenueSpreads(polyMarkets, kalshiMarkets, { minOverlap });
      return {
        polyCount: polyMarkets.length,
        kalshiCount: kalshiMarkets.length,
        matchCount: matches.length,
        matches: matches.slice(0, 50),
      };
    },
    async hyperliquid_market_snapshot(args = {}) {
      const topN = args.topN ?? 10;
      const assets = await fetchHyperliquidMetaAndCtxs({ fetchFn });
      const ranked = rankHyperliquidFunding(assets, { topN });
      return {
        assetCount: ranked.assetCount,
        topPositive: ranked.topPositive,
        topNegative: ranked.topNegative,
      };
    },
    async builder_leaderboard_intel(args = {}) {
      const timePeriod = args.timePeriod ?? "week";
      const limit = args.limit ?? 20;
      const builders = await fetchPolymarketBuilders({ timePeriod, limit, fetchFn });
      return { timePeriod, limit, count: builders.length, builders };
    },
    async build_hyperliquid_order_with_builder(args = {}) {
      return buildHyperliquidOrderWithBuilder(args);
    },
    async build_polymarket_order_with_builder(args = {}) {
      return buildPolymarketOrderWithBuilder(args);
    },
  };
}

export function createRpcHandler({ fetchFn = globalThis.fetch } = {}) {
  const handlers = createHandlers({ fetchFn });

  return async function handleMessage(msg) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: msg && msg.id !== undefined ? msg.id : null,
        error: { code: -32600, message: "Invalid Request" },
      };
    }
    const { id, method, params } = msg;
    // Notifications have no id and must not receive a response.
    const isNotification = id === undefined;

    try {
      switch (method) {
        case "initialize":
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: params?.protocolVersion || "2024-11-05",
              capabilities: { tools: { listChanged: false } },
              serverInfo: SERVER_INFO,
              instructions:
                "Read-only market intelligence for Polymarket, Kalshi, and Hyperliquid. Order tools return UNSIGNED payloads only; the user signs client-side. Builder fees are transparently disclosed.",
            },
          };
        case "notifications/initialized":
          return null;
        case "ping":
          return { jsonrpc: "2.0", id, result: {} };
        case "tools/list":
          return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
        case "tools/call": {
          const name = params?.name;
          const args = params?.arguments ?? {};
          if (!name || typeof handlers[name] !== "function") {
            return {
              jsonrpc: "2.0",
              id,
              result: fail(`Unknown tool: ${String(name)}`),
            };
          }
          try {
            const payload = await handlers[name](args);
            return { jsonrpc: "2.0", id, result: ok(payload) };
          } catch (err) {
            return {
              jsonrpc: "2.0",
              id,
              result: fail(err instanceof Error ? err.message : String(err)),
            };
          }
        }
        default:
          if (isNotification) return null;
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          };
      }
    } catch (err) {
      if (isNotification) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

export function startStdioServer({ fetchFn = globalThis.fetch } = {}) {
  const handleMessage = createRpcHandler({ fetchFn });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  const write = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }
      // Handle JSON-RPC batches defensively.
      if (Array.isArray(msg)) {
        const out = [];
        for (const m of msg) {
          const r = await handleMessage(m);
          if (r) out.push(r);
        }
        if (out.length) write(out);
        return;
      }
      const response = await handleMessage(msg);
      if (response) write(response);
    });
  });

  rl.on("close", () => {
    chain.finally(() => process.exit(0));
  });
}

export async function runSmoke({ fetchFn = globalThis.fetch } = {}) {
  const results = {};
  const run = async (name, fn) => {
    try {
      results[name] = { ok: true, data: await fn() };
    } catch (err) {
      results[name] = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };
  const handlers = createHandlers({ fetchFn });

  await run("polymarket", async () => {
    const r = await handlers.polymarket_scan_markets({ limit: 5 });
    return {
      count: r.count,
      complementArbCount: r.complementArbCount,
      sample: r.markets.slice(0, 2).map((m) => ({ question: m.question, yesPrice: m.yesPrice, noPrice: m.noPrice })),
    };
  });
  await run("kalshi", async () => {
    const r = await handlers.kalshi_scan_markets({ limit: 5 });
    return {
      count: r.count,
      sample: r.markets.slice(0, 2).map((m) => ({ ticker: m.ticker, title: m.title, yesAsk: m.yesAsk })),
    };
  });
  await run("hyperliquid", async () => {
    const r = await handlers.hyperliquid_market_snapshot({ topN: 3 });
    return { assetCount: r.assetCount, topPositive: r.topPositive, topNegative: r.topNegative };
  });
  await run("builders", async () => {
    const r = await handlers.builder_leaderboard_intel({ timePeriod: "week", limit: 3 });
    return { count: r.count, sample: r.builders.slice(0, 2).map((b) => ({ builder: b.builder, volumeUsd: b.volumeUsd })) };
  });
  await run("unsigned_order_demo", async () => {
    const hl = await handlers.build_hyperliquid_order_with_builder({
      coin: "BTC", isBuy: true, limitPx: 50000, sz: 0.001, feeTenthsBps: 30,
    });
    const pm = await handlers.build_polymarket_order_with_builder({
      tokenId: "1234567890", side: "BUY", price: 0.55, size: 10, builderCode: "demo", feeBps: 25,
    });
    return {
      hyperliquid: { signed: hl.signed, fee: hl.feeDisclosure.feeBps, builder: hl.feeDisclosure.builderAddress },
      polymarket: { signed: pm.signed, fee: pm.feeDisclosure.feeBps, orderType: pm.builderAttribution.orderType },
    };
  });

  return results;
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  if (process.argv.includes("--smoke")) {
    runSmoke()
      .then((results) => {
        process.stdout.write(`${JSON.stringify({ smoke: true, results })}\n`);
        const allFailed = Object.values(results).every((r) => !r.ok);
        process.exit(allFailed ? 1 : 0);
      })
      .catch((err) => {
        process.stderr.write(`smoke failed: ${err?.message || err}\n`);
        process.exit(1);
      });
  } else {
    startStdioServer();
  }
}
