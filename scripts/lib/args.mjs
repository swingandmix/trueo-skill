// Command line parsing: positionals plus --name value / --name=value / --flag options, checked per command.
import { UserError } from "./chain.mjs";

const BOOLEANS = new Set(["send", "all", "mine", "help"]);
const BOOLEAN_WORDS = { true: true, 1: true, false: false, 0: false };
const GLOBAL = ["send", "wallet", "help"];

/** Options each command accepts besides --send, --wallet and --help. */
export const COMMAND_FLAGS = {
  wallet: [], market: [], positions: [], proposal: [], tyd: [], mint: [], burn: [], redeem: [],
  markets: ["all", "limit", "search"],
  proposals: ["search", "mine", "limit"],
  buy: ["slippage"],
  sell: ["slippage"],
  propose: ["question", "source", "rules", "end", "proposal-hours"],
  graduate: ["yes", "no"],
  "lp add": ["collateral", "tokens", "min-price", "max-price", "slippage"],
  "lp increase": ["collateral", "tokens", "slippage"],
  "lp remove": ["percent", "slippage"],
  "lp collect": [],
  "lp list": ["token-id"],
};

export function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) { positionals.push(arg); continue; }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (BOOLEANS.has(name)) {
      const word = inline ?? argv[i + 1];
      const key = String(word).toLowerCase();
      const value = Object.hasOwn(BOOLEAN_WORDS, key) ? BOOLEAN_WORDS[key] : undefined;
      if (inline !== undefined && value === undefined) throw new UserError(`--${name} takes no value (or true/false), got ${inline}`);
      // "--send false" would otherwise leave "false" as a stray argument and still send.
      if (inline === undefined && value !== undefined) throw new UserError(`--${name} takes no value; write --${name} alone, or --${name}=${word}`);
      flags[name] = value ?? true;
    } else if (inline !== undefined) {
      if (inline === "") throw new UserError(`--${name} needs a value`);
      flags[name] = inline;
    } else {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) throw new UserError(`--${name} needs a value`);
      flags[name] = argv[++i];
    }
  }
  return { positionals, flags };
}

/** Rejects options the command does not take, so a typo never falls back to a default. */
export function checkFlags(command, flags) {
  const allowed = COMMAND_FLAGS[command];
  if (!allowed) return;
  for (const name of Object.keys(flags)) {
    if (!GLOBAL.includes(name) && !allowed.includes(name)) throw new UserError(`${command} does not take --${name}. Run with --help for the options.`);
  }
}
