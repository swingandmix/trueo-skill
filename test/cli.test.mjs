import test from "node:test";
import assert from "node:assert/strict";
import { checkFlags, parseArgs } from "../scripts/lib/args.mjs";
import { depositOrder } from "../scripts/lib/launchpad.mjs";
import { UserError } from "../scripts/lib/chain.mjs";

test("--send=false and --send=0 do not send; other values and a separate true/false word are refused", () => {
  assert.equal(parseArgs(["buy", "--send=false"]).flags.send, false);
  assert.equal(parseArgs(["buy", "--send=0"]).flags.send, false);
  assert.equal(parseArgs(["buy", "--send=true"]).flags.send, true);
  assert.equal(parseArgs(["buy", "--send"]).flags.send, true);
  assert.throws(() => parseArgs(["buy", "--send=no"]), UserError);
  assert.throws(() => parseArgs(["buy", "--send=constructor"]), UserError);
  assert.throws(() => parseArgs(["buy", "x", "yes", "10", "--send", "false"]), UserError);
});

test("value options take the next argument or =value, and refuse a missing or empty value", () => {
  assert.deepEqual(parseArgs(["lp", "remove", "5", "--percent", "50", "--slippage=0.5"]),
    { positionals: ["lp", "remove", "5"], flags: { percent: "50", slippage: "0.5" } });
  assert.throws(() => parseArgs(["lp", "add", "x", "yes", "--max-price", "--send"]), /--max-price needs a value/);
  assert.throws(() => parseArgs(["propose", "--proposal-hours"]), /needs a value/);
  assert.throws(() => parseArgs(["buy", "--slippage="]), /needs a value/);
});

test("each command refuses options it does not take and keeps the documented ones", () => {
  assert.throws(() => checkFlags("lp remove", { pct: "50" }), /does not take --pct/);
  assert.throws(() => checkFlags("buy", { slipage: "0.5" }), UserError);
  assert.doesNotThrow(() => checkFlags("lp add", { collateral: "1", tokens: "1", "min-price": "0.1", "max-price": "0.2", slippage: "1", send: true }));
  assert.doesNotThrow(() => checkFlags("markets", { all: true, limit: "5", search: "btc" }));
  assert.doesNotThrow(() => checkFlags("proposals", { search: "x", mine: true, wallet: "0x" }));
  assert.doesNotThrow(() => checkFlags("graduate", { yes: "1", no: "2", send: true }));
  assert.doesNotThrow(() => checkFlags("propose", { question: "q", source: "s", rules: "r", end: "e", "proposal-hours": "24" }));
  assert.doesNotThrow(() => checkFlags("lp list", { "token-id": "1,2" }));
});

const TYD = (n) => BigInt(n) * 1_000_000n;

test("graduate deposits the smaller side first", () => {
  assert.deepEqual(depositOrder({ yes: TYD(120), no: TYD(80) }, 0n, TYD(200), 6), ["no", "yes"]);
  assert.deepEqual(depositOrder({ yes: TYD(50), no: TYD(150) }, 0n, TYD(200), 6), ["yes", "no"]);
  assert.deepEqual(depositOrder({ yes: TYD(250), no: 0n }, 0n, TYD(200), 6), ["yes"]);
});

test("graduate refuses a split whose first deposit alone reaches the launch minimum", () => {
  assert.throws(() => depositOrder({ yes: TYD(200), no: TYD(200) }, 0n, TYD(200), 6), /would launch the proposal before the NO deposit/);
  assert.throws(() => depositOrder({ yes: TYD(120), no: TYD(80) }, TYD(120), TYD(200), 6), /Keep the smaller side under 80 TYD/);
  assert.throws(() => depositOrder({ yes: TYD(1), no: TYD(2) }, TYD(200), TYD(200), 6), /Deposit one side only/);
  assert.deepEqual(depositOrder({ yes: TYD(120), no: TYD(79) }, TYD(120), TYD(200), 6), ["no", "yes"]);
});
