// Buy and sell outcome tokens through the market's Uniswap v4 pool; mint, burn and redeem complete sets.
import { encodeAbiParameters, encodeFunctionData, formatUnits } from "viem";
import {
  ADDR, UserError, actingWallet, erc20ApprovalSteps, fmt, isContractFailure, keepBps, latestTimestamp, marketAbi, parseAmount, parsePercent,
  permit2ApprovalSteps, publicClient, quoterAbi, routerAbi, runSteps, sameAddress, walletAddress, balanceOf,
} from "./chain.mjs";
import { describeMarket, isTradingOpen, marketAddress, readMarket, requirePools, side } from "./market.mjs";

const V4_SWAP = "0x10";
const SWAP_EXACT_IN_SINGLE_SETTLE_ALL_TAKE_ALL = "0x060c0f";
const POOL_KEY = {
  type: "tuple", components: [
    { name: "currency0", type: "address" }, { name: "currency1", type: "address" },
    { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" },
  ],
};

export async function quoteExactIn(poolKey, tokenIn, amountIn) {
  const zeroForOne = sameAddress(tokenIn, poolKey.currency0);
  try {
    const { result } = await publicClient.simulateContract({
      address: ADDR.v4Quoter, abi: quoterAbi, functionName: "quoteExactInputSingle",
      args: [{ poolKey, zeroForOne, exactAmount: amountIn, hookData: "0x" }],
    });
    return result[0];
  } catch (error) {
    if (!isContractFailure(error)) throw error;
    throw new UserError("The pool cannot fill this trade (not enough liquidity in range). Try a smaller amount.");
  }
}

/** Universal Router calldata for one exact-input swap in a v4 pool. */
export function encodeSwap({ poolKey, tokenIn, tokenOut, amountIn, minimumOut, deadline }) {
  const zeroForOne = sameAddress(tokenIn, poolKey.currency0);
  const swap = encodeAbiParameters(
    [{ type: "tuple", components: [
      { name: "poolKey", ...POOL_KEY }, { name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint128" },
      { name: "amountOutMinimum", type: "uint128" }, { name: "hookData", type: "bytes" },
    ] }],
    [{ poolKey, zeroForOne, amountIn, amountOutMinimum: minimumOut, hookData: "0x" }],
  );
  const settleAll = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenIn, amountIn]);
  const takeAll = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenOut, minimumOut]);
  const input = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [SWAP_EXACT_IN_SINGLE_SETTLE_ALL_TAKE_ALL, [swap, settleAll, takeAll]]);
  return encodeFunctionData({ abi: routerAbi, functionName: "execute", args: [V4_SWAP, [input], deadline] });
}

/**
 * buy <market> <yes|no> <collateral amount> | sell <market> <yes|no> <token amount|all> [--min-out <amount>]
 * --min-out refuses to send when the fresh quote is below the minimum the user approved; the swap's floor is the higher
 * of --min-out and the fresh quote's slippage minimum.
 */
export async function trade(direction, args, flags) {
  const [marketArg, sideArg, amountArg] = args;
  const market = await readMarket(marketAddress(marketArg));
  const which = side(sideArg);
  const pool = requirePools(market)[which];
  const outcome = market[which];
  const wallet = actingWallet(flags);
  if (!isTradingOpen(market)) throw new UserError(`Trading is closed for this market (status ${market.status}).`);
  if (pool.sqrtPriceX96 === 0n) throw new UserError(`The ${which.toUpperCase()} pool has no price yet (not initialized).`);
  const slippage = parsePercent(flags.slippage, 1);

  const tokenIn = direction === "buy" ? market.collateral : outcome;
  const tokenOut = direction === "buy" ? outcome : market.collateral;
  const inName = direction === "buy" ? market.collateral.symbol : `${which.toUpperCase()}`;
  const outName = direction === "buy" ? `${which.toUpperCase()}` : market.collateral.symbol;
  const held = await balanceOf(tokenIn.address, wallet);
  const amountIn = amountArg === "all" ? held : parseAmount(amountArg, tokenIn.decimals);
  if (amountIn === 0n) throw new UserError(`The wallet holds no ${inName}${direction === "buy" ? "" : " tokens of this market"}.`);
  if (held < amountIn) throw new UserError(`The wallet holds ${fmt(held, tokenIn.decimals)} ${tokenIn.symbol}, less than ${fmt(amountIn, tokenIn.decimals)}.`);
  const minOut = flags["min-out"] === undefined ? null : parseAmount(String(flags["min-out"]), tokenOut.decimals, "--min-out");

  const quoted = await quoteExactIn(pool.poolKey, tokenIn.address, amountIn);
  // --min-out is the minimum the user approved in the dry run: the send goes ahead while the fresh quote still covers it.
  if (minOut !== null && quoted < minOut) {
    throw new UserError(`The price moved: the quote is now ${fmt(quoted, tokenOut.decimals)} ${outName}, below --min-out `
      + `${fmt(minOut, tokenOut.decimals)}. Nothing was sent; run without --send to see the new plan.`);
  }
  const slippageMin = (quoted * keepBps(slippage)) / 10_000n;
  // A better price since the dry run keeps the --slippage floor; --min-out only ever raises the floor.
  const minimumOut = minOut !== null && minOut > slippageMin ? minOut : slippageMin;
  if (minimumOut === 0n) throw new UserError("The quote rounds to zero; the amount is too small.");
  const [inAmount, outAmount] = [Number(formatUnits(amountIn, tokenIn.decimals)), Number(formatUnits(quoted, tokenOut.decimals))];
  const avg = direction === "buy" ? inAmount / outAmount : outAmount / inAmount;
  console.log(market.question);
  console.log(`${direction === "buy" ? "Buy" : "Sell"}: ${fmt(amountIn, tokenIn.decimals)} ${inName} -> about ${fmt(quoted, tokenOut.decimals)} ${outName}`
    + ` (average price ${avg.toFixed(4)} ${market.collateral.symbol}, pool price now ${pool.price?.toFixed(4)})`);
  console.log(`Minimum received${minimumOut === minOut ? " (--min-out)" : ` at ${slippage}% slippage`}: ${fmt(minimumOut, tokenOut.decimals)} ${outName}`);
  const deadline = (await latestTimestamp()) + 600n;
  const steps = [
    ...(await permit2ApprovalSteps(tokenIn.address, wallet, ADDR.universalRouter, amountIn, inName)),
    {
      label: `swap ${fmt(amountIn, tokenIn.decimals)} ${inName} for at least ${fmt(minimumOut, tokenOut.decimals)} ${outName}`,
      to: ADDR.universalRouter,
      data: encodeSwap({ poolKey: pool.poolKey, tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountIn, minimumOut, deadline }),
    },
  ];
  const receipt = await runSteps(steps, flags);
  if (!receipt) {
    // The exact amount, not "all": a balance that grows before sending must not sell more than the plan showed.
    console.log(`To send with this minimum: node scripts/trueo.mjs ${direction} ${market.address} ${which} ${formatUnits(amountIn, tokenIn.decimals)}`
      + ` --slippage ${slippage} --send --min-out ${formatUnits(minimumOut, tokenOut.decimals)}`);
    return;
  }
  const now = await balanceOf(tokenOut.address, wallet);
  console.log(`Done. Wallet now holds ${fmt(now, tokenOut.decimals)} ${outName}.`);
}

/** mint <market> <collateral amount>: collateral in, the same number of YES and NO tokens out. */
export async function mint(args, flags) {
  const [marketArg, amountArg] = args;
  const market = await readMarket(marketAddress(marketArg));
  const wallet = actingWallet(flags);
  if (market.statusCode === 7) throw new UserError("The market is finalized; minting is closed.");
  if (market.paused) throw new UserError("The market is paused; minting is closed.");
  const amount = parseAmount(amountArg, market.collateral.decimals);
  const held = await balanceOf(market.collateral.address, wallet);
  if (held < amount) throw new UserError(`The wallet holds ${fmt(held, market.collateral.decimals)} ${market.collateral.symbol}, less than ${amountArg}.`);
  const tokens = (amount * 10n ** BigInt(market.yes.decimals)) / 10n ** BigInt(market.collateral.decimals);
  console.log(market.question);
  console.log(`Mint: ${fmt(amount, market.collateral.decimals)} ${market.collateral.symbol} -> ${fmt(tokens, market.yes.decimals)} YES + ${fmt(tokens, market.no.decimals)} NO`);
  const steps = [
    ...(await erc20ApprovalSteps(market.collateral.address, wallet, market.address, amount, `${market.collateral.symbol} to the market`)),
    { label: `mint with ${fmt(amount, market.collateral.decimals)} ${market.collateral.symbol}`, address: market.address, abi: marketAbi, functionName: "mint", args: [amount] },
  ];
  if (await runSteps(steps, flags)) console.log("Done.");
}

/** burn <market> <token amount|all>: matched YES + NO back to collateral. */
export async function burn(args, flags) {
  const [marketArg, amountArg] = args;
  const market = await readMarket(marketAddress(marketArg));
  const wallet = actingWallet(flags);
  if (market.statusCode === 7) throw new UserError("The market is finalized; use redeem instead.");
  const [yes, no] = await Promise.all([balanceOf(market.yes.address, wallet), balanceOf(market.no.address, wallet)]);
  const pairs = yes < no ? yes : no;
  const amount = amountArg === "all" ? pairs : parseAmount(amountArg, market.yes.decimals);
  if (amount === 0n) throw new UserError("The wallet holds no matched YES + NO pairs in this market.");
  if (amount > pairs) throw new UserError(`The wallet holds ${fmt(pairs, market.yes.decimals)} matched pairs, less than ${amountArg}.`);
  const back = (amount * 10n ** BigInt(market.collateral.decimals)) / 10n ** BigInt(market.yes.decimals);
  if (back === 0n) throw new UserError(`${fmt(amount, market.yes.decimals, 18)} pairs pay back 0 ${market.collateral.symbol} after rounding; nothing to burn.`);
  console.log(market.question);
  console.log(`Burn: ${fmt(amount, market.yes.decimals)} YES + NO -> ${fmt(back, market.collateral.decimals)} ${market.collateral.symbol}`);
  const steps = [
    ...(await erc20ApprovalSteps(market.yes.address, wallet, market.address, amount, "YES to the market")),
    ...(await erc20ApprovalSteps(market.no.address, wallet, market.address, amount, "NO to the market")),
    { label: `burn ${fmt(amount, market.yes.decimals)} pairs`, address: market.address, abi: marketAbi, functionName: "burn", args: [amount] },
  ];
  if (await runSteps(steps, flags)) console.log("Done.");
}

/** redeem <market>: after the market is finalized, winning tokens (or both sides of a canceled market) to collateral. */
export async function redeem(args, flags) {
  const market = await readMarket(marketAddress(args[0]));
  const wallet = actingWallet(flags);
  console.log(market.question);
  if (market.statusCode !== 7) throw new UserError(`The market is ${market.status}, not Finalized yet; nothing to redeem.`);
  const [yes, no] = await Promise.all([balanceOf(market.yes.address, wallet), balanceOf(market.no.address, wallet)]);
  const decimals = market.collateral.decimals;
  let steps;
  if (market.winning === "CANCELED") {
    if (yes + no === 0n) throw new UserError("The wallet holds no YES or NO tokens of this market.");
    const back = ((yes + no) * 10n ** BigInt(decimals)) / 2n / 10n ** BigInt(market.yes.decimals);
    if (back === 0n) throw new UserError(`The wallet's YES and NO tokens pay back 0 ${market.collateral.symbol} after rounding; nothing to withdraw.`);
    console.log(`Canceled market: ${fmt(yes, market.yes.decimals)} YES + ${fmt(no, market.no.decimals)} NO -> ${fmt(back, decimals)} ${market.collateral.symbol} (0.5 each)`);
    steps = [
      ...(yes > 0n ? await erc20ApprovalSteps(market.yes.address, wallet, market.address, yes, "YES to the market") : []),
      ...(no > 0n ? await erc20ApprovalSteps(market.no.address, wallet, market.address, no, "NO to the market") : []),
      { label: "withdraw from canceled market", address: market.address, abi: marketAbi, functionName: "withdrawFromCanceledMarket", args: [] },
    ];
  } else if (market.winning === "YES" || market.winning === "NO") {
    const winner = market.winning === "YES" ? market.yes : market.no;
    const amount = market.winning === "YES" ? yes : no;
    if (amount === 0n) throw new UserError(`${market.winning} won; the wallet holds no ${market.winning} tokens of this market.`);
    const back = (amount * 10n ** BigInt(decimals)) / 10n ** BigInt(winner.decimals);
    if (back === 0n) throw new UserError(`The wallet's ${market.winning} tokens pay back 0 ${market.collateral.symbol} after rounding; nothing to redeem.`);
    console.log(`${market.winning} won: ${fmt(amount, winner.decimals)} ${market.winning} -> ${fmt(back, decimals)} ${market.collateral.symbol}`);
    steps = [
      ...(await erc20ApprovalSteps(winner.address, wallet, market.address, amount, `${market.winning} to the market`)),
      { label: `redeem ${fmt(amount, winner.decimals)} ${market.winning}`, address: market.address, abi: marketAbi, functionName: "redeem", args: [amount] },
    ];
  } else {
    throw new UserError(`The market is Finalized but its outcome reads ${market.winning}; not redeeming.`);
  }
  if (await runSteps(steps, flags)) console.log("Done.");
}

export async function showMarket(args, flags) {
  const market = await readMarket(marketAddress(args[0]));
  console.log(describeMarket(market));
  let wallet = null;
  if (flags.wallet !== undefined) wallet = walletAddress(flags); // a bad --wallet is an error, not silence
  else try { wallet = walletAddress(flags); } catch { /* no key and no --wallet: show the market only */ }
  if (wallet) {
    const [yes, no] = await Promise.all([balanceOf(market.yes.address, wallet), balanceOf(market.no.address, wallet)]);
    console.log(`  wallet ${wallet}: ${fmt(yes, market.yes.decimals)} YES, ${fmt(no, market.no.decimals)} NO`);
  }
}
