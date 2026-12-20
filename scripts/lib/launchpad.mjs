// Propose new markets and fund (graduate) proposals on Trueo's Launchpad.
import { webcrypto } from "node:crypto";
import { decodeEventLog, parseAbi } from "viem";
import {
  ADDR, PROPOSAL_PHASES, UserError, actingWallet, balanceOf, isoTime, parseLimit, erc20ApprovalSteps, fmt, latestTimestamp, launchpadAbi, parseAmount,
  publicClient, runSteps, sameAddress, tokenInfo, walletAddress, walletClient,
} from "./chain.mjs";
import { api } from "./market.mjs";

const factoryAbi = parseAbi([
  "function proposeCommunityTruthMarketV2((uint8 proposalType, uint256 endOfProposal, uint256 minimumDeposit, uint256 maxRatioThreshold, (string question, string source, string additionalInfo, uint256 endOfTrading, address rewardToken, uint256 rewardAmount, string outcomeSymbolYes, string outcomeSymbolNo, uint24 fee, int24 tickSpacing) marketParams) spec) returns (uint256 proposalId)",
  "event ProposalCreated(uint256 proposalId, uint8 proposalType)",
]);

const OUTCOME = { yes: 1n, no: 2n };
const MAX_RATIO_BPS = 9900n; // at most 99% of a proposal's deposits on one side when it launches

function utc(seconds) {
  return isoTime(Number(seconds) * 1000) ?? "unknown";
}

function parseUtc(text) {
  // A date and time without Z or an offset would be read in this machine's time zone, not UTC.
  const time = /(Z|[+-]\d{2}:?\d{2})$/i.test(String(text ?? "")) ? Date.parse(text) : NaN;
  if (!text || !Number.isFinite(time)) throw new UserError(`--end must be a date and time ending in Z (UTC) or an offset, such as 2027-03-31T23:59:00Z, got ${text}`);
  return BigInt(Math.floor(time / 1000));
}

/**
 * propose --question "..." --source "..." --rules "..." --end 2027-03-31T23:59:00Z [--proposal-hours 24]
 * Same terms trueo.com uses for a community proposal: 200 TYD to launch, YES/NO, at most 99% on one side.
 */
export async function propose(args, flags) {
  if (flags.send || flags.wallet !== undefined) actingWallet(flags); // refuses a bad --wallet, or one not the key's with --send
  const question = flags.question;
  const source = flags.source;
  const rules = flags.rules;
  for (const [name, value] of [["--question", question], ["--source", source], ["--rules", rules]]) {
    if (typeof value !== "string" || !value.trim()) throw new UserError(`${name} is required`);
  }
  const endOfTrading = parseUtc(flags.end);
  const hours = flags["proposal-hours"] === undefined ? 24 : Number(flags["proposal-hours"]);
  if (!Number.isInteger(hours) || hours < 1) throw new UserError("--proposal-hours must be a whole number of hours");
  const now = await latestTimestamp();
  const endOfProposal = now + BigInt(hours) * 3600n;
  if (endOfTrading <= endOfProposal + 300n) {
    throw new UserError(`Trading must end at least 5 minutes after the proposal window closes (${utc(endOfProposal)}).`);
  }
  const spec = {
    proposalType: 1,
    endOfProposal,
    minimumDeposit: 200_000_000n,
    maxRatioThreshold: MAX_RATIO_BPS,
    marketParams: {
      question, source, additionalInfo: rules, endOfTrading,
      rewardToken: ADDR.trueToken, rewardAmount: 0n, outcomeSymbolYes: "Yes", outcomeSymbolNo: "No", fee: 1, tickSpacing: 60,
    },
  };
  console.log("Proposal");
  console.log(`  question: ${question}`);
  console.log(`  source: ${source}`);
  console.log(`  rules: ${rules}`);
  console.log(`  trading ends ${utc(endOfTrading)}; proposal open for funding until ${utc(endOfProposal)}`);
  console.log("  launches as a market once it holds 200 TYD of deposits");
  const steps = [{ label: "create proposal", address: ADDR.launchpadFactory, abi: factoryAbi, functionName: "proposeCommunityTruthMarketV2", args: [spec] }];
  const receipt = await runSteps(steps, flags);
  if (!receipt) return;
  for (const log of receipt.logs) {
    if (!sameAddress(log.address, ADDR.launchpadFactory)) continue;
    try {
      const event = decodeEventLog({ abi: factoryAbi, data: log.data, topics: log.topics });
      if (event.eventName === "ProposalCreated") { console.log(`Done. Proposal id ${event.args.proposalId}.`); return; }
    } catch { /* another factory event */ }
  }
  console.log("Done.");
}

async function readProposalChain(id, wallet) {
  const read = (functionName, args) => publicClient.readContract({ address: ADDR.launchpad, abi: launchpadAbi, functionName, args });
  const [phase, total, market, yes, no, totalYes, totalNo] = await Promise.all([
    read("proposalPhase", [id]), read("proposalTotalDeposits", [id]), read("proposalMarket", [id]),
    wallet ? read("proposalDeposits", [id, wallet, OUTCOME.yes]) : 0n,
    wallet ? read("proposalDeposits", [id, wallet, OUTCOME.no]) : 0n,
    read("proposalOutcomeDeposits", [id, OUTCOME.yes]), read("proposalOutcomeDeposits", [id, OUTCOME.no]),
  ]);
  return { phase: Number(phase), phaseName: PROPOSAL_PHASES[Number(phase)] ?? `unknown (${phase})`, total, market, yes, no, totalYes, totalNo };
}

function proposalId(text) {
  if (!/^\d+$/.test(String(text ?? ""))) throw new UserError(`proposal id must be a number, got ${text}`);
  return BigInt(text);
}

function optionalWallet(flags) {
  if (flags.wallet !== undefined) return walletAddress(flags); // a bad --wallet is an error, not silence
  try { return walletAddress(flags); } catch { return null; }
}

/** proposals [--mine] [--limit 20]: open proposals, newest first. */
export async function proposals(args, flags) {
  const limit = parseLimit(flags.limit, 20);
  const mine = flags.mine ? `&creatorAddress=${walletAddress(flags).toLowerCase()}` : "";
  const rows = [];
  for (let offset = 0; offset < 10_000; offset += 100) {
    const page = await api(`/proposals?status=0&offset=${offset}&limit=100${mine}`);
    if (!Array.isArray(page)) throw new UserError("Trueo API proposal list is not a list");
    rows.push(...page);
    if (page.length < 100) break;
  }
  const search = flags.search ? String(flags.search).toLowerCase() : null;
  // The API's status=0 still lists proposals whose funding window has closed; keep only those still open.
  const now = Math.floor(Date.now() / 1000);
  const open = rows.filter((row) => Number(row.endTime) > now); // endTime: funding close, unix seconds
  const shown = open
    .filter((row) => !search || String(row.question ?? "").toLowerCase().includes(search))
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, limit);
  if (shown.length === 0) { console.log("No open proposals found."); return; }
  for (const row of shown) {
    const score = typeof row.evaluationScore === "number" || typeof row.evaluationScore === "string" ? `, AI score ${row.evaluationScore}` : "";
    console.log(`#${row.id} ${row.question}`);
    console.log(`  funding closes ${utc(row.endTime)}, trading ends ${utc(row.endOfTrading)}${score}`);
  }
  console.log(`${shown.length} of ${open.length} open proposals shown.`);
}

/** proposal <id>: its terms, phase, deposits and (when launched) market. */
export async function proposal(args, flags) {
  const id = proposalId(args[0]);
  const wallet = optionalWallet(flags);
  const [row, chain] = await Promise.all([api(`/proposals/${id}`).catch(() => null), readProposalChain(id, wallet)]);
  const tyd = await tokenInfo(ADDR.tyd);
  if (row) {
    console.log(`#${id} ${row.question}`);
    console.log(`  source: ${row.source}`);
    console.log(`  rules: ${row.additionalInfo}`);
    console.log(`  funding closes ${utc(row.endTime)}, trading ends ${utc(row.endOfTrading)}`);
    if (row.evaluationScore !== undefined && row.evaluationScore !== null) console.log(`  AI score ${row.evaluationScore}`);
  } else {
    console.log(`#${id}`);
  }
  const needed = apiMinimum(row) !== null ? `of ${fmt(apiMinimum(row), tyd.decimals)} TYD needed to launch` : "TYD (launch minimum unknown: the Trueo API did not answer)";
  console.log(`  phase ${chain.phaseName}; deposits ${fmt(chain.total, tyd.decimals)} ${needed}`
    + (chain.total > 0n ? ` (YES ${fmt(chain.totalYes, tyd.decimals)}, NO ${fmt(chain.totalNo, tyd.decimals)})` : ""));
  if (wallet) console.log(`  wallet ${wallet} deposited YES ${fmt(chain.yes, tyd.decimals)}, NO ${fmt(chain.no, tyd.decimals)} TYD`);
  if (!sameAddress(chain.market, "0x0000000000000000000000000000000000000000")) console.log(`  launched market ${chain.market} https://trueo.com/en/market/${chain.market}`);
}

/**
 * The order to deposit the sides in: the smaller first, so the proposal cannot launch (at the wrong odds, with the
 * second deposit then failing) before both sides land. Refuses a split whose first deposit alone reaches the minimum.
 */
export function depositOrder(amounts, depositedBefore, minimum, decimals) {
  const sides = ["yes", "no"].filter((which) => amounts[which] > 0n);
  if (sides.length < 2) return sides;
  if (amounts.no < amounts.yes) sides.reverse();
  const [first, second] = sides;
  if (depositedBefore + amounts[first] >= minimum) {
    const room = minimum > depositedBefore ? minimum - depositedBefore : 0n;
    throw new UserError(`Depositing ${fmt(amounts[first], decimals)} TYD on ${first.toUpperCase()} would launch the proposal `
      + `before the ${second.toUpperCase()} deposit lands (it holds ${fmt(depositedBefore, decimals)} of ${fmt(minimum, decimals)} TYD). `
      + (room > 0n ? `Keep the smaller side under ${fmt(room, decimals)} TYD, or deposit one side only.` : "Deposit one side only."));
  }
  return sides;
}

/** Refuses a deposit that would launch the proposal with more than 99% on one side (the launch would fail). */
export function checkLaunchRatio(amounts, before, minimum) {
  const yes = before.yes + amounts.yes;
  const no = before.no + amounts.no;
  const after = yes + no;
  if (after < minimum) return;
  const [larger, name] = yes >= no ? [yes, "YES"] : [no, "NO"];
  if (larger * 10_000n > MAX_RATIO_BPS * after) {
    throw new UserError(`At launch the proposal would hold ${(Number((larger * 10_000n) / after) / 100).toFixed(2)}% on ${name}; `
      + "it can launch with at most 99% on one side. Put more on the other side.");
  }
}

/**
 * graduate <id> --yes X --no Y: deposit TYD on each side of a proposal. The deposits set the new market's opening
 * odds (YES share = yes / (yes + no)); once the proposal holds its minimum (200 TYD) it launches as a market.
 */
/** The API's launch minimum in TYD base units, or null when it is missing or not a positive whole number. */
function apiMinimum(row) {
  const text = String(row?.minimumDeposit ?? "");
  return /^\d+$/.test(text) && BigInt(text) > 0n ? BigInt(text) : null;
}

/** The API's funding close in unix seconds, or null when it is missing or not a positive number. */
function apiEndTime(row) {
  const value = row?.endTime === null || row?.endTime === "" ? NaN : Number(row?.endTime);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export async function graduate(args, flags) {
  const id = proposalId(args[0]);
  const wallet = actingWallet(flags);
  const tyd = await tokenInfo(ADDR.tyd);
  const amounts = {
    yes: flags.yes === undefined ? 0n : parseAmount(String(flags.yes), tyd.decimals, "--yes"),
    no: flags.no === undefined ? 0n : parseAmount(String(flags.no), tyd.decimals, "--no"),
  };
  const total = amounts.yes + amounts.no;
  if (total === 0n) throw new UserError("Give --yes and/or --no TYD amounts to deposit.");
  const [row, chain, held] = await Promise.all([api(`/proposals/${id}`).catch(() => null), readProposalChain(id, wallet), balanceOf(ADDR.tyd, wallet)]);
  if (!sameAddress(chain.market, "0x0000000000000000000000000000000000000000")) throw new UserError(`Proposal ${id} already launched as market ${chain.market}.`);
  if (chain.phaseName !== "Live") throw new UserError(`Proposal ${id} is ${chain.phaseName}, not open for deposits.`);
  // The Launchpad does not expose a proposal's minimum or funding close on chain; only the API row has them.
  if (apiMinimum(row) === null || apiEndTime(row) === null) {
    throw new UserError(`Could not read proposal ${id}'s launch minimum and funding close from the Trueo API, so the deposit cannot be checked. Try again later.`);
  }
  if (apiEndTime(row) <= Number(await latestTimestamp())) throw new UserError(`Proposal ${id}'s funding closed at ${utc(row.endTime)}.`);
  if (held < total) throw new UserError(`The wallet holds ${fmt(held, tyd.decimals)} TYD, less than ${fmt(total, tyd.decimals)}.`);
  const minimum = apiMinimum(row);
  const order = depositOrder(amounts, chain.total, minimum, tyd.decimals);
  checkLaunchRatio(amounts, { yes: chain.totalYes, no: chain.totalNo }, minimum);
  console.log(`#${id} ${row.question}`);
  console.log(`Deposit YES ${fmt(amounts.yes, tyd.decimals)} + NO ${fmt(amounts.no, tyd.decimals)} TYD`);
  if (chain.total > 0n) console.log(`  the proposal already holds YES ${fmt(chain.totalYes, tyd.decimals)} + NO ${fmt(chain.totalNo, tyd.decimals)} TYD`);
  const [afterYes, afterNo] = [chain.totalYes + amounts.yes, chain.totalNo + amounts.no];
  console.log(`  YES odds with all deposits: ${(Number((afterYes * 10_000n) / (afterYes + afterNo)) / 100).toFixed(2)}%`);
  const after = chain.total + total;
  console.log(after >= minimum
    ? `  brings deposits to ${fmt(after, tyd.decimals)} TYD: the proposal launches as a market`
    : `  brings deposits to ${fmt(after, tyd.decimals)} of ${fmt(minimum, tyd.decimals)} TYD needed to launch`);

  const steps = [...(await erc20ApprovalSteps(ADDR.tyd, wallet, ADDR.permit2, total, "TYD for Permit2"))];
  const approvalFirst = steps.length > 0;
  for (const [index, which] of order.entries()) {
    const amount = amounts[which];
    steps.push({
      label: `deposit ${fmt(amount, tyd.decimals)} TYD on ${which.toUpperCase()}`,
      // Signed just before sending: a one-time Permit2 transfer of exactly this amount to the Launchpad, valid 10 minutes.
      build: async () => {
        if (index === 0 && order.length === 2 && approvalFirst) {
          // Others may have deposited while the approval confirmed: check the split again before the first deposit.
          const fresh = await readProposalChain(id, null);
          depositOrder(amounts, fresh.total, minimum, tyd.decimals);
          checkLaunchRatio(amounts, { yes: fresh.totalYes, no: fresh.totalNo }, minimum);
        }
        const permit = {
          permitted: { token: ADDR.tyd, amount },
          nonce: webcrypto.getRandomValues(new BigUint64Array(1))[0],
          deadline: (await latestTimestamp()) + 600n,
        };
        const signature = await walletClient().signTypedData({
          domain: { name: "Permit2", chainId: 8453, verifyingContract: ADDR.permit2 },
          types: {
            PermitTransferFrom: [
              { name: "permitted", type: "TokenPermissions" }, { name: "spender", type: "address" },
              { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
            ],
            TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
          },
          primaryType: "PermitTransferFrom",
          message: { permitted: permit.permitted, spender: ADDR.launchpad, nonce: permit.nonce, deadline: permit.deadline },
        });
        return { address: ADDR.launchpad, abi: launchpadAbi, functionName: "deposit", args: [id, OUTCOME[which], amount, permit, signature] };
      },
    });
  }
  const receipt = await runSteps(steps, flags);
  if (!receipt) return;
  const now = await readProposalChain(id, wallet);
  if (!sameAddress(now.market, "0x0000000000000000000000000000000000000000")) {
    console.log(`Done. Proposal ${id} launched: market ${now.market} https://trueo.com/en/market/${now.market}`);
  } else {
    console.log(`Done. Proposal ${id} now holds ${fmt(now.total, tyd.decimals)} TYD (phase ${now.phaseName}).`);
  }
}
