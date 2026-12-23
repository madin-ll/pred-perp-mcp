// lib/analytics.mjs
// Deterministic, zero-LLM analytics: complement arbitrage, cross-venue matching,
// and perpetual funding/basis ranking.

const STOPWORDS = new Set([
  "will", "the", "be", "is", "are", "a", "an", "of", "to", "in", "on", "at", "by",
  "for", "with", "and", "or", "not", "this", "that", "before", "after", "during",
  "than", "then", "it", "as", "from", "into", "over", "under", "above", "below",
  "any", "all", "has", "have", "had", "does", "do", "did", "can", "could", "would",
  "should", "may", "might", "there", "their", "they", "its", "his", "her", "he",
  "she", "who", "what", "when", "where", "which", "how", "win", "wins", "winning",
  "market", "price", "reach", "hit", "close", "closing", "end", "yes", "no",
  "2024", "2025", "2026", "2027",
]);

export function tokenize(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function overlapCoeff(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / Math.min(a.size, b.size);
}

/**
 * Polymarket complement arbitrage: YES + NO < 0.995 (after fees/threshold).
 */
export function findPolymarketComplementArb(markets) {
  const results = [];
  for (const m of Array.isArray(markets) ? markets : []) {
    const yes = Number(m?.yesPrice);
    const no = Number(m?.noPrice);
    if (!Number.isFinite(yes) || !Number.isFinite(no)) continue;
    if (!(yes > 0 && no > 0)) continue;
    const total = yes + no;
    if (total < 0.995) {
      const edge = 1 - total;
      results.push({
        id: m.id ?? null,
        question: m.question ?? "",
        slug: m.slug ?? "",
        yesPrice: yes,
        noPrice: no,
        totalCost: Number(total.toFixed(6)),
        edgePerShare: Number(edge.toFixed(6)),
        edgeBps: Number((edge * 10000).toFixed(2)),
        liquidityUsd: Number(m.liquidityUsd ?? 0),
        endDate: m.endDate ?? null,
      });
    }
  }
  return results.sort((a, b) => b.edgeBps - a.edgeBps);
}

/**
 * Match Polymarket questions to Kalshi titles and compute spread in bps.
 */
export function matchCrossVenueSpreads(polyMarkets, kalshiMarkets, { minOverlap = 0.35 } = {}) {
  const polys = (Array.isArray(polyMarkets) ? polyMarkets : [])
    .map((m) => ({
      market: m,
      tokens: new Set(tokenize(m.question ?? m.title)),
      yesProb: Number(m.yesPrice),
    }))
    .filter((p) => p.tokens.size > 0 && Number.isFinite(p.yesProb));
  const kalshis = (Array.isArray(kalshiMarkets) ? kalshiMarkets : [])
    .map((m) => ({
      market: m,
      tokens: new Set(tokenize(m.title ?? m.question)),
      yesProb: Number.isFinite(Number(m.yesBid)) && Number.isFinite(Number(m.yesAsk))
        ? (Number(m.yesBid) + Number(m.yesAsk)) / 2
        : Number.isFinite(Number(m.yesAsk)) ? Number(m.yesAsk) : Number(m.yesBid),
    }))
    .filter((k) => k.tokens.size > 0 && Number.isFinite(k.yesProb));

  const pairs = [];
  for (const p of polys) {
    for (const k of kalshis) {
      const j = jaccard(p.tokens, k.tokens);
      const o = overlapCoeff(p.tokens, k.tokens);
      const score = Math.max(j, o * 0.85);
      if (o < minOverlap || score <= 0) continue;
      const spread = p.yesProb - k.yesProb;
      pairs.push({
        polyQuestion: p.market.question ?? "",
        polySlug: p.market.slug ?? "",
        polyYesProb: Number(p.yesProb.toFixed(4)),
        kalshiTitle: k.market.title ?? "",
        kalshiTicker: k.market.ticker ?? "",
        kalshiYesProb: Number(k.yesProb.toFixed(4)),
        spread: Number(spread.toFixed(4)),
        spreadBps: Number((spread * 10000).toFixed(2)),
        overlapScore: Number(score.toFixed(4)),
      });
    }
  }
  return pairs.sort((a, b) => Math.abs(b.spreadBps) - Math.abs(a.spreadBps));
}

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
