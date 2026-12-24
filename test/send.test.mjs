// Sends against a local fake RPC: nothing here reaches a real network.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { keccak256, parseTransaction } from "viem";

const HASH = `0x${"1".repeat(64)}`;
const TARGET = "0x2222222222222222222222222222222222222222";
const sent = [];
let onSend; // "ok", "drop" (accepts, then closes the connection) or "refuse" (answers with an error)

function answer({ id, method, params }) {
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "eth_chainId": return ok("0x2105");
    case "eth_getTransactionCount": return ok("0x7");
    case "eth_maxPriorityFeePerGas": return ok("0x1");
    case "eth_getBlockByNumber": return ok({ number: "0x64", baseFeePerGas: "0x10", timestamp: "0x1", transactions: [], hash: HASH });
    case "eth_estimateGas": return ok("0x5208");
    case "eth_call": return ok(`0x${"0".repeat(63)}1`);
    case "eth_sendRawTransaction":
      sent.push(params[0]);
      return onSend === "refuse" ? { jsonrpc: "2.0", id, error: { code: -32000, message: "nonce too low" } } : ok(keccak256(params[0]));
    case "eth_getTransactionReceipt": return ok({
      status: "0x1", blockNumber: "0x64", blockHash: HASH, transactionHash: params[0], transactionIndex: "0x0", logs: [],
      gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1", type: "0x2",
    });
    case "eth_blockNumber": return ok("0x64");
    default: return { jsonrpc: "2.0", id, error: { code: -32601, message: `unexpected ${method}` } };
  }
}

const server = createServer((request, response) => {
  let body = "";
  request.on("data", (part) => { body += part; });
  request.on("end", () => {
    const calls = JSON.parse(body);
    const result = Array.isArray(calls) ? calls.map(answer) : answer(calls);
    if (onSend === "drop" && !Array.isArray(calls) && calls.method === "eth_sendRawTransaction") { response.destroy(); return; }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(result));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => { server.closeAllConnections(); server.close(); });

process.env.BASE_RPC_URL = `http://127.0.0.1:${server.address().port}`;
process.env.TRUEO_PRIVATE_KEY = `0x${"11".repeat(32)}`; // a throwaway test key
const { UserError, erc20Abi, send } = await import("../scripts/lib/chain.mjs");

const STEPS = {
  contract: { label: "approve", address: TARGET, abi: erc20Abi, functionName: "approve", args: [TARGET, 1n] },
  calldata: { label: "swap", to: TARGET, data: "0x1234" },
};

for (const [kind, step] of Object.entries(STEPS)) {
  test(`${kind} step: a normal send is signed for Base with the checked nonce, gas and data`, async () => {
    onSend = "ok";
    sent.length = 0;
    const receipt = await send(step, 7);
    assert.equal(sent.length, 1);
    assert.equal(receipt.transactionHash, keccak256(sent[0]));
    const transaction = parseTransaction(sent[0]);
    assert.equal(transaction.chainId, 8453);
    assert.equal(transaction.nonce, 7);
    assert.equal(transaction.gas, 21000n);
    assert.equal(transaction.to.toLowerCase(), TARGET);
    if (step.data) assert.equal(transaction.data, step.data);
    else assert.ok(transaction.data.startsWith("0x095ea7b3")); // approve(address,uint256)
  });

  for (const failure of ["drop", "refuse"]) {
    test(`${kind} step: a send the RPC does not confirm (${failure}) names the transaction and is not repeated`, async () => {
      onSend = failure;
      sent.length = 0;
      await assert.rejects(send(step, 7), (error) => {
        assert.ok(error instanceof UserError);
        assert.match(error.message, /may have been sent/);
        assert.match(error.message, /before running anything again/);
        assert.ok(error.message.includes(keccak256(sent[0])));
        return true;
      });
      assert.equal(sent.length, 1);
    });
  }
}
