import test from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, decodeAbiParameters } from "viem";
import {
  Q96, sqrtPriceAtTick, priceRangeToTicks, ticksToPriceRange, liquidityForAmounts, amountsForLiquidity, decodePositionInfo,
  tokensForRange,
} from "../scripts/lib/math.mjs";
import { encodeSwap } from "../scripts/lib/trade.mjs";
import { routerAbi } from "../scripts/lib/chain.mjs";

// YES token (18 decimals) as currency0 and TYD (6 decimals) as currency1, and the reverse.
const outcomeFirst = { outcomeIsCurrency0: true, outcomeDecimals: 18, collateralDecimals: 6 };
const collateralFirst = { outcomeIsCurrency0: false, outcomeDecimals: 18, collateralDecimals: 6 };

test("tick 0 is price 1 (sqrt price 2^96); known Uniswap edge values", () => {
  assert.equal(sqrtPriceAtTick(0), Q96);
  assert.equal(sqrtPriceAtTick(-887272), 4295128739n);
  assert.equal(sqrtPriceAtTick(887272), 1461446703485210103287273052203988822378723970342n);
});

test("a price range maps to ticks that cover it, for both pool layouts", () => {
  for (const layout of [outcomeFirst, collateralFirst]) {
    const { tickLower, tickUpper } = priceRangeToTicks(0.2, 0.6, layout, 60);
    assert.ok(tickLower % 60 === 0);
    assert.ok(tickUpper % 60 === 0);
    const range = ticksToPriceRange(tickLower, tickUpper, layout);
    assert.ok(range.min <= 0.2 && range.min > 0.19, `min ${range.min}`);
    assert.ok(range.max >= 0.6 && range.max < 0.61, `max ${range.max}`);
  }
});

test("a price range must be finite", () => {
  assert.throws(() => priceRangeToTicks(0.2, Infinity, outcomeFirst, 60));
});

test("liquidity from budgets never takes more than the budgets", () => {
  const { tickLower, tickUpper } = priceRangeToTicks(0.1, 0.9, outcomeFirst, 60);
  const [a, b] = [sqrtPriceAtTick(tickLower), sqrtPriceAtTick(tickUpper)];
  const price = sqrtPriceAtTick(Math.round((tickLower + tickUpper) / 2 / 60) * 60);
  const budget0 = 100n * 10n ** 18n;
  const budget1 = 50n * 10n ** 6n;
  const liquidity = liquidityForAmounts(price, a, b, budget0, budget1);
  const taken = amountsForLiquidity(price, a, b, liquidity, true);
  assert.ok(liquidity > 0n);
  assert.ok(taken.amount0 <= budget0 && taken.amount1 <= budget1);
});

test("an out-of-range deposit takes collateral below the price and outcome tokens above it, for both pool layouts", () => {
  for (const layout of [outcomeFirst, collateralFirst]) {
    const at = (price) => sqrtPriceAtTick(priceRangeToTicks(price, price * 1.01, layout, 60).tickLower);
    const range = priceRangeToTicks(0.3, 0.5, layout, 60);
    const [a, b] = [sqrtPriceAtTick(range.tickLower), sqrtPriceAtTick(range.tickUpper)];
    assert.equal(tokensForRange(at(0.7), a, b, layout), "collateral", "range below the price");
    assert.equal(tokensForRange(at(0.1), a, b, layout), "outcome", "range above the price");
    assert.equal(tokensForRange(at(0.4), a, b, layout), "both", "range across the price");
  }
});

test("position info decodes signed ticks", () => {
  const info = (BigInt.asUintN(24, 120n) << 32n) | (BigInt.asUintN(24, -600n) << 8n);
  assert.deepEqual(decodePositionInfo(info), { tickLower: -600, tickUpper: 120 });
});

test("swap calldata is one V4_SWAP command with swap, settle-all and take-all", () => {
  const poolKey = {
    currency0: "0x1111111111111111111111111111111111111111", currency1: "0xb13CF163d916917d9cD6E836905cA5f12a1dEF4B",
    fee: 1, tickSpacing: 60, hooks: "0x3E83479B2276EcFb7C7181F67b5d092d3511e0C4",
  };
  const data = encodeSwap({ poolKey, tokenIn: poolKey.currency1, tokenOut: poolKey.currency0, amountIn: 5_000_000n, minimumOut: 9n, deadline: 1n });
  const { args } = decodeFunctionData({ abi: routerAbi, data });
  assert.equal(args[0], "0x10");
  const [actions, params] = decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], args[1][0]);
  assert.equal(actions, "0x060c0f");
  assert.equal(params.length, 3);
});
