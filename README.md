# Trueo skill

A [Claude Code](https://claude.com/claude-code) skill, and a plain command line tool, for the basic actions on
[Trueo](https://trueo.com) prediction markets on Base: check balances and markets, buy and sell YES/NO, mint, burn and
redeem, propose markets, fund (graduate) proposals, and add, adjust or remove liquidity. It signs with your own
wallet key, on your own machine. It has no trading strategies; it does what you ask, one action at a time.

## Install

You need Node.js 18.17 or later.

As a Claude Code skill (personal skills live in `~/.claude/skills/`):

```bash
cp -r trueo-skill ~/.claude/skills/trueo
cd ~/.claude/skills/trueo
npm install
cp .env.example .env      # then put your key in .env
```

Then ask Claude things like "what's my Trueo balance", "buy 10 TYD of YES on <market link>", "propose a market on
...", "put 50 TYD of liquidity in the NO pool of <market> between 0.2 and 0.5". Claude shows you the plan first and
sends only when you say go.

As a command line tool, run the same commands yourself from the folder:

```bash
node scripts/trueo.mjs --help
```

## Settings

Read from the environment first, then `.env` in the skill folder, then `~/.trueo/.env`:

| Name | Meaning |
| --- | --- |
| `TRUEO_PRIVATE_KEY` | The key the tool signs with (64 hex characters, `0x` optional). |
| `BASE_RPC_URL` | Base mainnet RPC. Default `https://mainnet.base.org`, which rate-limits heavy use (for example `positions` across every market); set a private RPC or `https://base-rpc.publicnode.com` if reads fail with "HTTP request failed". |
| `TRUEO_WALLET` | Optional: a wallet to read when no key is set. |

The wallet needs a little ETH on Base for gas, and TYD (or USDC, which `tyd deposit` converts) for trading.

## Commands

Write commands print their plan and sign nothing; add `--send` to execute.

```text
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
```

Example session:

```bash
node scripts/trueo.mjs markets bitcoin
node scripts/trueo.mjs market https://trueo.com/en/market/0x...
node scripts/trueo.mjs buy 0x... yes 10            # shows the quote and the transactions
node scripts/trueo.mjs buy 0x... yes 10 --slippage 1 --send --min-out 32.02   # the command the plan prints: sends unless the price moved
```

## How it works

Everything is a direct call to Trueo's contracts on Base (chain id 8453); Trueo's public API
(`https://api.trueo.com`) is used only to list markets and proposals.

| Action | Contract call |
| --- | --- |
| buy / sell | Uniswap Universal Router `execute` with one `V4_SWAP` (exact input, single pool), through Permit2 |
| quote | Uniswap v4 Quoter `quoteExactInputSingle` |
| mint / burn / redeem | the market's `mint`, `burn`, `redeem`, `withdrawFromCanceledMarket` |
| propose | Launchpad factory `proposeCommunityTruthMarketV2` |
| graduate | Launchpad `deposit` with a one-time Permit2 signature transfer per side, smaller side first |
| liquidity | Uniswap v4 PositionManager `modifyLiquidities` (mint, increase, decrease, burn position) |
| USDC <-> TYD | TYD Yearn V3 vault `deposit` / `redeem` |

Addresses are in `scripts/lib/chain.mjs`. Each transaction is simulated before it is signed, and each approval is
for no more than that transaction can use.

## Tests

```bash
npm test
```

The tests cover the Uniswap tick and liquidity math, the swap encoding, option parsing, the graduate deposit order
and failed sends (against a local fake RPC); they need no network.
