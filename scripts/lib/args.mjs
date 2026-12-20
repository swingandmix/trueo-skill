// Command line parsing: positionals plus --name value / --name=value / --flag options, checked per command.
import { UserError } from "./chain.mjs";

const BOOLEANS = new Set(["send", "all", "mine", "help"]);
const BOOLEAN_WORDS = { true: true, 1: true, false: false, 0: false };
const GLOBAL = ["send", "wallet", "help"];

/** Per command: the most arguments it takes (after the command, and after the lp action) and its options besides --send, --wallet and --help. */
export const COMMANDS = {
  wallet: { args: 0, flags: [] },
  market: { args: 1, flags: [] },
  positions: { args: 0, flags: [] },
  proposal: { args: 1, flags: [] },
  tyd: { args: 2, flags: [] },
  mint: { args: 2, flags: [] },
  burn: { args: 2, flags: [] },
  redeem: { args: 1, flags: [] },
  markets: { args: Infinity, flags: ["all", "limit", "search"] }, // the words are the search text
  proposals: { args: 0, flags: ["search", "mine", "limit"] },
  buy: { args: 3, flags: ["slippage", "min-out"] },
  sell: { args: 3, flags: ["slippage", "min-out"] },
  propose: { args: 0, flags: ["question", "source", "rules", "end", "proposal-hours"] },
  graduate: { args: 1, flags: ["yes", "no"] },
  "lp add": { args: 2, flags: ["collateral", "tokens", "min-price", "max-price", "slippage"] },
  "lp increase": { args: 1, flags: ["collateral", "tokens", "slippage"] },
  "lp remove": { args: 1, flags: ["percent", "slippage"] },
  "lp collect": { args: 1, flags: [] },
  "lp list": { args: Infinity, flags: ["token-id"] }, // the words are position ids
};

export function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("-") && !arg.startsWith("--")) throw new UserError(`Options start with two dashes; got ${arg}. Run with --help for the options.`);
    if (!arg.startsWith("--")) { positionals.push(arg); continue; }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (BOOLEANS.has(name)) {
      if (inline === undefined) {
        // "--send false" would otherwise leave "false" as a stray argument and still send.
        const next = argv[i + 1] ?? "";
        if (/^(true|false)$/i.test(next)) throw new UserError(`--${name} takes no value; write --${name} alone, or --${name}=${next}`);
        flags[name] = true;
      } else {
        const key = inline.toLowerCase();
        if (!Object.hasOwn(BOOLEAN_WORDS, key)) throw new UserError(`--${name} takes no value (or true/false), got ${inline}`);
        flags[name] = BOOLEAN_WORDS[key];
      }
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

/** Rejects options and extra arguments the command does not take, so a typo never falls back to a default. */
export function checkCommand(command, args, flags) {
  if (!Object.hasOwn(COMMANDS, command)) return;
  const spec = COMMANDS[command];
  for (const name of Object.keys(flags)) {
    if (!GLOBAL.includes(name) && !spec.flags.includes(name)) throw new UserError(`${command} does not take --${name}. Run with --help for the options.`);
  }
  if (args.length > spec.args) throw new UserError(`${command} takes at most ${spec.args} argument${spec.args === 1 ? "" : "s"}; unexpected ${args.slice(spec.args).join(" ")}`);
}
