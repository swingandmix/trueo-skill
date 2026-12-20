// Reading one market: text, status, tokens, its two pools and their prices.
import { getAddress, isAddress } from "viem";
import {
  ADDR, API, MARKET_STATUS, WINNING_POSITION, UserError, isContractFailure, isoTime, latestTimestamp, marketAbi, marketManagerAbi, stateViewAbi, publicClient, tokenInfo, sameAddress,
} from "./chain.mjs";
import { priceFromSqrtPriceX96 } from "./math.mjs";

export function marketAddress(text) {
  const match = typeof text === "string" ? /(?<![0-9a-fA-F])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/.exec(text) : null; // also accepts a trueo.com market link
  if (!match || !isAddress(match[0])) throw new UserError(`expected a market address or trueo.com market link, got ${text}`);
  return getAddress(match[0]);
}

export function side(text) {
  const value = String(text ?? "").toLowerCase();
  if (value !== "yes" && value !== "no") throw new UserError(`side must be yes or no, got ${text}`);
  return value;
}

/** Everything the commands need about a market, read at the latest block. */
export async function readMarket(address) {
  // Only markets Trueo's market manager registered: a look-alike contract could take the tokens sent to it.
  const registered = await publicClient.readContract({ address: ADDR.marketManager, abi: marketManagerAbi, functionName: "isActiveMarket", args: [address] });
  if (!registered) throw new UserError(`${address} is not a Trueo market (Trueo's market manager does not list it).`);
  const read = (functionName) => publicClient.readContract({ address, abi: marketAbi, functionName });
  let question, status, winning, endOfTrading, paused, collateral, yesToken, noToken;
  try {
    [question, status, winning, endOfTrading, paused, collateral, yesToken, noToken] = await Promise.all([
      read("marketQuestion"), read("getCurrentStatus"), read("winningPosition"), read("endOfTrading"),
      read("paused"), read("paymentToken"), read("yesToken"), read("noToken"),
    ]);
  } catch (error) {
    if (!isContractFailure(error)) throw error;
    throw new UserError(`${address} does not look like a Trueo market`);
  }
  const [collateralInfo, yesInfo, noInfo] = await Promise.all([tokenInfo(collateral), tokenInfo(yesToken), tokenInfo(noToken)]);
  const market = {
    address, question, statusCode: Number(status), status: MARKET_STATUS[Number(status)] ?? `unknown (${status})`,
    winning: WINNING_POSITION[Number(winning)] ?? `unknown (${winning})`, endOfTrading: Number(endOfTrading), paused,
    collateral: collateralInfo, yes: yesInfo, no: noInfo, pools: null,
  };
  try {
    const [[yesKey, noKey], [yesId, noId]] = await Promise.all([read("getPoolKeys"), read("getPoolIds")]);
    market.pools = {
      yes: await poolState(yesKey, yesId, yesInfo, collateralInfo),
      no: await poolState(noKey, noId, noInfo, collateralInfo),
    };
  } catch (error) {
    if (!isContractFailure(error)) throw error;
    // A V1 market (Uniswap v3 pools): mint, burn and redeem still work; trading and liquidity here need V2 (v4 pools).
  }
  return market;
}

async function poolState(key, poolId, outcome, collateral) {
  const poolKey = { currency0: key.currency0, currency1: key.currency1, fee: key.fee, tickSpacing: key.tickSpacing, hooks: key.hooks };
  const [[sqrtPriceX96, tick], liquidity] = await Promise.all([
    publicClient.readContract({ address: ADDR.v4StateView, abi: stateViewAbi, functionName: "getSlot0", args: [poolId] }),
    publicClient.readContract({ address: ADDR.v4StateView, abi: stateViewAbi, functionName: "getLiquidity", args: [poolId] }),
  ]);
  const layout = {
    outcomeIsCurrency0: sameAddress(poolKey.currency0, outcome.address),
    outcomeDecimals: outcome.decimals,
    collateralDecimals: collateral.decimals,
  };
  const price = sqrtPriceX96 > 0n ? priceFromSqrtPriceX96(sqrtPriceX96, layout) : null;
  return { poolKey, poolId, sqrtPriceX96, tick: Number(tick), liquidity, layout, price };
}

export function requirePools(market) {
  if (!market.pools) throw new UserError("This market has no Uniswap v4 pools (a V1 market); trade and provide liquidity for it on trueo.com.");
  return market.pools;
}

/** Refuses unless the market trades now, judged on the chain's clock (the one the contracts use). */
export async function requireTradingOpen(market) {
  if (market.statusCode !== 0) throw new UserError(`Trading is closed for this market (status ${market.status}).`);
  if (market.paused) throw new UserError("Trading is paused for this market.");
  if (Number(await latestTimestamp()) >= market.endOfTrading) throw new UserError("Trading has ended for this market.");
}

export function describeMarket(market) {
  const lines = [
    market.question,
    `  market ${market.address}`,
    `  status ${market.status}${market.winning !== "Unresolved" ? `, outcome ${market.winning}` : ""}${market.paused ? ", paused" : ""}`,
    `  trading ends ${isoTime(market.endOfTrading * 1000) ?? "unknown"}`,
    `  collateral ${market.collateral.symbol} ${market.collateral.address}`,
    `  YES token ${market.yes.address}, NO token ${market.no.address}`,
  ];
  if (market.pools) {
    const price = (pool) => (pool.price === null ? "no price" : pool.price.toFixed(4));
    lines.push(`  YES price ${price(market.pools.yes)} ${market.collateral.symbol}, NO price ${price(market.pools.no)} ${market.collateral.symbol}`);
  }
  lines.push(`  https://trueo.com/en/market/${market.address}`);
  return lines.join("\n");
}

/** GET from Trueo's public API. */
export async function api(pathAndQuery, init = {}) {
  const response = await fetch(`${API}${pathAndQuery}`, { ...init, headers: { Accept: "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30_000) });
  const body = await response.text();
  if (!response.ok) throw new UserError(`Trueo API ${pathAndQuery.split("?")[0]} answered HTTP ${response.status}: ${body.slice(0, 200)}`);
  return body ? JSON.parse(body) : null;
}

/** Every market Trueo's API lists on Base, oldest first. */
export async function listMarkets() {
  const pageSize = 200;
  const rows = [];
  for (let page = 0; page < 100; page++) {
    const batch = await api(`/market/base-mainnet?limit=${pageSize}&offset=${page * pageSize}&sortBy=block_number&order=ASC`);
    if (!Array.isArray(batch)) throw new UserError("Trueo API market list is not a list");
    rows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return rows;
}
