---
name: trueo
description: Basic actions on Trueo prediction markets (trueo.com, Base) with the user's own wallet - check balances and markets, buy or sell YES/NO, mint, burn and redeem, propose markets, fund (graduate) proposals, and add, adjust or remove liquidity. Use when the user asks to do any of these on Trueo.
---

# Trueo

A command line tool in this folder signs Trueo transactions on Base with the user's own key. Run every command from
this folder:

```bash
node scripts/trueo.mjs <command> [arguments] [--send]
```

## Setup (once)

1. `npm install` in this folder (needs Node.js 18.17 or later).
2. The key: `TRUEO_PRIVATE_KEY` in the environment, or in `.env` in this folder, or in `~/.trueo/.env`
   (see `.env.example`). Never print the key, never put it on a command line, never commit it.
3. Optional: `BASE_RPC_URL` for a faster RPC than the public `https://mainnet.base.org`.
4. Check with `node scripts/trueo.mjs wallet`. The wallet needs a little ETH on Base for gas.

## How to run a request

- Read commands (`wallet`, `markets`, `market`, `positions`, `proposals`, `proposal`, `lp list`) can run any time.
- Write commands print a plan (amounts, quote, every transaction) and sign nothing. Show the user that plan in plain
  words. Once the user says go:
  - `buy` / `sell`: run the guarded command the plan prints last (`... --send --min-out <minimum>`, with the exact
    amount, never `all`). It quotes again and refuses to send if the new quote is below the minimum the user approved;
    then show the new plan and ask again. The swap's floor is the higher of that minimum and the new quote less slippage.
  - Every other write: run the same command again with `--send`. It re-reads the chain, prints fresh figures and sends
    straight away; it does not stop if they differ from the plan. Amounts the user gave are sent as given;
    `--collateral` and `--tokens` on `lp add` / `lp increase` are hard caps; `lp remove` sets its minimums from the
    price at send time; `graduate`'s opening odds include any deposits made since the plan.
  - If a send with several transactions stops partway, it lists the ones already confirmed (with their hashes). Those
    stay on chain (an approval, or one side of a `graduate`); tell the user, and run the command without `--send` to
    see the new state before anything else.
  - If a send says a transaction "may have been sent", look up the hash it gives on basescan.org and tell the user
    whether it went through before running anything again.
- A market can be given as its address or its trueo.com link; only markets registered with Trueo's market manager
  are accepted. Amounts are plain numbers in token units (`10` = 10 TYD).
- If the user holds USDC but no TYD, `tyd deposit <usdc>` converts it first (TYD is the collateral of Trueo markets).

## Commands

| Goal | Command |
| --- | --- |
| Balances | `wallet` |
| Find a market | `markets [text] [--all] [--limit 20]` |
| One market: prices, status, holdings | `market <address>` |
| Everything the wallet holds | `positions`, `lp list` |
| USDC to TYD / back | `tyd deposit <usdc>`, `tyd withdraw <tyd\|all>` |
| Buy YES or NO | `buy <market> <yes\|no> <tyd> [--slippage 1] [--min-out <n>]` |
| Sell YES or NO | `sell <market> <yes\|no> <tokens\|all> [--slippage 1] [--min-out <n>]` |
| TYD to a YES + NO pair | `mint <market> <tyd>` |
| YES + NO pair to TYD | `burn <market> <tokens\|all>` |
| Cash out a finalized market | `redeem <market>` |
| Propose a market | `propose --question "..." --source "..." --rules "..." --end 2027-03-31T23:59:00Z [--proposal-hours 24]` |
| Open proposals / one proposal | `proposals [--search text] [--mine]`, `proposal <id>` |
| Fund (graduate) a proposal | `graduate <id> --yes <tyd> --no <tyd>` |
| Add liquidity | `lp add <market> <yes\|no> [--collateral <tyd>] [--tokens <n>] [--min-price 0.01] [--max-price 0.99]` |
| Add to a position | `lp increase <id> [--collateral <tyd>] [--tokens <n>]` |
| Take some out | `lp remove <id> --percent 50` |
| Close a position | `lp remove <id>` |
| Collect fees only | `lp collect <id>` |

Add `--send` to any write command to execute it. `--wallet <address>` reads another wallet, or previews a write
command for it; with `--send` a write always acts on the key's own wallet. Unknown options, single-dash options and extra arguments
are refused.

## What the actions do

- **Prices** are in TYD per outcome token, between 0 and 1. A YES price of 0.62 means the market puts YES at 62%.
- **buy / sell** swap in the market's YES or NO Uniswap v4 pool through the Uniswap Universal Router. The quote comes
  from the Uniswap v4 quoter; `--slippage` (percent, default 1) sets the minimum the swap must return, and
  `--min-out` refuses to send when the quote is below the given amount (of YES/NO for a buy, TYD for a sell) and
  raises the minimum to that amount when it is higher.
- **mint** turns N TYD into N YES + N NO. **burn** turns N matched YES + NO back into N TYD (before the market is
  finalized). **redeem** pays 1 TYD per winning token after the market is Finalized; for a canceled market it pays
  0.5 TYD per YES or NO token.
- **propose** creates a community proposal with the same terms trueo.com uses: YES/NO outcomes, 200 TYD of deposits
  to launch, at most 99% on one side. `--rules` is the full resolution text. `--end` is when trading stops,
  written with a trailing `Z` for UTC (or an offset such as `+08:00`). `--proposal-hours` is how long the proposal
  stays open for deposits (default 24).
- **graduate** deposits TYD on a proposal's YES and NO sides. All deposits together, including earlier ones, set the
  new market's opening odds (on an empty proposal `--yes 120 --no 80` opens YES at 60%); the plan prints them. Once
  total deposits reach 200 TYD the proposal launches as a market. The smaller side is deposited first; a split whose smaller side alone would bring deposits to 200 TYD is refused,
  because the market would launch before the other side lands. Also refused: a proposal whose funding has closed, a
  deposit that would launch it with more than 99% on one side, and any deposit when the Trueo API does not answer
  (the launch minimum and funding close come only from it).
- **lp add** opens a Uniswap v4 position (an NFT in the user's wallet) in the YES or NO pool between two prices.
  Below the current price the range holds TYD, above it outcome tokens, across it both; give `--collateral`,
  `--tokens` or both. They are hard caps: the tool uses as much as the range and price allow without taking more
  (for a range across the price, the slippage room fits inside them). `lp list` shows positions this tool opened
  (and any others by `--token-id`), their range, whether the price is inside it, and what they hold.
- Approvals: each write sets only the allowance its transaction can use (to Permit2 and, through Permit2, to the
  router or position manager for one hour; to the market for mint, burn and redeem).

## Files

- `scripts/trueo.mjs`: the command line.
- `scripts/lib/`: options per command (`args.mjs`), chain setup and addresses (`chain.mjs`), market reads
  (`market.mjs`), trading, mint, burn, redeem (`trade.mjs`), liquidity (`lp.mjs`), proposals (`launchpad.mjs`),
  balances and lists (`wallet.mjs`), Uniswap math (`math.mjs`).
- `~/.trueo/lp-positions.json`: ids of positions opened with `lp add`, per wallet.
