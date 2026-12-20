// Wallet balances, USDC <-> TYD, the market list and the wallet's outcome-token holdings.
import { formatEther } from "viem";
import {
  ADDR, MARKET_STATUS, UserError, balanceOf, erc20Abi, erc20ApprovalSteps, fmt, marketAbi, parseAmount, publicClient,
  runSteps, tokenInfo, vaultAbi, walletAddress,
} from "./chain.mjs";
import { listMarkets } from "./market.mjs";

/** wallet: address, ETH for gas, USDC and TYD. */
export async function wallet(args, flags) {
  const address = walletAddress(flags);
  const [eth, usdc, tyd, usdcInfo, tydInfo] = await Promise.all([
    publicClient.getBalance({ address }), balanceOf(ADDR.usdc, address), balanceOf(ADDR.tyd, address),
    tokenInfo(ADDR.usdc), tokenInfo(ADDR.tyd),
  ]);
  const tydInUsdc = tyd > 0n ? await publicClient.readContract({ address: ADDR.tyd, abi: vaultAbi, functionName: "convertToAssets", args: [tyd] }) : 0n;
  console.log(`Wallet ${address} on Base`);
  console.log(`  ETH  ${Number(formatEther(eth)).toFixed(6)} (gas)`);
  console.log(`  USDC ${fmt(usdc, usdcInfo.decimals, 2)}`);
  console.log(`  TYD  ${fmt(tyd, tydInfo.decimals, 2)} (worth ${fmt(tydInUsdc, usdcInfo.decimals, 2)} USDC)`);
}

/** tyd deposit <usdc> | tyd withdraw <tyd|all>: TYD is a Yearn V3 vault over USDC. */
export async function tydCommand(args, flags) {
  const [action, amountArg] = args;
  const address = walletAddress(flags);
  const [usdcInfo, tydInfo] = await Promise.all([tokenInfo(ADDR.usdc), tokenInfo(ADDR.tyd)]);
  if (action === "deposit") {
    const amount = parseAmount(amountArg, usdcInfo.decimals, "USDC amount");
    const held = await balanceOf(ADDR.usdc, address);
    if (held < amount) throw new UserError(`The wallet holds ${fmt(held, usdcInfo.decimals)} USDC, less than ${amountArg}.`);
    const shares = await publicClient.readContract({ address: ADDR.tyd, abi: vaultAbi, functionName: "previewDeposit", args: [amount] });
    console.log(`Deposit ${fmt(amount, usdcInfo.decimals)} USDC -> about ${fmt(shares, tydInfo.decimals)} TYD`);
    const steps = [
      ...(await erc20ApprovalSteps(ADDR.usdc, address, ADDR.tyd, amount, "USDC to the TYD vault")),
      { label: `deposit ${fmt(amount, usdcInfo.decimals)} USDC`, address: ADDR.tyd, abi: vaultAbi, functionName: "deposit", args: [amount, address] },
    ];
    if (await runSteps(steps, flags)) console.log(`Done. Wallet holds ${fmt(await balanceOf(ADDR.tyd, address), tydInfo.decimals)} TYD.`);
    return;
  }
  if (action === "withdraw") {
    const held = await balanceOf(ADDR.tyd, address);
    const shares = amountArg === "all" ? held : parseAmount(amountArg, tydInfo.decimals, "TYD amount");
    if (shares === 0n || held < shares) throw new UserError(`The wallet holds ${fmt(held, tydInfo.decimals)} TYD.`);
    const assets = await publicClient.readContract({ address: ADDR.tyd, abi: vaultAbi, functionName: "previewRedeem", args: [shares] });
    console.log(`Withdraw ${fmt(shares, tydInfo.decimals)} TYD -> about ${fmt(assets, usdcInfo.decimals)} USDC`);
    const steps = [{ label: `redeem ${fmt(shares, tydInfo.decimals)} TYD`, address: ADDR.tyd, abi: vaultAbi, functionName: "redeem", args: [shares, address, address, 1n] }];
    if (await runSteps(steps, flags)) console.log(`Done. Wallet holds ${fmt(await balanceOf(ADDR.usdc, address), usdcInfo.decimals)} USDC.`);
    return;
  }
  throw new UserError("Use: tyd deposit <usdc amount> | tyd withdraw <tyd amount|all>");
}

/** markets [--search text] [--all] [--limit 20]: markets listed on trueo.com, trading ones first by liquidity. */
export async function markets(args, flags) {
  const rows = await listMarkets();
  const now = Date.now();
  const search = flags.search ? String(flags.search).toLowerCase() : (args[0] ? args.join(" ").toLowerCase() : null);
  const limit = Number(flags.limit ?? 20);
  const endMs = (row) => (Number(row.endOfTrading) > 1e12 ? Number(row.endOfTrading) : Number(row.endOfTrading) * 1000);
  const shown = rows
    .filter((row) => flags.all || endMs(row) > now)
    .filter((row) => !search || String(row.question ?? "").toLowerCase().includes(search))
    .sort((a, b) => Number(b.tvl ?? 0) - Number(a.tvl ?? 0))
    .slice(0, limit);
  if (shown.length === 0) { console.log("No markets found."); return; }
  for (const row of shown) {
    console.log(`${row.question}`);
    console.log(`  ${row.address}  trading ends ${new Date(endMs(row)).toISOString().slice(0, 16).replace("T", " ")} UTC`
      + `${row.tvl !== undefined ? `, TVL ${Number(row.tvl).toFixed(0)}` : ""}`);
  }
  console.log(`${shown.length} shown.`);
}

/** positions: every market where the wallet holds YES or NO tokens. */
export async function positions(args, flags) {
  const address = walletAddress(flags);
  const rows = await listMarkets();
  const marketsList = rows.map((row) => row.address);
  const chunk = 300;
  const found = [];
  const DUST = 10n ** 16n; // 0.01 of an 18-decimal outcome token
  let dust = 0;
  for (let start = 0; start < marketsList.length; start += chunk) {
    const slice = marketsList.slice(start, start + chunk);
    const tokens = await publicClient.multicall({
      allowFailure: true,
      contracts: slice.flatMap((market) => [
        { address: market, abi: marketAbi, functionName: "yesToken" },
        { address: market, abi: marketAbi, functionName: "noToken" },
      ]),
    });
    const balances = await publicClient.multicall({
      allowFailure: true,
      contracts: slice.flatMap((_, i) => [tokens[2 * i], tokens[2 * i + 1]].map((token) => (token.status === "success"
        ? { address: token.result, abi: erc20Abi, functionName: "balanceOf", args: [address] }
        : { address: ADDR.usdc, abi: erc20Abi, functionName: "balanceOf", args: ["0x0000000000000000000000000000000000000000"] }))),
    });
    slice.forEach((market, i) => {
      const yes = tokens[2 * i].status === "success" && balances[2 * i].status === "success" ? balances[2 * i].result : 0n;
      const no = tokens[2 * i + 1].status === "success" && balances[2 * i + 1].status === "success" ? balances[2 * i + 1].result : 0n;
      // Hide dust: under 0.01 of a token on both sides prints as "YES 0, NO 0".
      if (yes >= DUST || no >= DUST) found.push({ market, yes, no, row: rows[start + i] });
      else if (yes > 0n || no > 0n) dust += 1;
    });
  }
  const dustNote = dust > 0 ? ` (${dust} market${dust === 1 ? "" : "s"} with under 0.01 tokens hidden)` : "";
  if (found.length === 0) { console.log(`No outcome tokens held by ${address}${dustNote}.`); return; }
  const details = await publicClient.multicall({
    allowFailure: true,
    contracts: found.flatMap(({ market }) => [
      { address: market, abi: marketAbi, functionName: "getCurrentStatus" },
      { address: market, abi: marketAbi, functionName: "winningPosition" },
    ]),
  });
  console.log(`Outcome tokens held by ${address}${dustNote}:`);
  for (const [i, { market, yes, no, row }] of found.entries()) {
    const status = details[2 * i].status === "success" ? MARKET_STATUS[Number(details[2 * i].result)] : "unknown";
    const winning = details[2 * i + 1].status === "success" ? ["", "YES", "NO", "CANCELED"][Number(details[2 * i + 1].result)] : "";
    console.log(`${row.question}`);
    console.log(`  ${market}  YES ${fmt(yes, 18, 2)}, NO ${fmt(no, 18, 2)}  (${status}${winning ? `, outcome ${winning}` : ""})`);
  }
  console.log("Run `market <address>` for prices; `redeem <address>` once a market is Finalized.");
}
