// Uniswap v4 tick and liquidity math (exact integer versions of TickMath, LiquidityAmounts and SqrtPriceMath).

export const Q96 = 1n << 96n;
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;
const MAX_UINT128 = (1n << 128n) - 1n;
const LOG_TICK_BASE = Math.log(1.0001);

const FACTORS = [
  0xfffcb933bd6fad37aa2d162d1a594001n, 0xfff97272373d413259a46990580e213an,
  0xfff2e50f5f656932ef12357cf3c7fdccn, 0xffe5caca7e10e4e61c3624eaa0941cd0n,
  0xffcb9843d60f6159c9db58835c926644n, 0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n, 0xfe5dee046a99a2a811c461f1969c3053n,
  0xfcbe86c7900a88aedcffc83b479aa3a4n, 0xf987a7253ac413176f2b074cf7815e54n,
  0xf3392b0822b70005940c7a398e4b70f3n, 0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n, 0xa9f746462d870fdf8a65dc1f90e061e5n,
  0x70d869a156d2a1b890bb3df62baf32f7n, 0x31be135f97d08fd981231505542fcfa6n,
  0x9aa508b5b7a84e1c677de54f3e99bc9n, 0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n, 0x48a170391f7dc42444e8fa2n,
];

/** TickMath.getSqrtPriceAtTick. */
export function sqrtPriceAtTick(tick) {
  if (!Number.isInteger(tick) || Math.abs(tick) > MAX_TICK) throw new Error(`tick ${tick} is out of range`);
  const absolute = Math.abs(tick);
  let price = 1n << 128n;
  for (let bit = 0; bit < FACTORS.length; bit++) if (absolute & (1 << bit)) price = (price * FACTORS[bit]) >> 128n;
  if (tick > 0) price = ((1n << 256n) - 1n) / price;
  return (price + ((1n << 32n) - 1n)) >> 32n;
}

/**
 * Pool layout: which currency is the outcome token, and both decimals. Prices are always
 * "collateral per outcome token" (0 to 1 for a TYD market).
 */
export function rawPriceFromPrice(price, layout) {
  return layout.outcomeIsCurrency0
    ? price * 10 ** (layout.collateralDecimals - layout.outcomeDecimals)
    : 10 ** (layout.outcomeDecimals - layout.collateralDecimals) / price;
}

export function priceFromSqrtPriceX96(sqrtPriceX96, layout) {
  const ratio = Number(sqrtPriceX96) / Number(Q96);
  const raw = ratio * ratio;
  return layout.outcomeIsCurrency0
    ? raw * 10 ** (layout.outcomeDecimals - layout.collateralDecimals)
    : 10 ** (layout.outcomeDecimals - layout.collateralDecimals) / raw;
}

export function priceFromTick(tick, layout) {
  const raw = Math.exp(tick * LOG_TICK_BASE);
  return layout.outcomeIsCurrency0
    ? raw * 10 ** (layout.outcomeDecimals - layout.collateralDecimals)
    : 10 ** (layout.outcomeDecimals - layout.collateralDecimals) / raw;
}

/** A price range to a tick range on the spacing, widened outward to the nearest usable ticks. */
export function priceRangeToTicks(minPrice, maxPrice, layout, tickSpacing) {
  if (!(Number.isFinite(minPrice) && Number.isFinite(maxPrice) && minPrice > 0 && maxPrice > minPrice)) throw new Error("the price range must have 0 < min < max");
  const a = Math.log(rawPriceFromPrice(minPrice, layout)) / LOG_TICK_BASE;
  const b = Math.log(rawPriceFromPrice(maxPrice, layout)) / LOG_TICK_BASE;
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  const minUsable = Math.ceil(MIN_TICK / tickSpacing) * tickSpacing;
  const maxUsable = Math.floor(MAX_TICK / tickSpacing) * tickSpacing;
  const tickLower = Math.max(minUsable, Math.floor(low / tickSpacing) * tickSpacing);
  const tickUpper = Math.min(maxUsable, Math.ceil(high / tickSpacing) * tickSpacing);
  if (tickLower >= tickUpper) throw new Error("the price range is narrower than one tick spacing");
  return { tickLower, tickUpper };
}

/** The price range a tick range covers, lowest price first. */
export function ticksToPriceRange(tickLower, tickUpper, layout) {
  const a = priceFromTick(tickLower, layout);
  const b = priceFromTick(tickUpper, layout);
  return { min: Math.min(a, b), max: Math.max(a, b) };
}

function ordered(a, b) { return a > b ? [b, a] : [a, b]; }
function mulDiv(a, b, d) { return (a * b) / d; }
function mulDivUp(a, b, d) { const r = (a * b) / d; return (a * b) % d > 0n ? r + 1n : r; }
function divUp(a, b) { return a / b + (a % b > 0n ? 1n : 0n); }
function cap128(value) { return value > MAX_UINT128 ? MAX_UINT128 : value; }

export function liquidityForAmount0(sqrtA, sqrtB, amount0) {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  return cap128(mulDiv(amount0, mulDiv(lower, upper, Q96), upper - lower));
}

export function liquidityForAmount1(sqrtA, sqrtB, amount1) {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  return cap128(mulDiv(amount1, Q96, upper - lower));
}

/** LiquidityAmounts.getLiquidityForAmounts: the most liquidity both budgets can fund. */
export function liquidityForAmounts(sqrtPrice, sqrtA, sqrtB, amount0, amount1) {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  if (sqrtPrice <= lower) return liquidityForAmount0(lower, upper, amount0);
  if (sqrtPrice < upper) {
    const l0 = liquidityForAmount0(sqrtPrice, upper, amount0);
    const l1 = liquidityForAmount1(lower, sqrtPrice, amount1);
    return l0 < l1 ? l0 : l1;
  }
  return liquidityForAmount1(lower, upper, amount1);
}

function amount0Delta(sqrtA, sqrtB, liquidity, roundUp) {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  const n1 = liquidity << 96n;
  const n2 = upper - lower;
  return roundUp ? divUp(mulDivUp(n1, n2, upper), lower) : mulDiv(n1, n2, upper) / lower;
}

function amount1Delta(sqrtA, sqrtB, liquidity, roundUp) {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  return roundUp ? mulDivUp(liquidity, upper - lower, Q96) : mulDiv(liquidity, upper - lower, Q96);
}

/** Token amounts for a liquidity at a price: roundUp for what an add takes, down for what a removal pays. */
export function amountsForLiquidity(sqrtPrice, sqrtA, sqrtB, liquidity, roundUp = false) {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  if (sqrtPrice <= lower) return { amount0: amount0Delta(lower, upper, liquidity, roundUp), amount1: 0n };
  if (sqrtPrice < upper) {
    return { amount0: amount0Delta(sqrtPrice, upper, liquidity, roundUp), amount1: amount1Delta(lower, sqrtPrice, liquidity, roundUp) };
  }
  return { amount0: 0n, amount1: amount1Delta(lower, upper, liquidity, roundUp) };
}

/**
 * Which tokens a deposit in a range takes at a price: "both" inside it; outside it only currency0 (price at or below
 * the range) or only currency1 (at or above it), named as "outcome" or "collateral" for the pool's layout.
 */
export function tokensForRange(sqrtPrice, sqrtA, sqrtB, layout) {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  if (sqrtPrice > lower && sqrtPrice < upper) return "both";
  return (sqrtPrice <= lower) === layout.outcomeIsCurrency0 ? "outcome" : "collateral";
}

/** PositionInfo packs the pool id prefix, tickUpper, tickLower and a subscriber flag into one uint256. */
export function decodePositionInfo(info) {
  const int24 = (value) => { const v = Number(value & 0xffffffn); return v >= 0x800000 ? v - 0x1000000 : v; };
  return { tickLower: int24(info >> 8n), tickUpper: int24(info >> 32n) };
}
