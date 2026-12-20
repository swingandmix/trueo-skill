#!/usr/bin/env node
// Trueo command line: basic actions on Trueo prediction markets (Base mainnet).
// Every command that changes anything prints its plan and stops; add --send to sign and send.
import { RPC_URL, UserError } from "./lib/chain.mjs";
import { checkCommand, parseArgs } from "./lib/args.mjs";
import { burn, mint, redeem, showMarket, trade } from "./lib/trade.mjs";
import { lpAdd, lpCollect, lpIncrease, lpList, lpRemove } from "./lib/lp.mjs";
import { graduate, propose, proposal, proposals } from "./lib/launchpad.mjs";
import { markets, positions, tydCommand, wallet } from "./lib/wallet.mjs";

const HELP = `Trueo command line (Base mainnet)

Read
  wallet                                   ETH, USDC and TYD balances
  markets [text] [--all] [--limit 20]      markets on trueo.com (open ones, by liquidity)
  market <address|link>                    question, status, YES/NO prices, your holdings
  positions                                every market where you hold YES or NO tokens
  proposals [--search text] [--mine]       open proposals
  proposal <id>                            one proposal: terms, deposits, phase
  lp list [--token-id 1,2]                 your liquidity positions

Write (dry run unless --send)
  tyd deposit <usdc>                       USDC -> TYD
  tyd withdraw <tyd|all>                   TYD -> USDC
  buy <market> <yes|no> <tyd>              buy outcome tokens with TYD   [--slippage 1] [--min-out <n>]
  sell <market> <yes|no> <tokens|all>      sell outcome tokens for TYD   [--slippage 1] [--min-out <n>]
  mint <market> <tyd>                      TYD -> equal YES + NO tokens
  burn <market> <tokens|all>               matched YES + NO -> TYD
  redeem <market>                          winning tokens -> TYD after the market is finalized
  propose --question .. --source .. --rules .. --end 2027-03-31T23:59:00Z [--proposal-hours 24]
  graduate <proposal id> --yes <tyd> --no <tyd>
                                           deposit on a proposal; it launches at 200 TYD
  lp add <market> <yes|no> [--collateral <tyd>] [--tokens <n>] [--min-price 0.01] [--max-price 0.99]
  lp increase <id> [--collateral <tyd>] [--tokens <n>]
  lp remove <id> [--percent 100]           100 closes the position and collects its fees
  lp collect <id>                          collect fees, keep the liquidity

Options
  --send            sign and send (otherwise nothing is signed)
  --wallet <addr>   read another wallet, or preview a write for it; --send always uses the key's own wallet
`;

const COMMANDS = {
  wallet, markets, market: showMarket, positions, proposals, proposal,
  tyd: tydCommand,
  buy: (args, flags) => trade("buy", args, flags),
  sell: (args, flags) => trade("sell", args, flags),
  mint, burn, redeem, propose, graduate,
  lp: (args, flags) => {
    const [action, ...rest] = args;
    const actions = { add: lpAdd, list: lpList, remove: lpRemove, collect: lpCollect, increase: lpIncrease };
    const lp = Object.hasOwn(actions, action ?? "") ? actions[action] : null;
    if (!lp) throw new UserError("Use: lp add | lp list | lp increase | lp remove | lp collect");
    return lp(rest, flags);
  },
};

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const [command, ...args] = positionals;
  if (!command || flags.help || command === "help") { console.log(HELP); return; }
  if (command === "lp") checkCommand(`lp ${args[0]}`, args.slice(1), flags);
  else checkCommand(command, args, flags);
  const run = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : null;
  if (!run) throw new UserError(`Unknown command ${command}. Run with --help for the list.`);
  await run(args, flags);
}

main().catch((error) => {
  const text = error instanceof UserError
    ? error.message
    : `${error?.shortMessage ?? error?.message ?? error}${error?.details ? `\n${error.details}` : ""}`;
  // A private RPC URL can carry an API key; never print it (viem prints it normalized, e.g. with a trailing slash).
  const urls = [URL.canParse(RPC_URL) ? new URL(RPC_URL).href : RPC_URL, RPC_URL];
  console.error(`Error: ${urls.reduce((out, url) => out.split(url).join("<BASE_RPC_URL>"), text)}`);
  process.exit(1);
});
