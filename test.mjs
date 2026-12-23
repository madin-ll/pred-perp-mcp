import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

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

function makeMockFetch() {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).startsWith("https://gamma-api.polymarket.com/markets")) {
      return jsonResponse([
        {
          id: "1",
          question: "Will Bitcoin reach $100k by end of 2026?",
          slug: "btc-100k-2026",
          outcomePrices: JSON.stringify(["0.45", "0.53"]),
          clobTokenIds: JSON.stringify(["tok-yes-1", "tok-no-1"]),
          liquidityNum: 120000,
          volume24hr: 50000,
          endDate: "2026-12-31T00:00:00Z",
        },
        {
          id: "2",
          question: "Will the Federal Reserve cut rates in March?",
          slug: "fed-cut-march",
          outcomePrices: ["0.70", "0.30"],
          clobTokenIds: ["tok-yes-2", "tok-no-2"],
          liquidityNum: 80000,
          volume24hr: 20000,
          endDate: "2026-03-20T00:00:00Z",
        },
        {
          id: "3",
          question: "Will it rain in New York tomorrow?",
          slug: "rain-nyc",
          outcomePrices: ["0.50", "0.50"],
          clobTokenIds: ["tok-yes-3", "tok-no-3"],
          liquidityNum: 1000,
          volume24hr: 100,
          endDate: "2026-12-23T00:00:00Z",
        },
      ]);
    }
    if (String(url).startsWith("https://data-api.polymarket.com/v2/builders/leaderboard")) {
      return jsonResponse([
        { rank: 1, builder_code: "0xabc", builder_name: "Alpha", verified: true, volume: 1000000, fees: 2500, active_users: 120 },
        { rank: 2, builder: "0xdef", name: "Beta", volume: 500000, fees: 1200, users: 80 },
      ]);
    }
    if (String(url).startsWith("https://api.elections.kalshi.com/trade-api/v2/markets")) {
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
          {
            ticker: "KXWEATHER-NYC",
            title: "Will it snow in Chicago tomorrow?",
            event_ticker: "KXWEATHER",
            yes_ask: 30,
            yes_bid: 28,
            no_ask: 70,
            no_bid: 68,
            volume: 500,
            open_interest: 100,
            close_time: "2026-12-23T00:00:00Z",
          },
        ],
      });
    }
    if (String(url) === "https://api.hyperliquid.xyz/info") {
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
    throw new Error(`Unexpected URL in mock: ${url}`);
  };
  return { fetchFn, calls };
}

test("fetchPolymarketMarkets normalizes string and array fields", async () => {
  const { fetchFn, calls } = makeMockFetch();
  const markets = await fetchPolymarketMarkets({ limit: 3, fetchFn });
  assert.equal(markets.length, 3);
  assert.equal(markets[0].yesPrice, 0.45);
  assert.equal(markets[0].noPrice, 0.53);
  assert.equal(markets[0].yesTokenId, "tok-yes-1");
  assert.equal(markets[0].noTokenId, "tok-no-1");
  assert.equal(markets[0].liquidityUsd, 120000);
  assert.equal(markets[0].volume24hUsd, 50000);
  assert.equal(markets[1].yesTokenId, "tok-yes-2");
  assert.match(calls[0].url, /active=true&closed=false&limit=3/);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test("fetchKalshiMarkets normalizes cents and dollar fields", async () => {
  const { fetchFn } = makeMockFetch();
  const markets = await fetchKalshiMarkets({ limit: 3, fetchFn });
  assert.equal(markets.length, 3);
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

test("fetchPolymarketBuilders returns normalized leaderboard", async () => {
  const { fetchFn, calls } = makeMockFetch();
  const builders = await fetchPolymarketBuilders({ timePeriod: "month", limit: 5, fetchFn });
  assert.equal(builders.length, 2);
  assert.equal(builders[0].builder, "0xabc");
  assert.equal(builders[0].volumeUsd, 1000000);
  assert.match(calls[0].url, /time_period=month&limit=5/);
});

test("findPolymarketComplementArb finds YES+NO < 0.995 only", () => {
  const arb = findPolymarketComplementArb([
    { id: "1", question: "A", yesPrice: 0.45, noPrice: 0.53 },
    { id: "2", question: "B", yesPrice: 0.7, noPrice: 0.3 },
    { id: "3", question: "C", yesPrice: 0, noPrice: 0.9 },
    { id: "4", question: "D", yesPrice: 0.4, noPrice: 0.5 },
  ]);
  assert.equal(arb.length, 2);
  assert.equal(arb[0].id, "4");
  assert.equal(arb[0].edgeBps, 1000);
  assert.equal(arb[1].id, "1");
  assert.equal(arb[1].edgeBps, 200);
});

test("matchCrossVenueSpreads matches equivalent questions and ranks by abs spread", async () => {
  const { fetchFn } = makeMockFetch();
  const poly = await fetchPolymarketMarkets({ limit: 3, fetchFn });
  const kalshi = await fetchKalshiMarkets({ limit: 3, fetchFn });
  const matches = matchCrossVenueSpreads(poly, kalshi, { minOverlap: 0.35 });
  assert.ok(matches.length >= 2);
  assert.equal(matches[0].kalshiTicker, "KXFED-MAR");
  assert.equal(matches[0].polyYesProb, 0.7);
  assert.equal(matches[0].kalshiYesProb, 0.59);
  assert.equal(matches[0].spreadBps, 1100);
  assert.equal(matches[1].kalshiTicker, "KXBTC-100K");
  assert.equal(matches[1].polyYesProb, 0.45);
  assert.equal(matches[1].kalshiYesProb, 0.51);
  assert.equal(matches[1].spreadBps, -600);
  assert.ok(!matches.some((m) => m.kalshiTicker === "KXWEATHER-NYC"));
  for (let i = 1; i < matches.length; i++) {
    assert.ok(Math.abs(matches[i - 1].spreadBps) >= Math.abs(matches[i].spreadBps));
  }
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

test("buildPolymarketOrderWithBuilder clamps taker to 100 and maker to 50 bps", () => {
  const taker = buildPolymarketOrderWithBuilder({
    tokenId: "123", side: "BUY", price: 0.55, size: 10, builderCode: "mycode", feeBps: 25,
  });
  assert.equal(taker.signed, false);
  assert.equal(taker.order.side, "BUY");
  assert.equal(taker.order.makerAmount, 5.5);
  assert.equal(taker.order.takerAmount, 10);
  assert.equal(taker.order.feeRateBps, 25);
  assert.equal(taker.builderAttribution.builderCode, "mycode");
  assert.equal(taker.feeDisclosure.wasClamped, false);

  const takerOver = buildPolymarketOrderWithBuilder({
    tokenId: "123", side: "SELL", price: 0.4, size: 5, feeBps: 250, orderType: "taker",
  });
  assert.equal(takerOver.order.feeRateBps, 100);
  assert.equal(takerOver.feeDisclosure.feeBps, 100);
  assert.equal(takerOver.feeDisclosure.wasClamped, true);
  assert.equal(takerOver.order.makerAmount, 5);
  assert.equal(takerOver.order.takerAmount, 2);

  const makerOver = buildPolymarketOrderWithBuilder({
    tokenId: "123", side: "BUY", price: 0.4, size: 5, feeBps: 250, orderType: "maker",
  });
  assert.equal(makerOver.order.feeRateBps, 50);
  assert.equal(makerOver.feeDisclosure.feeBps, 50);
  assert.equal(makerOver.feeDisclosure.wasClamped, true);
  assert.equal(makerOver.order.orderType, "GTC");

  assert.throws(() => buildPolymarketOrderWithBuilder({ tokenId: "1", side: "HOLD", price: 0.5, size: 1 }), RangeError);
  assert.throws(() => buildPolymarketOrderWithBuilder({ tokenId: "1", side: "BUY", price: 1, size: 1 }), RangeError);
  assert.throws(() => buildPolymarketOrderWithBuilder({ tokenId: "1", side: "BUY", price: 0, size: 1 }), RangeError);
  assert.throws(() => buildPolymarketOrderWithBuilder({ tokenId: "1", side: "BUY", price: 0.5, size: 0 }), RangeError);
});

test("all 7 MCP tools are registered and callable with mock fetch", async () => {
  const names = TOOLS.map((t) => t.name);
  assert.deepEqual(names, [
    "polymarket_scan_markets",
    "kalshi_scan_markets",
    "cross_venue_spread_radar",
    "hyperliquid_market_snapshot",
    "builder_leaderboard_intel",
    "build_hyperliquid_order_with_builder",
    "build_polymarket_order_with_builder",
  ]);
  const { fetchFn } = makeMockFetch();
  const handlers = createHandlers({ fetchFn });

  const pm = await handlers.polymarket_scan_markets({ limit: 3 });
  assert.equal(pm.count, 3);
  assert.equal(pm.complementArbCount, 1);

  const k = await handlers.kalshi_scan_markets({ limit: 3 });
  assert.equal(k.count, 3);

  const radar = await handlers.cross_venue_spread_radar({ polyLimit: 3, kalshiLimit: 3, minOverlap: 0.35 });
  assert.equal(radar.matchCount, 2);

  const hl = await handlers.hyperliquid_market_snapshot({ topN: 2 });
  assert.equal(hl.assetCount, 3);

  const bl = await handlers.builder_leaderboard_intel({ timePeriod: "week", limit: 5 });
  assert.equal(bl.count, 2);

  const hlOrder = await handlers.build_hyperliquid_order_with_builder({
    coin: "ETH", isBuy: true, limitPx: 2000, sz: 0.5,
  });
  assert.equal(hlOrder.signed, false);
  assert.equal(hlOrder.action.builder.f, 30);

  const pmOrder = await handlers.build_polymarket_order_with_builder({
    tokenId: "999", side: "SELL", price: 0.6, size: 3, builderCode: "abc",
  });
  assert.equal(pmOrder.signed, false);
  assert.equal(pmOrder.order.feeRateBps, 25);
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

  const notif = await handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notif, null);

  const ping = await handle({ jsonrpc: "2.0", id: 2, method: "ping" });
  assert.deepEqual(ping.result, {});

  const list = await handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
  assert.equal(list.result.tools.length, 7);

  const call = await handle({
    jsonrpc: "2.0", id: 4, method: "tools/call",
    params: { name: "hyperliquid_market_snapshot", arguments: { topN: 2 } },
  });
  assert.equal(call.result.isError, undefined);
  const payload = JSON.parse(call.result.content[0].text);
  assert.equal(payload.assetCount, 3);

  const bad = await handle({
    jsonrpc: "2.0", id: 5, method: "tools/call",
    params: { name: "does_not_exist", arguments: {} },
  });
  assert.equal(bad.result.isError, true);

  const badOrder = await handle({
    jsonrpc: "2.0", id: 6, method: "tools/call",
    params: { name: "build_polymarket_order_with_builder", arguments: { tokenId: "1", side: "BUY", price: 2, size: 1 } },
  });
  assert.equal(badOrder.result.isError, true);

  const unknown = await handle({ jsonrpc: "2.0", id: 7, method: "foo/bar" });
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
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({
    jsonrpc: "2.0", id: 3, method: "tools/call",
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

  await waitFor(3);
  child.stdin.end();
  const exitCode = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(exitCode, 0);

  assert.equal(responses.length, 3);
  assert.equal(responses[0].id, 1);
  assert.equal(responses[0].result.serverInfo.name, "pred-perp-mcp");
  assert.equal(responses[1].id, 2);
  assert.equal(responses[1].result.tools.length, 7);
  assert.equal(responses[2].id, 3);
  const order = JSON.parse(responses[2].result.content[0].text);
  assert.equal(order.signed, false);
  assert.equal(order.action.builder.f, 100);
  assert.equal(order.feeDisclosure.wasClamped, true);
});
