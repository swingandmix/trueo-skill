import test from "node:test";
import assert from "node:assert/strict";
import { checkCommand, parseArgs } from "../scripts/lib/args.mjs";
import { checkLaunchRatio, depositOrder } from "../scripts/lib/launchpad.mjs";
import { UserError, parseAmount } from "../scripts/lib/chain.mjs";

test("--send=false and --send=0 do not send; other values and a separate true/false word are refused", () => {
  assert.equal(parseArgs(["buy", "--send=false"]).flags.send, false);
  assert.equal(parseArgs(["buy", "--send=0"]).flags.send, false);
  assert.equal(parseArgs(["buy", "--send=true"]).flags.send, true);
  assert.equal(parseArgs(["buy", "--send"]).flags.send, true);
  assert.throws(() => parseArgs(["buy", "--send=no"]), UserError);
  assert.throws(() => parseArgs(["buy", "--send=constructor"]), UserError);
  assert.throws(() => parseArgs(["buy", "x", "yes", "10", "--send", "false"]), UserError);
  assert.deepEqual(parseArgs(["lp", "remove", "--send", "1"]), { positionals: ["lp", "remove", "1"], flags: { send: true } });
  assert.deepEqual(parseArgs(["buy", "x", "yes", "--send", "0"]).flags, { send: true });
});

test("single-dash options are refused", () => {
  assert.throws(() => parseArgs(["lp", "remove", "123", "-p", "50"]), /two dashes/);
  assert.throws(() => parseArgs(["lp", "remove", "123", "-percent", "50"]), /got -percent/);
});

test("value options take the next argument or =value, and refuse a missing or empty value", () => {
  assert.deepEqual(parseArgs(["lp", "remove", "5", "--percent", "50", "--slippage=0.5"]),
    { positionals: ["lp", "remove", "5"], flags: { percent: "50", slippage: "0.5" } });
  assert.throws(() => parseArgs(["lp", "add", "x", "yes", "--max-price", "--send"]), /--max-price needs a value/);
  assert.throws(() => parseArgs(["propose", "--proposal-hours"]), /needs a value/);
  assert.throws(() => parseArgs(["buy", "--slippage="]), /needs a value/);
});

test("each command refuses options it does not take and keeps the documented ones", () => {
  assert.throws(() => checkCommand("lp remove", ["1"], { pct: "50" }), /does not take --pct/);
  assert.throws(() => checkCommand("buy", [], { slipage: "0.5" }), UserError);
  assert.doesNotThrow(() => checkCommand("lp add", ["m", "yes"], { collateral: "1", tokens: "1", "min-price": "0.1", "max-price": "0.2", slippage: "1", send: true }));
  assert.doesNotThrow(() => checkCommand("buy", ["m", "yes", "1"], { slippage: "1", "min-out": "2", send: true }));
  assert.doesNotThrow(() => checkCommand("markets", ["bitcoin", "dip"], { all: true, limit: "5", search: "btc" }));
  assert.doesNotThrow(() => checkCommand("proposals", [], { search: "x", mine: true, wallet: "0x" }));
  assert.doesNotThrow(() => checkCommand("graduate", ["1"], { yes: "1", no: "2", send: true }));
  assert.doesNotThrow(() => checkCommand("propose", [], { question: "q", source: "s", rules: "r", end: "e", "proposal-hours": "24" }));
  assert.doesNotThrow(() => checkCommand("lp list", ["1", "2"], { "token-id": "1,2" }));
});

test("extra arguments are refused", () => {
  assert.throws(() => checkCommand("lp remove", ["123", "50"], {}), /unexpected 50/);
  assert.throws(() => checkCommand("redeem", ["m", "10"], {}), UserError);
  assert.throws(() => checkCommand("buy", ["m", "yes", "1", "2"], {}), UserError);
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

test("graduate refuses a deposit that would launch with more than 99% on one side", () => {
  assert.throws(() => checkLaunchRatio({ yes: TYD(199), no: TYD(1) }, { yes: 0n, no: 0n }, TYD(200)), /99.50% on YES/);
  assert.throws(() => checkLaunchRatio({ yes: 0n, no: TYD(100) }, { yes: 0n, no: TYD(100) }, TYD(200)), /on NO/);
  assert.doesNotThrow(() => checkLaunchRatio({ yes: TYD(198), no: TYD(2) }, { yes: 0n, no: 0n }, TYD(200)));
  assert.doesNotThrow(() => checkLaunchRatio({ yes: TYD(100), no: 0n }, { yes: 0n, no: 0n }, TYD(200)), "does not launch");
});

test("amounts with more decimal places than the token has are refused, not rounded", () => {
  assert.equal(parseAmount("10.000001", 6), 10_000_001n);
  assert.throws(() => parseAmount("10.0000009", 6), /more than 6 decimal places/);
});
