// Liquidity positions in a market's Uniswap v4 pools, held as PositionManager NFTs in the user's wallet.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decodeEventLog, encodeAbiParameters, encodeFunctionData, isAddress, zeroAddress } from "viem";
import {
  ADDR, STATE_DIR, UserError, actingWallet, balanceOf, erc20Abi, fmt, isContractFailure, keepBps, latestTimestamp, parseAmount, parsePercent,
  permit2ApprovalSteps, positionManagerAbi, publicClient, runSteps, sameAddress, walletAddress, getAddress,
} from "./chain.mjs";
import {
  amountsForLiquidity, decodePositionInfo, liquidityForAmounts, priceRangeToTicks, sqrtPriceAtTick, ticksToPriceRange,
  tokensForRange,
} from "./math.mjs";
import { marketAddress, requireTradingOpen, readMarket, requirePools, side } from "./market.mjs";

const INCREASE_LIQUIDITY = 0x00;
const DECREASE_LIQUIDITY = 0x01;
const MINT_POSITION = 0x02;
const BURN_POSITION = 0x03;
const SETTLE_PAIR = 0x0d;
const TAKE_PAIR = 0x11;
const CLOSE_CURRENCY = 0x12;

const POOL_KEY = {
  type: "tuple", components: [
    { name: "currency0", type: "address" }, { name: "currency1", type: "address" },
    { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" },
  ],
};

const encode = {
  mint: (key, tickLower, tickUpper, liquidity, max0, max1, owner) => encodeAbiParameters(
    [POOL_KEY, { type: "int24" }, { type: "int24" }, { type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "address" }, { type: "bytes" }],
    [key, tickLower, tickUpper, liquidity, max0, max1, owner, "0x"]),
  increase: (tokenId, liquidity, max0, max1) => encodeAbiParameters(
    [{ type: "uint256" }, { type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "bytes" }], [tokenId, liquidity, max0, max1, "0x"]),
  decrease: (tokenId, liquidity, min0, min1) => encodeAbiParameters(
    [{ type: "uint256" }, { type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "bytes" }], [tokenId, liquidity, min0, min1, "0x"]),
  burn: (tokenId, min0, min1) => encodeAbiParameters(
    [{ type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "bytes" }], [tokenId, min0, min1, "0x"]),
  settlePair: (key) => encodeAbiParameters([{ type: "address" }, { type: "address" }], [key.currency0, key.currency1]),
  takePair: (key, to) => encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], [key.currency0, key.currency1, to]),
  close: (currency) => encodeAbiParameters([{ type: "address" }], [currency]),
};

export function modifyLiquidities(actions, params, deadline) {
  const bytes = `0x${actions.map((a) => a.toString(16).padStart(2, "0")).join("")}`;
  const unlockData = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [bytes, params]);
  return encodeFunctionData({ abi: positionManagerAbi, functionName: "modifyLiquidities", args: [unlockData, deadline] });
}

// ---------------------------------------------------------------------------
// Local record of the positions this tool opened, so `lp list` can find them

const RECORD = path.join(STATE_DIR, "lp-positions.json");

function readRecord() {
  if (!existsSync(RECORD)) return {};
  return JSON.parse(readFileSync(RECORD, "utf8"));
}

/** The record for reading: an unreadable file only hides the list, never blocks a command on a position id. */
function loadRecord() {
  let record;
  try {
    record = readRecord();
  } catch (error) {
    console.error(`Warning: could not read ${RECORD} (${error.message}); ignoring it.`);
    return {};
  }
  if (record === null || typeof record !== "object" || Array.isArray(record)) {
    console.error(`Warning: ${RECORD} is not a wallet list; ignoring it.`);
    return {};
  }
  return Object.fromEntries(Object.entries(record).map(([wallet, rows]) => [wallet, Array.isArray(rows) ? rows.filter((row) => row !== null && typeof row === "object") : []]));
}

function remember(wallet, tokenId, market, which) {
  const record = readRecord(); // throws on a broken file rather than overwrite it
  const list = (record[wallet.toLowerCase()] ??= []);
  if (!list.some((row) => row.tokenId === tokenId.toString())) list.push({ tokenId: tokenId.toString(), market, side: which });
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// Amount helpers

/** Maps an (outcome, collateral) pair onto (currency0, currency1) for the pool's layout. */
function toCurrencies(layout, outcome, collateral) {
  return layout.outcomeIsCurrency0 ? { amount0: outcome, amount1: collateral } : { amount0: collateral, amount1: outcome };
}

function fromCurrencies(layout, amounts) {
  return layout.outcomeIsCurrency0
    ? { outcome: amounts.amount0, collateral: amounts.amount1 }
    : { outcome: amounts.amount1, collateral: amounts.amount0 };
}

function withSlack(amount, slippage) {
  return amount + (amount * BigInt(Math.round(slippage * 100))) / 10_000n;
}

function minOf(a, b) { return a < b ? a : b; }

/**
 * Liquidity and the most each token can take, for budgets of outcome tokens and collateral in a tick range. The budgets
 * are hard caps: in range the slippage room fits inside them; out of range the amount taken cannot grow, so no room.
 */
async function planDeposit({ pool, tickLower, tickUpper, outcomeBudget, collateralBudget, wallet, market, which, slippage }) {
  if (pool.sqrtPriceX96 === 0n) throw new UserError(`The ${which.toUpperCase()} pool has no price yet (not initialized).`);
  const sqrtA = sqrtPriceAtTick(tickLower);
  const sqrtB = sqrtPriceAtTick(tickUpper);
  const takes = tokensForRange(pool.sqrtPriceX96, sqrtA, sqrtB, pool.layout);
  const inRange = takes === "both";
  const sized = (amount) => (inRange ? (amount * 10_000n) / (10_000n + BigInt(Math.round(slippage * 100))) : amount);
  const budget = toCurrencies(pool.layout, sized(outcomeBudget), sized(collateralBudget));
  const liquidity = liquidityForAmounts(pool.sqrtPriceX96, sqrtA, sqrtB, budget.amount0, budget.amount1);
  if (liquidity === 0n) {
    const tokenName = which.toUpperCase();
    const collateral = market.collateral.symbol;
    if (inRange) {
      throw new UserError(`This range contains the current price, so it needs both ${tokenName} and ${collateral}. `
        + `Pass both --tokens and --collateral (\`mint <market> <tyd>\` turns ${collateral} into YES + NO pairs), `
        + `or choose a range entirely below the current price (${collateral} only) or above it (${tokenName} only).`);
    }
    // Outside the range only one token funds it.
    const [name, option, given] = takes === "outcome" ? [tokenName, "--tokens", outcomeBudget] : [collateral, "--collateral", collateralBudget];
    throw new UserError(given > 0n
      ? `The ${option} amount is too small to add any liquidity in this range.`
      : `This range is ${takes === "outcome" ? "above" : "below"} the current price and is funded with ${name} only: pass ${option}.`);
  }
  const needed = fromCurrencies(pool.layout, amountsForLiquidity(pool.sqrtPriceX96, sqrtA, sqrtB, liquidity, true));
  const [heldOutcome, heldCollateral] = await Promise.all([balanceOf(market[which].address, wallet), balanceOf(market.collateral.address, wallet)]);
  if (heldOutcome < needed.outcome) throw new UserError(`Needs ${fmt(needed.outcome, market[which].decimals)} ${which.toUpperCase()}; the wallet holds ${fmt(heldOutcome, market[which].decimals)}.`);
  if (heldCollateral < needed.collateral) throw new UserError(`Needs ${fmt(needed.collateral, market.collateral.decimals)} ${market.collateral.symbol}; the wallet holds ${fmt(heldCollateral, market.collateral.decimals)}.`);
  const cap = (need, userBudget, held) => (need === 0n ? 0n : minOf(minOf(inRange ? withSlack(need, slippage) : need, userBudget), held));
  const max = { outcome: cap(needed.outcome, outcomeBudget, heldOutcome), collateral: cap(needed.collateral, collateralBudget, heldCollateral) };
  return { liquidity, needed, max, maxCurrencies: toCurrencies(pool.layout, max.outcome, max.collateral) };
}

async function approvalsFor(market, which, max, wallet) {
  return [
    ...(max.outcome > 0n ? await permit2ApprovalSteps(market[which].address, wallet, ADDR.v4PositionManager, max.outcome, which.toUpperCase()) : []),
    ...(max.collateral > 0n ? await permit2ApprovalSteps(market.collateral.address, wallet, ADDR.v4PositionManager, max.collateral, market.collateral.symbol) : []),
  ];
}

function describeAmounts(market, which, amounts) {
  const parts = [];
  if (amounts.outcome > 0n) parts.push(`${fmt(amounts.outcome, market[which].decimals)} ${which.toUpperCase()}`);
  if (amounts.collateral > 0n) parts.push(`${fmt(amounts.collateral, market.collateral.decimals)} ${market.collateral.symbol}`);
  return parts.join(" + ") || "nothing";
}

// ---------------------------------------------------------------------------
// Commands

/** lp add <market> <yes|no> --collateral X --tokens Y [--min-price 0.01] [--max-price 0.99] */
export async function lpAdd(args, flags) {
  const [marketArg, sideArg] = args;
  const market = await readMarket(marketAddress(marketArg));
  const which = side(sideArg);
  const pool = requirePools(market)[which];
  const wallet = actingWallet(flags);
  await requireTradingOpen(market);
  if (flags.collateral === undefined && flags.tokens === undefined) throw new UserError("Give --collateral (TYD) and/or --tokens (outcome tokens) to deposit.");
  const collateralBudget = flags.collateral === undefined ? 0n : parseAmount(String(flags.collateral), market.collateral.decimals, "--collateral");
  const outcomeBudget = flags.tokens === undefined ? 0n : parseAmount(String(flags.tokens), market[which].decimals, "--tokens");
  const minPrice = flags["min-price"] === undefined ? 0.01 : Number(flags["min-price"]);
  const maxPrice = flags["max-price"] === undefined ? 0.99 : Number(flags["max-price"]);
  const slippage = parsePercent(flags.slippage, 1);
  const { tickLower, tickUpper } = priceRangeToTicks(minPrice, maxPrice, pool.layout, pool.poolKey.tickSpacing);
  const range = ticksToPriceRange(tickLower, tickUpper, pool.layout);
  const plan = await planDeposit({ pool, tickLower, tickUpper, outcomeBudget, collateralBudget, wallet, market, which, slippage });

  console.log(market.question);
  console.log(`Add liquidity to the ${which.toUpperCase()} pool (price now ${pool.price?.toFixed(4)} ${market.collateral.symbol})`);
  console.log(`  range ${range.min.toFixed(4)} to ${range.max.toFixed(4)} (ticks ${tickLower} to ${tickUpper})`);
  console.log(`  deposits about ${describeAmounts(market, which, plan.needed)}; at most ${describeAmounts(market, which, plan.max)}`);

  const deadline = (await latestTimestamp()) + 600n;
  const steps = [
    ...(await approvalsFor(market, which, plan.max, wallet)),
    {
      label: `open LP position with ${describeAmounts(market, which, plan.needed)}`,
      to: ADDR.v4PositionManager,
      data: modifyLiquidities([MINT_POSITION, SETTLE_PAIR], [
        encode.mint(pool.poolKey, tickLower, tickUpper, plan.liquidity, plan.maxCurrencies.amount0, plan.maxCurrencies.amount1, wallet),
        encode.settlePair(pool.poolKey),
      ], deadline),
    },
  ];
  const receipt = await runSteps(steps, flags);
  if (!receipt) return;
  for (const log of receipt.logs) {
    if (!sameAddress(log.address, ADDR.v4PositionManager)) continue;
    try {
      const event = decodeEventLog({ abi: positionManagerAbi, data: log.data, topics: log.topics });
      if (event.eventName === "Transfer" && sameAddress(event.args.from, zeroAddress) && sameAddress(event.args.to, wallet)) {
        console.log(`Done. Position id ${event.args.id} (Uniswap v4 position NFT).`);
        try {
          remember(wallet, event.args.id, market.address, which);
        } catch (error) {
          console.log(`Warning: could not record the position in ${RECORD} (${error.message}); \`lp list --token-id ${event.args.id}\` still shows it.`);
        }
        return;
      }
    } catch { /* not a Transfer */ }
  }
  console.log("Done.");
}

/** Reads one position and the market and pool it belongs to. */
async function readPosition(tokenIdText, hint) {
  if (!/^\d+$/.test(String(tokenIdText))) throw new UserError(`position id must be a number, got ${tokenIdText}`);
  const tokenId = BigInt(tokenIdText);
  let owner;
  try {
    owner = await publicClient.readContract({ address: ADDR.v4PositionManager, abi: positionManagerAbi, functionName: "ownerOf", args: [tokenId] });
  } catch (error) {
    if (!isContractFailure(error)) throw error;
    return { tokenId, closed: true };
  }
  const [[poolKey, info], liquidity] = await Promise.all([
    publicClient.readContract({ address: ADDR.v4PositionManager, abi: positionManagerAbi, functionName: "getPoolAndPositionInfo", args: [tokenId] }),
    publicClient.readContract({ address: ADDR.v4PositionManager, abi: positionManagerAbi, functionName: "getPositionLiquidity", args: [tokenId] }),
  ]);
  const { tickLower, tickUpper } = decodePositionInfo(info);
  // Outcome tokens are owned by their market; try each currency's owner until one market's pool matches.
  const candidates = hint?.market ? [hint.market] : [];
  for (const currency of [poolKey.currency0, poolKey.currency1]) {
    const owner = await publicClient.readContract({ address: currency, abi: erc20Abi, functionName: "owner" })
      .catch((error) => { if (isContractFailure(error)) return null; throw error; });
    if (owner && !sameAddress(owner, zeroAddress)) candidates.push(owner);
  }
  let market;
  let which;
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !isAddress(candidate)) continue;
    const read = await readMarket(getAddress(candidate)).catch((error) => { if (error instanceof UserError) return null; throw error; });
    if (!read?.pools) continue;
    which = ["yes", "no"].find((name) => sameAddress(read.pools[name].poolKey.currency0, poolKey.currency0)
      && sameAddress(read.pools[name].poolKey.currency1, poolKey.currency1) && sameAddress(read.pools[name].poolKey.hooks, poolKey.hooks)
      && read.pools[name].poolKey.fee === poolKey.fee && read.pools[name].poolKey.tickSpacing === poolKey.tickSpacing);
    if (which) { market = read; break; }
  }
  if (!market) throw new UserError(`Position ${tokenId} is not in a Trueo market pool.`);
  const pool = market.pools[which];
  const amounts = fromCurrencies(pool.layout, amountsForLiquidity(pool.sqrtPriceX96, sqrtPriceAtTick(tickLower), sqrtPriceAtTick(tickUpper), liquidity, false));
  return { tokenId, owner, poolKey, tickLower, tickUpper, liquidity, market, which, pool, amounts };
}

function positionLine(position) {
  if (position.closed) return `#${position.tokenId}: closed (burned)`;
  const { market, which, pool, tickLower, tickUpper } = position;
  const range = ticksToPriceRange(tickLower, tickUpper, pool.layout);
  const inRange = pool.tick >= Math.min(tickLower, tickUpper) && pool.tick < Math.max(tickLower, tickUpper);
  const value = Number(fmt(position.amounts.collateral, market.collateral.decimals, 8))
    + Number(fmt(position.amounts.outcome, market[which].decimals, 8)) * (pool.price ?? 0);
  return [
    `#${position.tokenId} ${which.toUpperCase()} pool of: ${market.question}`,
    `  market ${market.address}`,
    `  range ${range.min.toFixed(4)} to ${range.max.toFixed(4)}, price now ${pool.price?.toFixed(4)} (${inRange ? "in range" : "out of range"})`,
    `  holds about ${describeAmounts(market, which, position.amounts)} (about ${value.toFixed(2)} ${market.collateral.symbol}), fees not included`,
    position.liquidity === 0n ? "  liquidity 0 (empty; `lp remove` burns it)" : `  liquidity ${position.liquidity}`,
  ].join("\n");
}

/** lp list [--token-id N,...]: positions this tool opened for the wallet, plus any ids given. */
export async function lpList(args, flags) {
  const wallet = walletAddress(flags);
  const recorded = loadRecord()[wallet.toLowerCase()] ?? [];
  const extra = String(flags["token-id"] ?? args.join(","))
    .split(",").map((s) => s.trim()).filter(Boolean).map((tokenId) => ({ tokenId }));
  const rows = [...recorded, ...extra.filter((e) => !recorded.some((r) => r.tokenId === e.tokenId))];
  if (rows.length === 0) {
    console.log("No LP positions recorded for this wallet. Positions opened elsewhere can be shown with: lp list --token-id <id>");
    return;
  }
  for (const row of rows) {
    const position = await readPosition(row.tokenId, row);
    if (!position.closed && !sameAddress(position.owner, wallet)) { console.log(`#${row.tokenId}: owned by ${position.owner}, not this wallet`); continue; }
    console.log(positionLine(position));
  }
}

async function ownedPosition(tokenIdText, flags) {
  const wallet = actingWallet(flags);
  const hint = (loadRecord()[wallet.toLowerCase()] ?? []).find((row) => row.tokenId === String(tokenIdText));
  const position = await readPosition(tokenIdText, hint);
  if (position.closed) throw new UserError(`Position ${tokenIdText} is already closed.`);
  if (!sameAddress(position.owner, wallet)) throw new UserError(`Position ${tokenIdText} is owned by ${position.owner}, not ${wallet}.`);
  return { wallet, position };
}

function minimums(position, liquidity, slippage) {
  const { pool, tickLower, tickUpper } = position;
  const out = amountsForLiquidity(pool.sqrtPriceX96, sqrtPriceAtTick(tickLower), sqrtPriceAtTick(tickUpper), liquidity, false);
  const keep = keepBps(slippage);
  return { expected: fromCurrencies(pool.layout, out), min0: (out.amount0 * keep) / 10_000n, min1: (out.amount1 * keep) / 10_000n };
}

/** lp remove <id> [--percent 100]: 100% closes the position (and collects its fees); less takes out that share. */
export async function lpRemove(args, flags) {
  const { wallet, position } = await ownedPosition(args[0], flags);
  const percent = flags.percent === undefined ? 100 : Number(String(flags.percent).trim().replace(/%$/, ""));
  if (!(percent > 0 && percent <= 100)) throw new UserError("--percent must be above 0 and at most 100");
  const slippage = parsePercent(flags.slippage, 1);
  const liquidity = percent === 100 ? position.liquidity : (position.liquidity * BigInt(Math.round(percent * 100))) / 10_000n;
  const closing = percent === 100 || liquidity === position.liquidity; // 99.999% rounds to all of it: close instead
  if (percent < 100 && liquidity === 0n) throw new UserError(`${percent}% of position #${position.tokenId} is no liquidity${position.liquidity === 0n ? " (it is empty; `lp remove` without --percent burns it)" : "; use a larger --percent"}.`);
  const { expected, min0, min1 } = minimums(position, liquidity, slippage);
  console.log(positionLine(position));
  console.log(`Remove ${percent}%: about ${describeAmounts(position.market, position.which, expected)} back, plus fees earned`);
  const deadline = (await latestTimestamp()) + 600n;
  const data = closing
    ? modifyLiquidities([BURN_POSITION, TAKE_PAIR], [encode.burn(position.tokenId, min0, min1), encode.takePair(position.poolKey, wallet)], deadline)
    : modifyLiquidities([DECREASE_LIQUIDITY, TAKE_PAIR], [encode.decrease(position.tokenId, liquidity, min0, min1), encode.takePair(position.poolKey, wallet)], deadline);
  const steps = [{ label: closing ? `close position #${position.tokenId}` : `remove ${percent}% of position #${position.tokenId}`, to: ADDR.v4PositionManager, data }];
  if (await runSteps(steps, flags)) console.log("Done.");
}

/** lp collect <id>: take the fees a position has earned and leave its liquidity in place. */
export async function lpCollect(args, flags) {
  const { wallet, position } = await ownedPosition(args[0], flags);
  console.log(positionLine(position));
  const deadline = (await latestTimestamp()) + 600n;
  const steps = [{
    label: `collect fees of position #${position.tokenId}`, to: ADDR.v4PositionManager,
    data: modifyLiquidities([DECREASE_LIQUIDITY, TAKE_PAIR], [encode.decrease(position.tokenId, 0n, 0n, 0n), encode.takePair(position.poolKey, wallet)], deadline),
  }];
  if (await runSteps(steps, flags)) console.log("Done.");
}

/** lp increase <id> --collateral X --tokens Y: add more to an existing position, same range. */
export async function lpIncrease(args, flags) {
  const { wallet, position } = await ownedPosition(args[0], flags);
  const { market, which, pool } = position;
  await requireTradingOpen(market);
  if (flags.collateral === undefined && flags.tokens === undefined) throw new UserError("Give --collateral (TYD) and/or --tokens (outcome tokens) to add.");
  const collateralBudget = flags.collateral === undefined ? 0n : parseAmount(String(flags.collateral), market.collateral.decimals, "--collateral");
  const outcomeBudget = flags.tokens === undefined ? 0n : parseAmount(String(flags.tokens), market[which].decimals, "--tokens");
  const slippage = parsePercent(flags.slippage, 1);
  const plan = await planDeposit({ pool, tickLower: position.tickLower, tickUpper: position.tickUpper, outcomeBudget, collateralBudget, wallet, market, which, slippage });
  console.log(positionLine(position));
  console.log(`Increase: deposits about ${describeAmounts(market, which, plan.needed)}; at most ${describeAmounts(market, which, plan.max)}`);
  const deadline = (await latestTimestamp()) + 600n;
  const steps = [
    ...(await approvalsFor(market, which, plan.max, wallet)),
    {
      label: `add ${describeAmounts(market, which, plan.needed)} to position #${position.tokenId}`, to: ADDR.v4PositionManager,
      // CLOSE_CURRENCY settles what is owed or takes what is due, so fees earned so far never make the call fail.
      data: modifyLiquidities([INCREASE_LIQUIDITY, CLOSE_CURRENCY, CLOSE_CURRENCY], [
        encode.increase(position.tokenId, plan.liquidity, plan.maxCurrencies.amount0, plan.maxCurrencies.amount1),
        encode.close(position.poolKey.currency0), encode.close(position.poolKey.currency1),
      ], deadline),
    },
  ];
  if (await runSteps(steps, flags)) console.log("Done.");
}
