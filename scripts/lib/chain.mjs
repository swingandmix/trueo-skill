// Addresses, ABIs, clients and transaction helpers shared by every command.
import { readFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError,
  ResourceNotFoundRpcError, RpcRequestError,
  createPublicClient, createWalletClient, encodeFunctionData, http, keccak256, parseAbi, formatUnits, parseUnits, getAddress, maxUint256,
} from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";

export const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const STATE_DIR = path.join(homedir(), ".trueo");

// ---------------------------------------------------------------------------
// Addresses on Base mainnet (chain id 8453)

export const ADDR = {
  marketManager: "0x61A98Bef11867c69489B91f340fE545eEfc695d7",
  launchpad: "0xeD3ebc2e17a0CC20D22Ff7b7d13488F187fD1af6",
  launchpadFactory: "0x9F04dE860cc8B77044682a2706F39B81739A5417",
  tyd: "0xb13CF163d916917d9cD6E836905cA5f12a1dEF4B", // TYD: a Yearn V3 vault whose asset is USDC
  usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  trueToken: "0x21CFCFc3d8F98fC728f48341D10Ad8283F6EB7AB",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  universalRouter: "0x6fF5693b99212Da76ad316178A184AB56D299b43",
  v4PositionManager: "0x7C5f5A4bBd8fD63184577525326123B519429bDc",
  v4StateView: "0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71",
  v4Quoter: "0x0d5e0F971ED27FBfF6c2837bf31316121532048D",
};

export const API = "https://api.trueo.com";
export const SITE = "https://trueo.com/en/market/";

export const MARKET_STATUS = [
  "Created", "OpenForResolution", "ResolutionProposed", "DisputeRaised",
  "SetByCouncil", "ResetByCouncil", "EscalatedDisputeRaised", "Finalized",
];
export const WINNING_POSITION = ["Unresolved", "YES", "NO", "CANCELED"];

// ---------------------------------------------------------------------------
// ABIs

export const erc20Abi = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function owner() view returns (address)",
]);

export const vaultAbi = parseAbi([
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function redeem(uint256 shares, address receiver, address owner, uint256 max_loss) returns (uint256)",
  "function previewDeposit(uint256 assets) view returns (uint256)",
  "function previewRedeem(uint256 shares) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
]);

export const marketAbi = parseAbi([
  "function marketQuestion() view returns (string)",
  "function marketSource() view returns (string)",
  "function additionalInfo() view returns (string)",
  "function getCurrentStatus() view returns (uint8)",
  "function winningPosition() view returns (uint256)",
  "function paused() view returns (bool)",
  "function endOfTrading() view returns (uint256)",
  "function paymentToken() view returns (address)",
  "function yesToken() view returns (address)",
  "function noToken() view returns (address)",
  "function getPoolKeys() view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) yesPoolKey, (address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) noPoolKey)",
  "function getPoolIds() view returns (bytes32 yesPoolId, bytes32 noPoolId)",
  "function getUserClaimableAmount(address account) view returns (uint256)",
  "function mint(uint256 paymentTokenAmount)",
  "function burn(uint256 amount)",
  "function redeem(uint256 amount)",
  "function withdrawFromCanceledMarket()",
]);

export const permit2Abi = parseAbi([
  "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
]);

export const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);

export const quoterAbi = parseAbi([
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

export const routerAbi = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
]);

export const positionManagerAbi = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 indexed id)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getPositionLiquidity(uint256 tokenId) view returns (uint128 liquidity)",
  "function getPoolAndPositionInfo(uint256 tokenId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, uint256 info)",
  "function modifyLiquidities(bytes unlockData, uint256 deadline) payable",
]);

export const launchpadAbi = parseAbi([
  "function deposit(uint256 proposalId, uint256 outcome, uint256 amount, ((address token, uint256 amount) permitted, uint256 nonce, uint256 deadline) permit, bytes signature)",
  "function proposalCreator(uint256 proposalId) view returns (address)",
  "function proposalPhase(uint256 proposalId) view returns (uint8)",
  "function proposalTotalDeposits(uint256 proposalId) view returns (uint256)",
  "function proposalDeposits(uint256 proposalId, address depositor, uint256 outcome) view returns (uint256)",
  "function proposalOutcomeDeposits(uint256 proposalId, uint256 outcome) view returns (uint256)",
  "function proposalMarket(uint256 proposalId) view returns (address)",
  "function paymentToken() view returns (address)",
  "event DepositToProposal(address indexed depositor, uint256 indexed proposalId, uint256 outcome, uint256 amount)",
  "event ProposalLaunched(uint256 indexed proposalId, address indexed market)",
]);

export const marketManagerAbi = parseAbi([
  "function isActiveMarket(address market) view returns (bool)", // true for every market Trueo registered, finalized ones too
]);

export const PROPOSAL_PHASES = ["Uninitialized", "Live", "Launched", "Distributed", "Failed", "ManualDistributionNeeded", "FundsWithdrawn"];

// ---------------------------------------------------------------------------
// Settings: environment first, then .env in the skill folder, then ~/.trueo/.env

function readEnvFile(file) {
  if (!existsSync(file)) return {};
  const values = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trim().startsWith("#")) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, "$2");
    if (value !== "") values[match[1]] = value; // a blank KEY= never hides a value set elsewhere
  }
  if (process.platform !== "win32" && values.TRUEO_PRIVATE_KEY && (statSync(file).mode & 0o077) !== 0) {
    console.error(`Warning: ${file} holds the wallet key and other users on this computer can read it. Fix with: chmod 600 "${file}"`);
  }
  return values;
}

const fileSettings = { ...readEnvFile(path.join(STATE_DIR, ".env")), ...readEnvFile(path.join(SKILL_DIR, ".env")) };

export function setting(name) {
  return process.env[name] || fileSettings[name] || undefined;
}

export const RPC_URL = setting("BASE_RPC_URL") ?? "https://mainnet.base.org";

export const publicClient = createPublicClient({ chain: base, transport: http(RPC_URL, { batch: true, retryCount: 3 }) });

let cachedAccount;
/** The signing account, from TRUEO_PRIVATE_KEY. Only commands that send or sign call this. */
export function account() {
  if (cachedAccount) return cachedAccount;
  let key = setting("TRUEO_PRIVATE_KEY");
  if (!key) throw new UserError("TRUEO_PRIVATE_KEY is not set. Put it in the environment, in .env in the skill folder, or in ~/.trueo/.env.");
  if (!key.startsWith("0x")) key = `0x${key}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new UserError("TRUEO_PRIVATE_KEY must be 64 hex characters (optionally starting with 0x).");
  cachedAccount = privateKeyToAccount(key);
  return cachedAccount;
}

/** The wallet to read: --wallet, then the key's address, then TRUEO_WALLET (only when no key is set). */
export function walletAddress(flags = {}) {
  if (flags.wallet !== undefined) return getAddress(flags.wallet);
  if (setting("TRUEO_PRIVATE_KEY")) return account().address;
  const value = setting("TRUEO_WALLET");
  if (value) return getAddress(value);
  return account().address; // throws: no key and no wallet
}

/**
 * The wallet a write command acts on. With --send it is always the signing key's own address, so balances,
 * approvals and recipients can never point at another wallet; a dry run may preview for --wallet.
 */
export function actingWallet(flags = {}) {
  if (!flags.send) return walletAddress(flags);
  const signer = account().address;
  if (flags.wallet !== undefined && !sameAddress(getAddress(flags.wallet), signer)) {
    throw new UserError(`--wallet ${flags.wallet} is not the signing key's wallet ${signer}; --send always acts on the key's own wallet.`);
  }
  return signer;
}

let cachedWallet;
export function walletClient() {
  cachedWallet ??= createWalletClient({ account: account(), chain: base, transport: http(RPC_URL, { retryCount: 3 }) });
  return cachedWallet;
}

// ---------------------------------------------------------------------------
// Errors and formatting

export class UserError extends Error {}

/** True when a contract call failed on chain (reverted, or no contract answered), not because the RPC failed. */
export function isContractFailure(error) {
  return error instanceof BaseError
    && Boolean(error.walk((e) => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError));
}

export function fmt(raw, decimals, maxFraction = 4) {
  const text = formatUnits(raw, decimals);
  const [whole, fraction = ""] = text.split(".");
  const trimmed = fraction.slice(0, maxFraction).replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : whole;
}

export function parseAmount(text, decimals, what = "amount") {
  if (typeof text !== "string" || !/^\d+(\.\d+)?$/.test(text)) throw new UserError(`${what} must be a plain number, got ${text}`);
  if ((text.split(".")[1]?.length ?? 0) > decimals) throw new UserError(`${what} has more than ${decimals} decimal places: ${text}`);
  const value = parseUnits(text, decimals);
  if (value <= 0n) throw new UserError(`${what} must be above zero`);
  return value;
}

/** A list length from --limit: a whole number of at least 1. */
export function parseLimit(text, fallback) {
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new UserError(`--limit must be a whole number of at least 1, got ${text}`);
  return value;
}

/** A time in milliseconds as ISO UTC text, or null when it is not a date JavaScript can show. */
export function isoTime(ms) {
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString().replace(".000Z", "Z") : null;
}

export function parsePercent(text, fallback) {
  if (text === undefined) return fallback;
  const cleaned = String(text).trim().replace(/%$/, "");
  const value = cleaned === "" ? NaN : Number(cleaned); // Number("") is 0, which would mean 0% slippage
  if (!Number.isFinite(value) || value < 0 || value >= 100) throw new UserError(`slippage must be a percent between 0 and 100, got ${text}`);
  return value;
}

/** Basis points kept after a percent slippage: 1% -> 9900. */
export function keepBps(percent) {
  return BigInt(Math.round((100 - percent) * 100));
}

export const tokenInfoCache = new Map();
export async function tokenInfo(token) {
  const key = token.toLowerCase();
  if (!tokenInfoCache.has(key)) {
    const [symbol, decimals] = await Promise.all([
      publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }).catch(() => "TOKEN"),
      publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    ]);
    tokenInfoCache.set(key, { address: getAddress(token), symbol, decimals: Number(decimals) });
  }
  return tokenInfoCache.get(key);
}

export function balanceOf(token, owner) {
  return publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
}

export function sameAddress(a, b) {
  return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
}

export async function latestTimestamp() {
  return (await publicClient.getBlock({ blockTag: "latest" })).timestamp;
}

// ---------------------------------------------------------------------------
// Sending

/**
 * A planned transaction: { label, to, data } (or { label, address, abi, functionName, args }).
 * Without --send nothing is signed; the plan is printed and the run stops.
 */
export async function send(input, nonce, minBlock) {
  const wallet = walletClient();
  const step = input.build ? { label: input.label, ...(await input.build()) } : input;
  // Checks the step and estimates its gas, both at `blockNumber` when given, so the estimate cannot hit an older node
  // than the check. Fee caps go into the estimate so a wallet that cannot pay for gas fails here, before signing.
  const check = async (blockNumber) => {
    const { maxFeePerGas, maxPriorityFeePerGas } = await publicClient.estimateFeesPerGas();
    const fees = { maxFeePerGas, maxPriorityFeePerGas };
    if (!step.data) {
      const call = { account: wallet.account, address: step.address, abi: step.abi, functionName: step.functionName, args: step.args };
      await publicClient.simulateContract({ ...call, blockNumber });
      const gas = await publicClient.estimateContractGas({ ...call, ...fees, blockNumber });
      return { to: step.address, data: encodeFunctionData(call), ...fees, nonce, gas };
    }
    const call = { account: wallet.account, to: step.to, data: step.data, value: step.value ?? 0n };
    await publicClient.call({ ...call, blockNumber }); // reverts here, before signing, if the call would fail
    const gas = await publicClient.estimateGas({ ...call, ...fees, blockNumber });
    return { to: call.to, data: call.data, value: call.value, ...fees, nonce, gas };
  };
  if (minBlock === undefined) return finish(wallet, step, await check(undefined));
  let request;
  // After a confirmed step, a load-balanced RPC can answer from a node that has not seen it yet (seen live: a fresh
  // approval looked missing and the swap check reverted). So the check runs at a block known to include the prior step:
  // a node that lacks that block fails without a revert and is retried; a revert at that block is a real refusal and is not.
  for (let attempt = 1; ; attempt++) {
    try {
      const latest = await publicClient.getBlockNumber({ cacheTime: 0 });
      if (latest < minBlock) throw new RpcBehind(`RPC is at block ${latest}, before block ${minBlock} of the previous step`);
      request = await check(latest);
      break;
    } catch (error) {
      if (!isRpcLag(error) || attempt >= 6) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  return finish(wallet, step, request); // outside the loop: a failed send is never retried
}

class RpcBehind extends Error {}

/**
 * True only when the node is behind: it lacks the block the check is pinned to. Everything else is not retried here:
 * a revert is a real refusal, bad arguments fail the same way every time, and the HTTP transport already retries
 * dropped requests itself.
 */
function isRpcLag(error) {
  if (error instanceof RpcBehind) return true;
  return error instanceof BaseError && Boolean(error.walk((e) => e instanceof ResourceNotFoundRpcError
    || (e instanceof RpcRequestError && /header not found|unknown block|block not found/i.test(e.details ?? ""))));
}

async function finish(wallet, step, request) {
  // Signed here, so the hash is known before anything is sent: an RPC can accept a transaction and lose the answer.
  const serializedTransaction = await wallet.account.signTransaction({ ...request, chainId: base.id, type: "eip1559" });
  const hash = keccak256(serializedTransaction);
  try {
    await wallet.sendRawTransaction({ serializedTransaction });
  } catch (error) {
    // Any error counts as "may be out": behind a load-balanced RPC even a refusal can follow an accepted send.
    throw new UserError(`${step.label} may have been sent as ${hash}, but the RPC did not confirm it (${error.shortMessage ?? error.message}). `
      + `Check it on https://basescan.org/tx/${hash} before running anything again.`);
  }
  console.log(`  sent ${step.label}: ${hash}`);
  let receipt;
  try {
    receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  } catch (error) {
    // The transaction is out: a rerun would send it again. Say so instead of a bare RPC error.
    throw new UserError(`${step.label} was sent as ${hash} but its confirmation could not be read (${error.shortMessage ?? error.message}). `
      + `Check it on https://basescan.org/tx/${hash} before running anything again.`);
  }
  if (receipt.status !== "success") throw new UserError(`${step.label} reverted in ${hash}`);
  console.log(`  confirmed in block ${receipt.blockNumber}`);
  return receipt;
}

/** Steps to let `spender` pull `amount` of `token` with a plain ERC-20 allowance. */
export async function erc20ApprovalSteps(token, owner, spender, amount, label) {
  const current = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
  if (current >= amount) return [];
  return [{ label: `approve ${label}`, address: token, abi: erc20Abi, functionName: "approve", args: [spender, amount] }];
}

/**
 * Steps to let `spender` (Universal Router or PositionManager) pull `amount` of `token` through Permit2:
 * an ERC-20 allowance to Permit2, then a Permit2 allowance to the spender that expires in one hour.
 */
export async function permit2ApprovalSteps(token, owner, spender, amount, label) {
  const steps = await erc20ApprovalSteps(token, owner, ADDR.permit2, amount, `${label} for Permit2`);
  const [allowed, expiration] = await publicClient.readContract({
    address: ADDR.permit2, abi: permit2Abi, functionName: "allowance", args: [owner, token, spender],
  });
  const now = await latestTimestamp();
  if (allowed < amount || BigInt(expiration) < now + 600n) { // must outlast the 600 s deadline of the transaction
    steps.push({
      label: `Permit2 allowance ${label}`, address: ADDR.permit2, abi: permit2Abi, functionName: "approve",
      args: [token, spender, amount, Number(now + 3600n)],
    });
  }
  return steps;
}

/** Prints the plan; with --send runs each step in order. Returns the last receipt, or null on a dry run. */
export async function runSteps(steps, flags) {
  console.log("Transactions:");
  steps.forEach((step, index) => console.log(`  ${index + 1}. ${step.label}`));
  if (!flags.send) {
    console.log("Dry run: nothing signed. Run again with --send to execute.");
    return null;
  }
  const confirmed = [];
  // Nonces are counted here, so a lagging RPC node cannot hand the next step a nonce that is already used.
  let nonce = await publicClient.getTransactionCount({ address: walletClient().account.address, blockTag: "pending" });
  try {
    for (const step of steps) {
      if (confirmed.length > 0) await waitForBlock(confirmed.at(-1).receipt.blockNumber);
      confirmed.push({ label: step.label, receipt: await send(step, nonce++, confirmed.at(-1)?.receipt.blockNumber) });
    }
  } catch (error) {
    if (confirmed.length > 0) {
      console.error(`Stopped at step ${confirmed.length + 1} of ${steps.length}. These steps are confirmed on chain and stay there:`);
      confirmed.forEach(({ label, receipt }, index) => console.error(`  ${index + 1}. ${label}: ${receipt.transactionHash}`));
      console.error("Run the command again without --send to see the plan from the new state.");
    }
    throw error;
  }
  const last = confirmed.at(-1)?.receipt ?? null;
  // The sends are done: a slow RPC here only risks stale figures printed next, so it warns and never fails the command.
  if (last) {
    await waitForBlock(last.blockNumber).catch((error) => console.error(
      `Warning: transaction ${last.transactionHash} is confirmed in block ${last.blockNumber}, but the RPC has not caught up yet `
      + `(${error.message}); figures printed next may be out of date.`));
  }
  return last;
}

/** Waits until the RPC serves the block a step confirmed in, so the next step reads its effects (an approval, a deposit). */
async function waitForBlock(blockNumber) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if ((await publicClient.getBlockNumber({ cacheTime: 0 })) >= blockNumber) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new UserError(`The RPC still does not show block ${blockNumber} after 30 seconds.`);
}

export { maxUint256, getAddress };
