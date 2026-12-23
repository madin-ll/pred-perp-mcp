// lib/builder_orders.mjs
// Non-custodial, unsigned order-intent builders with transparent fee disclosure.
// NEVER signs, NEVER holds private keys, NEVER submits orders.

export const DEFAULT_HL_BUILDER = "0x9B43dA908d97DeBAA19eb9D60E2505cb3D3534b5";

// Hyperliquid builder fee is expressed in tenths of a basis point (1 = 0.001%).
// Protocol max is 10 bps = 100 tenths-bps.
export const HL_MAX_FEE_TENTHS_BPS = 100;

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
