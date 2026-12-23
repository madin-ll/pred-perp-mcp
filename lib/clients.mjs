// lib/clients.mjs
// Read-only HTTP clients for Kalshi Trade API v2 and the Hyperliquid Info API
// (metaAndAssetCtxs, l2Book). Zero external dependencies; Node 22 global fetch.

const TIMEOUT_MS = 12000;

function toNum(value, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toNullableNum(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function requestJson(url, { fetchFn = globalThis.fetch, init = {} } = {}) {
  if (typeof fetchFn !== "function") {
    throw new TypeError("A fetch implementation is required");
  }
  const res = await fetchFn(url, {
    ...init,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      accept: "application/json",
      ...(init.headers || {}),
    },
  });
  if (!res || !res.ok) {
    const status = res ? `${res.status} ${res.statusText || ""}`.trim() : "no response";
    throw new Error(`HTTP request failed (${status}) for ${url}`);
  }
  return res.json();
}

/**
 * Fetch open Kalshi markets, normalizing cents or dollars fields to dollars.
 */
export async function fetchKalshiMarkets({ limit = 30, fetchFn = globalThis.fetch } = {}) {
  const safeLimit = Math.max(1, Math.min(1000, Math.trunc(toNum(limit, 30)) || 30));
  const url = `https://api.elections.kalshi.com/trade-api/v2/markets?status=open&limit=${safeLimit}`;
  const raw = await requestJson(url, { fetchFn });
  const list = Array.isArray(raw?.markets) ? raw.markets : Array.isArray(raw) ? raw : [];
  const pickDollar = (dollarVal, centsVal) => {
    const d = toNullableNum(dollarVal);
    if (d !== null) return d;
    const c = toNullableNum(centsVal);
    return c !== null ? c / 100 : null;
  };
  return list.map((m) => ({
    ticker: String(m.ticker ?? ""),
    title: String(m.title ?? m.question ?? ""),
    eventTicker: String(m.event_ticker ?? m.eventTicker ?? ""),
    yesAsk: pickDollar(m.yes_ask_dollars, m.yes_ask),
    yesBid: pickDollar(m.yes_bid_dollars, m.yes_bid),
    noAsk: pickDollar(m.no_ask_dollars, m.no_ask),
    noBid: pickDollar(m.no_bid_dollars, m.no_bid),
    volume: toNum(m.volume ?? m.volume_24h, 0),
    openInterest: toNum(m.open_interest ?? m.openInterest, 0),
    closeTime: m.close_time ?? m.closeTime ?? null,
    status: m.status ?? "open",
  }));
}

/**
 * Fetch Hyperliquid metaAndAssetCtxs and normalize non-delisted assets.
 */
export async function fetchHyperliquidMetaAndCtxs({ fetchFn = globalThis.fetch } = {}) {
  const url = "https://api.hyperliquid.xyz/info";
  const raw = await requestJson(url, {
    fetchFn,
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs" }),
    },
  });
  const [meta, ctxs] = Array.isArray(raw) ? raw : [[], []];
  const universe = Array.isArray(meta?.universe) ? meta.universe : [];
  const ctxList = Array.isArray(ctxs) ? ctxs : [];
  const assets = [];
  for (let i = 0; i < universe.length; i++) {
    const u = universe[i];
    if (!u || u.isDelisted) continue;
    const c = ctxList[i] || {};
    const markPx = toNullableNum(c.markPx);
    const oraclePx = toNullableNum(c.oraclePx);
    assets.push({
      coin: String(u.name ?? u.coin ?? ""),
      maxLeverage: toNum(u.maxLeverage, 0),
      markPx,
      oraclePx,
      fundingHourly: toNum(c.funding, 0),
      openInterest: toNum(c.openInterest, 0),
      dayNtlVlm: toNum(c.dayNtlVlm, 0),
    });
  }
  return assets;
}

/**
 * Fetch a read-only Hyperliquid L2 order book snapshot for a coin.
 * Returns bids/asks as arrays of { px, sz, n } parsed to numbers.
 */
export async function fetchHyperliquidL2Book({ coin, fetchFn = globalThis.fetch } = {}) {
  if (typeof coin !== "string" || coin.trim() === "") {
    throw new TypeError("coin must be a non-empty string");
  }
  const symbol = coin.trim();
  const url = "https://api.hyperliquid.xyz/info";
  const raw = await requestJson(url, {
    fetchFn,
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "l2Book", coin: symbol }),
    },
  });
  const levels = Array.isArray(raw?.levels) ? raw.levels : [];
  const normalizeSide = (side) =>
    (Array.isArray(side) ? side : [])
      .filter((lvl) => lvl && typeof lvl === "object")
      .map((lvl) => ({
        px: toNum(lvl.px, 0),
        sz: toNum(lvl.sz, 0),
        n: toNum(lvl.n, 0),
      }));
  return {
    coin: String(raw?.coin ?? symbol),
    time: toNullableNum(raw?.time),
    bids: normalizeSide(levels[0]),
    asks: normalizeSide(levels[1]),
  };
}
