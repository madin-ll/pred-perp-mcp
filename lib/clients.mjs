// lib/clients.mjs
// Read-only HTTP clients for Polymarket Gamma/Data APIs, Kalshi Trade API v2,
// and Hyperliquid Info API. Zero external dependencies; Node 22 global fetch.

const TIMEOUT_MS = 12000;

function parseMaybeJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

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
 * Fetch active, open Polymarket markets from Gamma API.
 * @param {{ limit?: number, fetchFn?: typeof fetch }} [opts]
 */
export async function fetchPolymarketMarkets({ limit = 30, fetchFn = globalThis.fetch } = {}) {
  const safeLimit = Math.max(1, Math.min(500, Math.trunc(toNum(limit, 30)) || 30));
  const url = `https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=${safeLimit}`;
  const raw = await requestJson(url, { fetchFn });
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];
  return list.map((m) => {
    const outcomePrices = parseMaybeJsonArray(m.outcomePrices);
    const clobTokenIds = parseMaybeJsonArray(m.clobTokenIds);
    const outcomes = parseMaybeJsonArray(m.outcomes);
    const yesPrice = toNullableNum(outcomePrices[0]);
    const noPrice = toNullableNum(outcomePrices[1]);
    return {
      id: String(m.id ?? ""),
      question: String(m.question ?? ""),
      slug: String(m.slug ?? ""),
      yesPrice,
      noPrice,
      yesTokenId: clobTokenIds[0] != null ? String(clobTokenIds[0]) : "",
      noTokenId: clobTokenIds[1] != null ? String(clobTokenIds[1]) : "",
      outcomes: outcomes.map(String),
      liquidityUsd: toNum(m.liquidityNum ?? m.liquidity ?? m.liquidityClob, 0),
      volume24hUsd: toNum(m.volume24hr ?? m.volume24hrClob ?? m.volume24h ?? 0, 0),
      endDate: m.endDate ?? m.endDateIso ?? null,
    };
  });
}

/**
 * Fetch Polymarket builder-code leaderboard.
 */
export async function fetchPolymarketBuilders({ timePeriod = "week", limit = 20, fetchFn = globalThis.fetch } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Math.trunc(toNum(limit, 20)) || 20));
  const safePeriod = encodeURIComponent(String(timePeriod || "week"));
  const url = `https://data-api.polymarket.com/v2/builders/leaderboard?time_period=${safePeriod}&limit=${safeLimit}`;
  const raw = await requestJson(url, { fetchFn });
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : Array.isArray(raw?.builders) ? raw.builders : [];
  return list.map((b, idx) => {
    const builderCode = b.builder_code ?? b.builderCode ?? b.builder ?? b.address ?? "";
    const builderName = b.builder_name ?? b.name ?? null;
    return {
      rank: toNum(b.rank, idx + 1),
      builder: String(builderCode || builderName || ""),
      builderCode: builderCode ? String(builderCode) : null,
      builderName: builderName != null ? String(builderName) : null,
      verified: typeof b.verified === "boolean" ? b.verified : null,
      profileImage: b.profile_image ?? b.profileImage ?? null,
      volumeUsd: toNum(b.volume ?? b.volumeUsd ?? b.totalVolume ?? 0, 0),
      feesUsd: toNum(b.fees ?? b.feeUsd ?? b.revenue ?? 0, 0),
      users: toNullableNum(b.active_users ?? b.users ?? b.uniqueUsers ?? b.traders),
      raw: b,
    };
  });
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
