// lib/analytics.mjs
// Deterministic, zero-LLM analytics: perpetual funding/basis ranking and
// Hyperliquid L2 order book microstructure.

/**
 * Rank Hyperliquid perpetuals by funding APR and mark/oracle basis.
 */
export function rankHyperliquidFunding(assets, { topN = 10 } = {}) {
  const rows = [];
  for (const a of Array.isArray(assets) ? assets : []) {
    const fundingHourly = Number(a?.fundingHourly);
    const markPx = Number(a?.markPx);
    const oraclePx = Number(a?.oraclePx);
    if (!Number.isFinite(fundingHourly)) continue;
    const fundingAprPct = fundingHourly * 24 * 365 * 100;
    const basisBps = Number.isFinite(markPx) && Number.isFinite(oraclePx) && oraclePx > 0
      ? ((markPx - oraclePx) / oraclePx) * 10000
      : null;
    rows.push({
      coin: a.coin ?? "",
      markPx: Number.isFinite(markPx) ? markPx : null,
      oraclePx: Number.isFinite(oraclePx) ? oraclePx : null,
      fundingHourly: Number(fundingHourly.toFixed(8)),
      fundingAprPct: Number(fundingAprPct.toFixed(4)),
      basisBps: basisBps === null ? null : Number(basisBps.toFixed(3)),
      openInterest: Number(a.openInterest ?? 0),
      dayNtlVlm: Number(a.dayNtlVlm ?? 0),
      maxLeverage: Number(a.maxLeverage ?? 0),
    });
  }
  const n = Math.max(1, Math.trunc(Number(topN) || 10));
  const topPositive = [...rows].sort((a, b) => b.fundingAprPct - a.fundingAprPct).slice(0, n);
  const topNegative = [...rows].sort((a, b) => a.fundingAprPct - b.fundingAprPct).slice(0, n);
  return { topPositive, topNegative, assetCount: rows.length };
}

function levelNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Analyze a normalized Hyperliquid L2 book over the top `depth` levels per side.
 * Computes best bid/ask, mid price, spread in bps, USD depth, and imbalance.
 */
export function analyzeHyperliquidBook(book, { depth = 5 } = {}) {
  const requested = Math.trunc(Number(depth));
  const d = Number.isFinite(requested) ? Math.max(1, requested) : 5;

  const slice = (side) =>
    (Array.isArray(side) ? side : []).slice(0, d).map((lvl) => ({
      px: levelNumber(lvl?.px),
      sz: levelNumber(lvl?.sz),
      n: levelNumber(lvl?.n),
    }));

  const bids = slice(book?.bids);
  const asks = slice(book?.asks);

  const bestBid = bids.length > 0 ? bids[0].px : null;
  const bestAsk = asks.length > 0 ? asks[0].px : null;
  const midPrice = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  const spreadBps = midPrice !== null && midPrice !== 0 ? ((bestAsk - bestBid) / midPrice) * 10000 : null;

  const topBidDepthUsd = bids.reduce((sum, lvl) => sum + lvl.px * lvl.sz, 0);
  const topAskDepthUsd = asks.reduce((sum, lvl) => sum + lvl.px * lvl.sz, 0);
  const totalDepthUsd = topBidDepthUsd + topAskDepthUsd;
  const imbalance = totalDepthUsd === 0 ? 0 : (topBidDepthUsd - topAskDepthUsd) / totalDepthUsd;

  return {
    coin: String(book?.coin ?? ""),
    time: book?.time ?? null,
    depth: d,
    bestBid,
    bestAsk,
    midPrice,
    spreadBps,
    topBidDepthUsd,
    topAskDepthUsd,
    imbalance,
    bids,
    asks,
  };
}
