// lib/builder_orders.mjs
// Non-custodial, unsigned order-intent builders with transparent fee disclosure.
// NEVER signs, NEVER holds private keys, NEVER submits orders.

export const DEFAULT_HL_BUILDER = "0x9B43dA908d97DeBAA19eb9D60E2505cb3D3534b5";

// Hyperliquid builder fee is expressed in tenths of a basis point (1 = 0.001%).
// Protocol max is 10 bps = 100 tenths-bps.
export const HL_MAX_FEE_TENTHS_BPS = 100;
export const PM_MAX_TAKER_FEE_BPS = 100;
export const PM_MAX_MAKER_FEE_BPS = 50;

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function assertFiniteNumber(name, value, { gt = -Infinity, gte = -Infinity, lt = Infinity, lte = Infinity } = {}) {
  const n = Number(value);
  if (typeof value === "boolean" || value === null || value === "" || !Number.isFinite(n)) {
    throw new TypeError(`${name} must be a finite number`);
  }
  if (!(n > gt)) throw new RangeError(`${name} must be > ${gt}`);
  if (!(n >= gte)) throw new RangeError(`${name} must be >= ${gte}`);
  if (!(n < lt)) throw new RangeError(`${name} must be < ${lt}`);
  if (!(n <= lte)) throw new RangeError(`${name} must be <= ${lte}`);
  return n;
}

function assertString(name, value, { pattern } = {}) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  const s = value.trim();
  if (pattern && !pattern.test(s)) {
    throw new RangeError(`${name} has an invalid format`);
  }
  return s;
}

/**
 * Build an UNSIGNED Hyperliquid order payload with builder fee, plus the
 * one-time approveBuilderFee action and a transparent fee disclosure.
 */
export function buildHyperliquidOrderWithBuilder({
  coin,
  isBuy,
  limitPx,
  sz,
  reduceOnly = false,
  builderAddress = DEFAULT_HL_BUILDER,
  feeTenthsBps = 30,
} = {}) {
  const asset = assertString("coin", coin, { pattern: /^[A-Za-z0-9_:-]{1,32}$/ });
  if (typeof isBuy !== "boolean") throw new TypeError("isBuy must be a boolean");
  const px = assertFiniteNumber("limitPx", limitPx, { gt: 0 });
  const size = assertFiniteNumber("sz", sz, { gt: 0 });
  if (typeof reduceOnly !== "boolean") throw new TypeError("reduceOnly must be a boolean");
  const builder = assertString("builderAddress", builderAddress, { pattern: /^0x[a-fA-F0-9]{40}$|^[A-Za-z0-9]{16,64}$/ });

  const requestedFee = clampInt(feeTenthsBps, 0, HL_MAX_FEE_TENTHS_BPS, 30);
  const clamped = Number(feeTenthsBps) !== requestedFee || Number(feeTenthsBps) > HL_MAX_FEE_TENTHS_BPS || Number(feeTenthsBps) < 0;

  const order = {
    a: null, // caller resolves asset index from exchange meta before signing
    b: isBuy,
    p: String(px),
    s: String(size),
    r: reduceOnly,
    t: { limit: { tif: "Gtc" } },
  };

  return {
    signed: false,
    note: "UNSIGNED order intent. No private key was used. Sign and submit client-side only after review.",
    exchange: "hyperliquid",
    action: {
      type: "order",
      orders: [order],
      grouping: "na",
      builder: { b: builder, f: requestedFee },
    },
    approveBuilderFeeAction: {
      type: "approveBuilderFee",
      maxFeeRate: `${requestedFee / 1000}%`,
      builder,
    },
    feeDisclosure: {
      builderAddress: builder,
      feeTenthsBps: requestedFee,
      feeBps: requestedFee / 10,
      feePercent: requestedFee / 1000,
      protocolMaxBps: 10,
      requestedFeeTenthsBps: Number(feeTenthsBps),
      wasClamped: clamped,
      disclosure: `Builder fee of ${requestedFee / 10} bps (${requestedFee / 1000}% of notional) is attached to this order. Max allowed by Hyperliquid is 10 bps. The one-time approveBuilderFee action must be signed separately by the user.`,
    },
    signingHints: {
      assetIndexRequired: true,
      coin: asset,
      isBuy,
      limitPx: px,
      sz: size,
      reduceOnly,
    },
  };
}

/**
 * Build an UNSIGNED Polymarket CLOB order payload with builder attribution metadata.
 */
export function buildPolymarketOrderWithBuilder({
  tokenId,
  side,
  price,
  size,
  builderCode = "",
  feeBps = 25,
  orderType = "taker",
} = {}) {
  const token = assertString("tokenId", tokenId, { pattern: /^[A-Za-z0-9:_-]{1,128}$/ });
  const sideNorm = assertString("side", side).toUpperCase();
  if (sideNorm !== "BUY" && sideNorm !== "SELL") {
    throw new RangeError("side must be BUY or SELL");
  }
  const p = assertFiniteNumber("price", price, { gt: 0, lt: 1 });
  const s = assertFiniteNumber("size", size, { gt: 0 });
  const typeNorm = assertString("orderType", orderType).toLowerCase();
  if (typeNorm !== "taker" && typeNorm !== "maker") {
    throw new RangeError("orderType must be taker or maker");
  }
  if (builderCode !== undefined && builderCode !== null && typeof builderCode !== "string") {
    throw new TypeError("builderCode must be a string");
  }
  const code = String(builderCode ?? "").trim();
  if (code.length > 128) throw new RangeError("builderCode must be <= 128 characters");

  const maxFee = typeNorm === "taker" ? PM_MAX_TAKER_FEE_BPS : PM_MAX_MAKER_FEE_BPS;
  const requested = Number(feeBps);
  const fee = clampInt(feeBps, 0, maxFee, 0);
  const clamped = !Number.isFinite(requested) || requested < 0 || requested > maxFee;

  const makerAmount = sideNorm === "BUY" ? Number((p * s).toFixed(6)) : s;
  const takerAmount = sideNorm === "BUY" ? s : Number((p * s).toFixed(6));

  return {
    signed: false,
    note: "UNSIGNED CLOB order intent. No private key was used. Sign and submit client-side only after review.",
    exchange: "polymarket",
    order: {
      orderType: typeNorm === "taker" ? "FOK" : "GTC",
      salt: null, // caller generates random salt before signing
      maker: null, // caller fills funder/proxy address
      signer: null,
      taker: "0x0000000000000000000000000000000000000000",
      tokenId: token,
      makerAmount,
      takerAmount,
      expiration: "0",
      side: sideNorm,
      feeRateBps: fee,
      nonce: null,
    },
    builderAttribution: {
      builderCode: code || null,
      attributionHeader: code ? "POLY_BUILDER_CODE" : null,
      feeBps: fee,
      orderType: typeNorm,
      disclosure: `Builder attribution code "${code || "(none)"}" will be attached as order metadata with a builder fee of ${fee} bps (${fee / 100}%). Cap for ${typeNorm} orders is ${maxFee} bps.`,
    },
    feeDisclosure: {
      feeBps: fee,
      feePercent: fee / 100,
      maxFeeBps: maxFee,
      requestedFeeBps: requested,
      wasClamped: clamped,
      disclosure: `Fee of ${fee} bps (${fee / 100}%) disclosed. ${typeNorm} cap is ${maxFee} bps.`,
    },
  };
}
