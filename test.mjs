import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  fetchKalshiMarkets,
  fetchHyperliquidMetaAndCtxs,
  fetchHyperliquidL2Book,
} from "./lib/clients.mjs";
import {
  analyzeHyperliquidBook,
  rankHyperliquidFunding,
} from "./lib/analytics.mjs";
import {
  buildHyperliquidOrderWithBuilder,
  DEFAULT_HL_BUILDER,
  HL_MAX_FEE_TENTHS_BPS,
} from "./lib/builder_orders.mjs";
import { createHandlers, createRpcHandler, TOOLS } from "./mcp_server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    async json() {
      return body;
    },
  };
}

function assertClose(actual, expected, eps = 1e-9) {
  assert.ok(
    typeof actual === "number" && Math.abs(actual - expected) <= eps,
    `expected ${actual} ≈ ${expected}`,
  );
}

const BTC_BOOK = {
  coin: "BTC",
  time: 1700000000000,
  levels: [
    [
      { px: "99.5", sz: "2", n: 3 },
      { px: "99", sz: "1", n: 2 },
      { px: "98.5", sz: "4", n: 1 },
    ],
    [
      { px: "100.5", sz: "3", n: 2 },
      { px: "101", sz: "1", n: 1 },
      { px: "101.5", sz: "2", n: 5 },
    ],
  ],
};

function makeMockFetch() {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.startsWith("https://api.elections.kalshi.com/trade-api/v2/markets")) {
      return jsonResponse({
        markets: [
          {
            ticker: "KXBTC-100K",
            title: "Will Bitcoin reach $100k by end of 2026?",
            event_ticker: "KXBTC",
            yes_ask: 52,
            yes_bid: 50,
            no_ask: 48,
            no_bid: 46,
            volume: 10000,
            open_interest: 5000,
            close_time: "2026-12-31T00:00:00Z",
          },
          {
            ticker: "KXFED-MAR",
            title: "Will the Federal Reserve cut rates in March?",
            event_ticker: "KXFED",
            yes_ask_dollars: "0.60",
            yes_bid_dollars: "0.58",
            no_ask_dollars: "0.40",
            no_bid_dollars: "0.38",
            volume: 4000,
            open_interest: 2000,
            close_time: "2026-03-20T00:00:00Z",
          },
        ],
      });
    }
    if (u === "https://api.hyperliquid.xyz/info") {
      const body = JSON.parse(init.body || "{}");
      if (body.type === "metaAndAssetCtxs") {
        return jsonResponse([
          {
            universe: [
              { name: "BTC", maxLeverage: 40, isDelisted: false },
              { name: "ETH", maxLeverage: 25, isDelisted: false },
              { name: "OLD", maxLeverage: 5, isDelisted: true },
              { name: "SOL", maxLeverage: 20, isDelisted: false },
            ],
          },
          [
            { markPx: "100100", oraclePx: "100000", funding: "0.0001", openInterest: "1234.5", dayNtlVlm: "9000000" },
            { markPx: "1990", oraclePx: "2000", funding: "-0.00005", openInterest: "5000", dayNtlVlm: "4000000" },
            { markPx: "1", oraclePx: "1", funding: "0.01", openInterest: "1", dayNtlVlm: "1" },
            { markPx: "150", oraclePx: "150.5", funding: "0.00002", openInterest: "300000", dayNtlVlm: "1000000" },
          ],
        ]);
      }
      if (body.type === "l2Book") {
        if (body.coin === "BTC") return jsonResponse(BTC_BOOK);
        return jsonResponse({ coin: body.coin, time: 1700000000001, levels: [[], []] });
      }
      throw new Error(`Unexpected Hyperliquid body: ${init.body}`);
    }
    throw new Error(`Unexpected URL in mock: ${url}`);
  };
  return { fetchFn, calls };
}

test("fetchKalshiMarkets normalizes cents and dollar fields", async () => {
  const { fetchFn } = makeMockFetch();
  const markets = await fetchKalshiMarkets({ limit: 2, fetchFn });
  assert.equal(markets.length, 2);
  assert.equal(markets[0].yesAsk, 0.52);
  assert.equal(markets[0].yesBid, 0.5);
  assert.equal(markets[1].yesAsk, 0.6);
  assert.equal(markets[1].noBid, 0.38);
  assert.equal(markets[0].eventTicker, "KXBTC");
});

test("fetchHyperliquidMetaAndCtxs filters delisted assets and parses numbers", async () => {
  const { fetchFn } = makeMockFetch();
  const assets = await fetchHyperliquidMetaAndCtxs({ fetchFn });
  assert.equal(assets.length, 3);
  assert.deepEqual(assets.map((a) => a.coin), ["BTC", "ETH", "SOL"]);
  assert.equal(assets[0].markPx, 100100);
  assert.equal(assets[0].oraclePx, 100000);
  assert.equal(assets[0].fundingHourly, 0.0001);
  assert.equal(assets[0].maxLeverage, 40);
});

test("fetchHyperliquidL2Book posts l2Book and normalizes levels to numbers", async () => {
  const { fetchFn, calls } = makeMockFetch();
  const book = await fetchHyperliquidL2Book({ coin: " BTC ", fetchFn });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.hyperliquid.xyz/info");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { type: "l2Book", coin: "BTC" });
  assert.match(calls[0].init.headers["content-type"], /application\/json/);
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  assert.equal(book.coin, "BTC");
  assert.equal(book.time, 1700000000000);
  assert.deepEqual(book.bids[0], { px: 99.5, sz: 2, n: 3 });
  assert.deepEqual(book.asks[2], { px: 101.5, sz: 2, n: 5 });
  assert.equal(book.bids.length, 3);
  assert.equal(book.asks.length, 3);
});

test("fetchHyperliquidL2Book rejects invalid coin and handles empty levels", async () => {
  const { fetchFn, calls } = makeMockFetch();
  await assert.rejects(() => fetchHyperliquidL2Book({ coin: "   ", fetchFn }), TypeError);
  await assert.rejects(() => fetchHyperliquidL2Book({ coin: 123, fetchFn }), TypeError);
  await assert.rejects(() => fetchHyperliquidL2Book({ fetchFn }), TypeError);
  assert.equal(calls.length, 0);

  const empty = await fetchHyperliquidL2Book({ coin: "ETH", fetchFn });
  assert.equal(empty.coin, "ETH");
  assert.deepEqual(empty.bids, []);
  assert.deepEqual(empty.asks, []);
});

test("analyzeHyperliquidBook computes spread, depth, and imbalance with depth slicing", () => {
  const book = {
    coin: "BTC",
    time: 1700000000000,
    bids: [
      { px: 99.5, sz: 2, n: 3 },
      { px: 99, sz: 1, n: 2 },
      { px: 98.5, sz: 4, n: 1 },
    ],
    asks: [
      { px: 100.5, sz: 3, n: 2 },
      { px: 101, sz: 1, n: 1 },
      { px: 101.5, sz: 2, n: 5 },
    ],
  };

  const top = analyzeHyperliquidBook(book, { depth: 2 });
  assert.equal(top.coin, "BTC");
  assert.equal(top.time, 1700000000000);
  assert.equal(top.depth, 2);
  assert.equal(top.bestBid, 99.5);
  assert.equal(top.bestAsk, 100.5);
  assert.equal(top.midPrice, 100);
  assertClose(top.spreadBps, 100);
  assert.equal(top.topBidDepthUsd, 298);
  assert.equal(top.topAskDepthUsd, 402.5);
  assertClose(top.imbalance, (298 - 402.5) / (298 + 402.5));
  assert.equal(top.bids.length, 2);
  assert.equal(top.asks.length, 2);
  assert.deepEqual(top.bids[1], { px: 99, sz: 1, n: 2 });

  const clampedLow = analyzeHyperliquidBook(book, { depth: 0 });
  assert.equal(clampedLow.depth, 1);
  assert.equal(clampedLow.bids.length, 1);
  assert.equal(clampedLow.asks.length, 1);
  assert.equal(clampedLow.topBidDepthUsd, 199);
  assert.equal(clampedLow.topAskDepthUsd, 301.5);
  assertClose(clampedLow.imbalance, (199 - 301.5) / (199 + 301.5));

  const defaulted = analyzeHyperliquidBook(book);
  assert.equal(defaulted.depth, 5);
  assert.equal(defaulted.bids.length, 3);
  assert.equal(defaulted.asks.length, 3);
  assert.equal(defaulted.topBidDepthUsd, 692);
  assert.equal(defaulted.topAskDepthUsd, 605.5);
  assertClose(defaulted.imbalance, (692 - 605.5) / (692 + 605.5));
});

test("analyzeHyperliquidBook handles empty, one-sided, and zero-mid books", () => {
  const empty = analyzeHyperliquidBook({ coin: "ETH", time: null, bids: [], asks: [] });
  assert.equal(empty.bestBid, null);
  assert.equal(empty.bestAsk, null);
  assert.equal(empty.midPrice, null);
  assert.equal(empty.spreadBps, null);
  assert.equal(empty.topBidDepthUsd, 0);
  assert.equal(empty.topAskDepthUsd, 0);
  assert.equal(empty.imbalance, 0);

  const oneSided = analyzeHyperliquidBook({
    coin: "ETH",
    time: 1,
    bids: [{ px: 10, sz: 2, n: 1 }],
    asks: [],
  });
  assert.equal(oneSided.bestBid, 10);
  assert.equal(oneSided.bestAsk, null);
  assert.equal(oneSided.midPrice, null);
  assert.equal(oneSided.spreadBps, null);
  assert.equal(oneSided.imbalance, 1);

  const zeroMid = analyzeHyperliquidBook({
    coin: "ZERO",
    time: 2,
    bids: [{ px: 0, sz: 1, n: 1 }],
    asks: [{ px: 0, sz: 1, n: 1 }],
  });
  assert.equal(zeroMid.midPrice, 0);
  assert.equal(zeroMid.spreadBps, null);
  assert.equal(zeroMid.imbalance, 0);
});

test("rankHyperliquidFunding computes APR and basis and splits positive/negative", async () => {
  const { fetchFn } = makeMockFetch();
  const assets = await fetchHyperliquidMetaAndCtxs({ fetchFn });
  const ranked = rankHyperliquidFunding(assets, { topN: 2 });
  assert.equal(ranked.assetCount, 3);
  assert.equal(ranked.topPositive[0].coin, "BTC");
  assert.equal(ranked.topPositive[0].fundingAprPct, 87.6);
  assert.equal(ranked.topPositive[0].basisBps, 10);
  assert.equal(ranked.topNegative[0].coin, "ETH");
  assert.equal(ranked.topNegative[0].fundingAprPct, -43.8);
  assert.equal(ranked.topNegative[0].basisBps, -50);
  assert.equal(ranked.topPositive.length, 2);
});

test("buildHyperliquidOrderWithBuilder clamps fee to protocol max 100 tenths-bps", () => {
  assert.equal(HL_MAX_FEE_TENTHS_BPS, 100);
  const normal = buildHyperliquidOrderWithBuilder({
    coin: "BTC", isBuy: true, limitPx: 50000, sz: 0.1, feeTenthsBps: 30,
  });
  assert.equal(normal.signed, false);
  assert.equal(normal.action.type, "order");
  assert.deepEqual(normal.action.builder, { b: DEFAULT_HL_BUILDER, f: 30 });
  assert.equal(normal.approveBuilderFeeAction.type, "approveBuilderFee");
  assert.equal(normal.approveBuilderFeeAction.maxFeeRate, "0.03%");
  assert.equal(normal.feeDisclosure.feeBps, 3);
  assert.equal(normal.feeDisclosure.wasClamped, false);

  const clamped = buildHyperliquidOrderWithBuilder({
    coin: "BTC", isBuy: false, limitPx: 50000, sz: 0.1, feeTenthsBps: 100,
  });
  assert.equal(clamped.action.builder.f, 100);
  assert.equal(clamped.feeDisclosure.feeBps, 10);
  assert.equal(clamped.feeDisclosure.wasClamped, false);

  const over = buildHyperliquidOrderWithBuilder({
    coin: "BTC", isBuy: true, limitPx: 50000, sz: 0.1, feeTenthsBps: 999,
  });
  assert.equal(over.action.builder.f, 100);
  assert.equal(over.feeDisclosure.feeBps, 10);
  assert.equal(over.feeDisclosure.wasClamped, true);

  const neg = buildHyperliquidOrderWithBuilder({
    coin: "BTC", isBuy: true, limitPx: 50000, sz: 0.1, feeTenthsBps: -5,
  });
  assert.equal(neg.action.builder.f, 0);
  assert.equal(neg.feeDisclosure.wasClamped, true);

  assert.throws(() => buildHyperliquidOrderWithBuilder({ coin: "BTC", isBuy: "yes", limitPx: 1, sz: 1 }), TypeError);
  assert.throws(() => buildHyperliquidOrderWithBuilder({ coin: "BTC", isBuy: true, limitPx: 0, sz: 1 }), RangeError);
  assert.throws(() => buildHyperliquidOrderWithBuilder({ coin: "BTC", isBuy: true, limitPx: 1, sz: -1 }), RangeError);
  assert.throws(() => buildHyperliquidOrderWithBuilder({ coin: "BTC", isBuy: true, limitPx: 1, sz: 1, builderAddress: "bad addr!" }), RangeError);
});

test("all 4 MCP tools are registered and callable with mock fetch", async () => {
  assert.deepEqual(TOOLS.map((t) => t.name), [
    "kalshi_scan_markets",
    "hyperliquid_market_snapshot",
    "hyperliquid_l2_book",
    "build_hyperliquid_order_with_builder",
  ]);
  const l2Schema = TOOLS.find((t) => t.name === "hyperliquid_l2_book").inputSchema;
  assert.deepEqual(l2Schema.required, ["coin"]);
  assert.equal(l2Schema.properties.depth.minimum, 1);
  assert.equal(l2Schema.properties.depth.maximum, 20);
  assert.equal(l2Schema.properties.depth.default, 5);

  const { fetchFn } = makeMockFetch();
  const handlers = createHandlers({ fetchFn });

  const k = await handlers.kalshi_scan_markets({ limit: 2 });
  assert.equal(k.count, 2);

  const hl = await handlers.hyperliquid_market_snapshot({ topN: 2 });
  assert.equal(hl.assetCount, 3);

  const l2 = await handlers.hyperliquid_l2_book({ coin: "BTC", depth: 2 });
  assert.equal(l2.coin, "BTC");
  assert.equal(l2.depth, 2);
  assert.equal(l2.bestBid, 99.5);
  assert.equal(l2.bestAsk, 100.5);
  assert.equal(l2.midPrice, 100);
  assertClose(l2.spreadBps, 100);
  assert.equal(l2.bids.length, 2);
  assert.equal(l2.topBidDepthUsd, 298);

  const hlOrder = await handlers.build_hyperliquid_order_with_builder({
    coin: "ETH", isBuy: true, limitPx: 2000, sz: 0.5,
  });
  assert.equal(hlOrder.signed, false);
  assert.equal(hlOrder.action.builder.f, 30);

  await assert.rejects(() => handlers.hyperliquid_l2_book({}), TypeError);
});

test("RPC handler supports initialize, notifications/initialized, ping, tools/list, tools/call", async () => {
  const { fetchFn } = makeMockFetch();
  const handle = createRpcHandler({ fetchFn });

  const init = await handle({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  assert.equal(init.jsonrpc, "2.0");
  assert.equal(init.id, 1);
  assert.equal(init.result.protocolVersion, "2024-11-05");
  assert.equal(init.result.serverInfo.name, "pred-perp-mcp");
  assert.ok(init.result.capabilities.tools);
  assert.match(init.result.instructions, /Hyperliquid/);

  const notif = await handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notif, null);

  const ping = await handle({ jsonrpc: "2.0", id: 2, method: "ping" });
  assert.deepEqual(ping.result, {});

  const list = await handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
  assert.equal(list.result.tools.length, 4);

  const call = await handle({
    jsonrpc: "2.0", id: 4, method: "tools/call",
    params: { name: "hyperliquid_l2_book", arguments: { coin: "BTC" } },
  });
  assert.equal(call.result.isError, undefined);
  const payload = JSON.parse(call.result.content[0].text);
  assert.equal(payload.coin, "BTC");
  assert.equal(payload.depth, 5);
  assert.equal(payload.bestBid, 99.5);
  assert.equal(payload.bestAsk, 100.5);
  assert.equal(payload.bids.length, 3);

  const order = await handle({
    jsonrpc: "2.0", id: 5, method: "tools/call",
    params: {
      name: "build_hyperliquid_order_with_builder",
      arguments: { coin: "BTC", isBuy: true, limitPx: 50000, sz: 0.01, feeTenthsBps: 500 },
    },
  });
  assert.equal(order.result.isError, undefined);
  const orderPayload = JSON.parse(order.result.content[0].text);
  assert.equal(orderPayload.signed, false);
  assert.equal(orderPayload.action.builder.f, 100);
  assert.equal(orderPayload.feeDisclosure.wasClamped, true);

  const bad = await handle({
    jsonrpc: "2.0", id: 6, method: "tools/call",
    params: { name: "does_not_exist", arguments: {} },
  });
  assert.equal(bad.result.isError, true);

  const badBook = await handle({
    jsonrpc: "2.0", id: 7, method: "tools/call",
    params: { name: "hyperliquid_l2_book", arguments: {} },
  });
  assert.equal(badBook.result.isError, true);

  const unknown = await handle({ jsonrpc: "2.0", id: 8, method: "foo/bar" });
  assert.equal(unknown.error.code, -32601);
});

test("stdio server speaks JSON-RPC 2.0 over line-delimited stdio", async () => {
  const child = spawn(process.execPath, [path.join(__dirname, "mcp_server.mjs")], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const responses = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });

  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  send({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "stdio-test", version: "1" } },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "ping" });
  send({ jsonrpc: "2.0", id: 3, method: "tools/list" });
  send({
    jsonrpc: "2.0", id: 4, method: "tools/call",
    params: {
      name: "build_hyperliquid_order_with_builder",
      arguments: { coin: "BTC", isBuy: true, limitPx: 50000, sz: 0.01, feeTenthsBps: 500 },
    },
  });

  const waitFor = async (count, timeoutMs = 5000) => {
    const start = Date.now();
    while (responses.length < count) {
      if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${count} responses`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  await waitFor(4);
  child.stdin.end();
  const exitCode = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(exitCode, 0);

  assert.equal(responses.length, 4);
  assert.equal(responses[0].id, 1);
  assert.equal(responses[0].result.serverInfo.name, "pred-perp-mcp");
  assert.equal(responses[1].id, 2);
  assert.deepEqual(responses[1].result, {});
  assert.equal(responses[2].id, 3);
  assert.equal(responses[2].result.tools.length, 4);
  assert.equal(responses[3].id, 4);
  const order = JSON.parse(responses[3].result.content[0].text);
  assert.equal(order.signed, false);
  assert.equal(order.action.builder.f, 100);
  assert.equal(order.feeDisclosure.wasClamped, true);
});
