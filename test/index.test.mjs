import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadConfig } from "../lib/config.mjs";
import { loadExplorer, resetIndexSession, scanToHead } from "../lib/indexer.mjs";
import { DEFAULT_TREASURY, inscriptionCalldata, mintOp, utf8ToHex } from "../lib/protocol.mjs";
import { createMemoryStore, indexStateKey } from "../lib/store.mjs";

const checkpoint = JSON.parse(readFileSync(new URL("../lib/checkpoint.json", import.meta.url), "utf8"));
const MINT_HASH = "0x2eb5dc173299284d52ab5190c82c222c585cf29ea76bc2ce018c9096bef1b75a";
const MINT_INPUT =
  "0x646174613a6170706c69636174696f6e2f6a736f6e2c7b2270223a226c7a2d3230222c226f70223a226d696e74222c227469636b223a227a696e73222c22616d74223a2231303030227d";
const DEPLOYER = "0xe1c71091feb9550dd581ed4214c5d604d80e9b9c";
const bob = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function listen(handler) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const json = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    calls.push({ method: json.method, params: json.params || [] });
    try {
      const result = await handler(json.method, json.params || []);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: json.id, result }));
    } catch (error) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: json.id, error: { code: -32000, message: error.message } }));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function blockNumbers(calls) {
  return calls
    .filter((call) => call.method === "eth_getBlockByNumber")
    .map((call) => Number(BigInt(call.params[0])));
}

function liveConfig(url, extra = {}) {
  return loadConfig({
    ZERO_RPC_URL: url,
    START_BLOCK: "31402",
    TREASURY_ADDRESS: DEFAULT_TREASURY,
    INDEX_BATCH: "8",
    ...extra,
  });
}

function mintTx(block, hash) {
  return {
    hash,
    from: bob,
    to: DEFAULT_TREASURY,
    value: "0xde0b6b3a7640000",
    input: inscriptionCalldata(mintOp("zins", "1000")),
    blockNumber: "0x" + block.toString(16),
    transactionIndex: "0x0",
  };
}

test("checkpoint file is the verified deploy and mint", () => {
  assert.equal(checkpoint.chainId, 33002);
  assert.equal(checkpoint.scannedThrough, 31686);
  const [deploy, mint] = checkpoint.transactions;
  assert.equal(deploy.hash, "0xf711d638146ed523bad9b088f50b1303093755d522dcf61e732ec50fc1970c87");
  assert.equal(deploy.blockNumber, 31402);
  assert.equal(deploy.transactionIndex, 4);
  assert.equal(deploy.from, DEPLOYER);
  assert.equal(mint.hash, MINT_HASH);
  assert.equal(mint.blockNumber, 31686);
  assert.equal(mint.transactionIndex, 22);
  assert.equal(utf8ToHex(mint.input), MINT_INPUT);
});

test("redis config accepts the Vercel KV names and the Upstash names", () => {
  const kv = loadConfig({ KV_REST_API_URL: "https://kv.example", KV_REST_API_TOKEN: "kv-token" });
  assert.equal(kv.redisUrl, "https://kv.example");
  assert.equal(kv.redisToken, "kv-token");
  const upstash = loadConfig({
    UPSTASH_REDIS_REST_URL: "https://up.example",
    UPSTASH_REDIS_REST_TOKEN: "up-token",
  });
  assert.equal(upstash.redisUrl, "https://up.example");
  assert.equal(upstash.redisToken, "up-token");
  const preferKv = loadConfig({
    KV_REST_API_URL: "https://kv.example",
    KV_REST_API_TOKEN: "kv-token",
    UPSTASH_REDIS_REST_URL: "https://up.example",
    UPSTASH_REDIS_REST_TOKEN: "up-token",
  });
  assert.equal(preferKv.redisUrl, "https://kv.example");
  assert.equal(preferKv.redisToken, "kv-token");
});

test("a pruned start block seeds the checkpoint and scans from the retained block", async () => {
  const head = 31750;
  const retained = 31749;
  const blocks = new Map([[head, [mintTx(head, "0x" + "ab".repeat(32))]]]);
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(params[0]));
      if (n < retained) {
        throw new Error(`block ${n} was pruned; first retained block is ${retained} (genesis remains available)`);
      }
      return { number: params[0], transactions: blocks.get(n) || [] };
    }
    if (method === "eth_getBlockReceipts") {
      const n = Number(BigInt(params[0]));
      return (blocks.get(n) || []).map((tx) => ({ transactionHash: tx.hash, status: "0x1" }));
    }
    if (method === "eth_getTransactionReceipt") return { status: "0x1", transactionHash: params[0] };
    throw new Error(`unexpected ${method}`);
  });

  try {
    const explorer = await loadExplorer(liveConfig(rpc.url));
    assert.equal(explorer.demo, false);
    assert.equal(explorer.mode, "live");
    assert.equal(JSON.stringify(explorer).includes("2149000"), false);
    assert.equal(explorer.data.deployed, true);
    assert.equal(explorer.data.mintedRaw, "2000");
    assert.equal(explorer.data.mintCount, 2);
    assert.ok(explorer.data.feed.some((event) => event.hash === MINT_HASH && event.valid));
    assert.match(explorer.indexing.note || "", /checkpoint/i);
    assert.match(explorer.indexing.gapWarning || "", /31687/);
    assert.match(explorer.indexing.gapWarning || "", /31748/);
    const requested = blockNumbers(rpc.calls);
    assert.equal(requested.some((n) => n <= checkpoint.scannedThrough), false);
    assert.equal(requested.includes(31687), true);
    assert.equal(requested.includes(retained), true);
    assert.equal(explorer.indexing.scannedThrough, head);
    assert.equal(explorer.indexing.done, true);
  } finally {
    rpc.server.close();
  }
});

test("historical routing busy skips ahead without freezing the RPC", async () => {
  const head = 31716;
  const retained = 31715;
  const blocks = new Map([[head, [mintTx(head, "0x" + "cd".repeat(32))]]]);
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(params[0]));
      if (n < retained) throw new Error("historical routing busy");
      return { number: params[0], transactions: blocks.get(n) || [] };
    }
    if (method === "eth_getBlockReceipts") {
      const n = Number(BigInt(params[0]));
      return (blocks.get(n) || []).map((tx) => ({ transactionHash: tx.hash, status: "0x1" }));
    }
    if (method === "eth_getTransactionReceipt") return { status: "0x1", transactionHash: params[0] };
    throw new Error(`unexpected ${method}`);
  });

  try {
    const explorer = await loadExplorer(liveConfig(rpc.url));
    assert.equal(explorer.demo, false);
    assert.equal(explorer.mode, "live");
    assert.equal(explorer.data.mintedRaw, "2000");
    assert.equal(explorer.indexing.done, true);
    assert.match(explorer.indexing.gapWarning || "", /pruned/);
    assert.equal(blockNumbers(rpc.calls).some((n) => n >= retained), true);
  } finally {
    rpc.server.close();
  }
});

test("a saved cursor resumes after the checkpoint instead of rescanning it", async () => {
  let head = 31688;
  const blocks = new Map([[31688, [mintTx(31688, "0x" + "11".repeat(32))]]]);
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(params[0]));
      if (!blocks.has(n) && n > head) throw new Error(`unexpected block ${n}`);
      return { number: params[0], transactions: blocks.get(n) || [] };
    }
    if (method === "eth_getBlockReceipts") {
      const n = Number(BigInt(params[0]));
      return (blocks.get(n) || []).map((tx) => ({ transactionHash: tx.hash, status: "0x1" }));
    }
    if (method === "eth_getTransactionReceipt") return { status: "0x1", transactionHash: params[0] };
    throw new Error(`unexpected ${method}`);
  });

  const store = createMemoryStore();
  const config = liveConfig(rpc.url);
  config.store = store;
  await store.set(indexStateKey(config), {
    v: 1,
    scannedThrough: checkpoint.scannedThrough,
    txs: checkpoint.transactions,
    gaps: [],
    minted: "0",
    mintCount: 0,
    balances: {},
  });

  try {
    const first = await scanToHead(config, { maxBlocks: 20, budgetMs: 5000 });
    assert.equal(first.mode, "live");
    assert.equal(first.mintCount, 2);
    assert.equal(first.holders.some((row) => row.address === DEPLOYER), true);
    assert.equal(blockNumbers(rpc.calls).some((n) => n <= checkpoint.scannedThrough), false);
    const saved = await store.get(indexStateKey(config));
    assert.equal(saved.v, 1);
    assert.equal(saved.scannedThrough, 31688);
    assert.equal(saved.state.tokens.zins.mintCount, 2);
    assert.equal(typeof saved.state.tokens.zins.balances[DEPLOYER].$bigint, "string");
    assert.ok(saved.txs.some((tx) => tx.hash === MINT_HASH));
    saved.state.listings = { abc: { seller: DEPLOYER } };
    saved.state.cancelling = ["abc"];
    saved.state.tokens.zins.locked = { [DEPLOYER]: { $bigint: "1000" } };
    saved.state.tokens.zins.saleCount = 4;
    saved.state.tokens.zins.volumeWei = { $bigint: "42" };
    await store.set(indexStateKey(config), saved);

    resetIndexSession(config);
    rpc.calls.length = 0;
    head = 31689;
    blocks.set(31689, []);
    const second = await scanToHead(config, { maxBlocks: 20, budgetMs: 5000 });
    const requested = blockNumbers(rpc.calls);
    assert.deepEqual(requested.filter((n) => n < 31689), []);
    assert.equal(requested.includes(31689), true);
    assert.equal(second.indexing.scannedThrough, 31689);
    assert.equal(second.mintCount, 2);
    assert.equal(second.indexing.historySource, "redis");
    const restored = await store.get(indexStateKey(config));
    assert.deepEqual(restored.state.listings, { abc: { seller: DEPLOYER } });
    assert.deepEqual(restored.state.cancelling, ["abc"]);
    assert.deepEqual(restored.state.tokens.zins.locked, { [DEPLOYER]: { $bigint: "1000" } });
    assert.equal(restored.state.tokens.zins.saleCount, 4);
    assert.deepEqual(restored.state.tokens.zins.volumeWei, { $bigint: "42" });
    assert.equal(restored.state.tokens.zins.mintCount, 2);
  } finally {
    rpc.server.close();
  }
});
