import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadConfig } from "../lib/config.mjs";
import { loadExplorer, loadStatus, resetIndexSession, SNAPSHOT_FRESH_MS } from "../lib/indexer.mjs";
import { DEFAULT_TREASURY, inscriptionCalldata, mintOp } from "../lib/protocol.mjs";
import { READ_CACHE_CONTROL } from "../lib/read-cache.mjs";
import { createMemoryStore, indexLockKey, indexStateKey } from "../lib/store.mjs";

const checkpoint = JSON.parse(readFileSync(new URL("../lib/checkpoint.json", import.meta.url), "utf8"));
const bob = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const PLAN_LIMIT = "ERR This database has reached current Fixed plan limits";

function listen(handler) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const json = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const items = Array.isArray(json) ? json : [json];
    const reply = async (call) => {
      calls.push({ method: call.method, params: call.params || [] });
      try {
        const result = await handler(call.method, call.params || []);
        return { jsonrpc: "2.0", id: call.id, result };
      } catch (error) {
        return { jsonrpc: "2.0", id: call.id, error: { code: error.code || -32000, message: error.message } };
      }
    };
    const body = Array.isArray(json) ? await Promise.all(items.map(reply)) : await reply(items[0]);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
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

function liveConfig(url, store) {
  const config = loadConfig({
    ZERO_RPC_URL: url,
    START_BLOCK: "31402",
    TREASURY_ADDRESS: DEFAULT_TREASURY,
    INDEX_BATCH: "8",
  });
  config.store = store;
  return config;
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

function checkpointMints() {
  return checkpoint.transactions.filter((tx) => tx.input.includes('"op":"mint"'));
}

function failRedis(store) {
  const boom = () => {
    throw new Error(PLAN_LIMIT);
  };
  store.get = async () => {
    store.commands.get += 1;
    store.commands.total += 1;
    boom();
  };
  store.set = async () => {
    store.commands.set += 1;
    store.commands.nx += 1;
    store.commands.total += 1;
    boom();
  };
  store.eval = async () => {
    store.commands.eval += 1;
    store.commands.total += 1;
    boom();
  };
}

test("public indexer reads are CDN cached and writes stay uncached", () => {
  const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  for (const source of ["/api/explorer", "/api/address"]) {
    const rule = vercel.headers.find((item) => item.source === source);
    const cache = rule.headers.find((header) => header.key === "Cache-Control").value;
    assert.equal(cache, READ_CACHE_CONTROL);
    assert.equal(cache.includes("no-store"), false);
    assert.match(cache, /s-maxage=60/);
    assert.match(cache, /stale-while-revalidate=180/);
  }
  for (const source of ["/api/index", "/api/tx", "/api/rpc", "/api/status"]) {
    const rule = vercel.headers.find((item) => item.source === source);
    assert.match(rule.headers.find((header) => header.key === "Cache-Control").value, /no-store/);
  }
  const explorer = readFileSync(new URL("../app/api/explorer/route.ts", import.meta.url), "utf8");
  const address = readFileSync(new URL("../app/api/address/route.ts", import.meta.url), "utf8");
  assert.match(explorer, /readCacheHeaders/);
  assert.match(address, /readCacheHeaders/);
  assert.equal(explorer.includes("no-store"), false);
  assert.equal(address.includes("no-store"), false);
});

test("a fresh snapshot serves explorer reads without a lock and status does not touch Redis", async () => {
  const head = Math.max(...checkpoint.transactions.map((tx) => tx.blockNumber));
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") return { number: params[0], transactions: [] };
    if (method === "eth_getBlockReceipts") return [];
    throw new Error(`unexpected ${method}`);
  });
  const store = createMemoryStore();
  const config = liveConfig(rpc.url, store);
  const mints = checkpointMints();
  await store.set(indexStateKey(config), {
    v: 1,
    scannedThrough: head,
    txs: checkpoint.transactions,
    gaps: [],
    updatedAt: Date.now(),
    head,
    ready: true,
  });
  store.resetCommands();

  try {
    const first = await loadExplorer(config);
    assert.equal(first.mode, "live");
    assert.equal(first.demo, false);
    assert.equal(first.data.mintCount, mints.length);
    assert.equal(first.indexing.done, true);
    assert.equal(first.indexing.historySource, "redis");
    assert.equal(first.indexing.head, head);
    assert.equal(store.commands.total, 1);
    assert.equal(store.commands.get, 1);
    assert.equal(store.commands.nx, 0);
    assert.equal(store.commands.set, 0);
    assert.equal(store.commands.eval, 0);
    assert.equal(blockNumbers(rpc.calls).length, 0);

    for (let i = 0; i < 20; i++) await loadExplorer(config);
    assert.equal(store.commands.total, 1);
    assert.equal(blockNumbers(rpc.calls).length, 0);

    store.resetCommands();
    rpc.calls.length = 0;
    const status = await loadStatus(config);
    assert.equal(status.reachable, true);
    assert.equal(status.chainIdOk, true);
    assert.equal(status.phase, "live");
    assert.equal(store.commands.total, 0);
    assert.equal(blockNumbers(rpc.calls).length, 0);

    resetIndexSession(config);
    const again = await loadExplorer(config);
    assert.equal(again.data.mintCount, mints.length);
    assert.equal(store.commands.total, 1);
    assert.equal(store.commands.nx, 0);
  } finally {
    rpc.server.close();
  }
});

test("an empty Redis rebuilds from block 31402, then only a stale snapshot scans", async () => {
  let head = 40000;
  const retained = 39990;
  const late = "0x" + "44".repeat(32);
  const later = "0x" + "55".repeat(32);
  const blocks = new Map([[head, [mintTx(head, late)]]]);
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
  const store = createMemoryStore();
  const config = liveConfig(rpc.url, store);
  const seeded = checkpointMints().length;

  try {
    const built = await loadExplorer(config);
    assert.equal(built.mode, "live");
    assert.equal(built.indexing.done, true);
    assert.equal(built.indexing.historySource, "redis");
    assert.equal(built.data.deployed, true);
    assert.equal(built.data.mintCount, seeded + 1);
    assert.ok(built.data.feed.some((event) => event.hash === late && event.valid));
    const oldest = checkpointMints()[0];
    const newest = checkpointMints()[checkpointMints().length - 1];
    assert.ok(built.data.holders.some((row) => row.address === oldest.from));
    assert.ok(built.data.feed.some((event) => event.hash === newest.hash && event.valid));
    assert.equal(store.commands.get, 2);
    assert.equal(store.commands.nx, 1);
    assert.equal(store.commands.eval, 1);
    assert.equal(store.commands.total, 4);
    const saved = await store.get(indexStateKey(config));
    assert.equal(saved.v, 1);
    assert.equal(saved.ready, true);
    assert.equal(saved.scannedThrough, head);
    assert.ok(saved.txs.some((tx) => tx.hash === late));
    assert.ok(saved.txs.some((tx) => tx.hash === checkpointMints()[0].hash));
    assert.equal(await store.get(indexLockKey(config)), null);

    store.resetCommands();
    rpc.calls.length = 0;
    const cached = await loadExplorer(config);
    assert.equal(cached.data.mintCount, seeded + 1);
    assert.equal(store.commands.total, 0);
    assert.equal(blockNumbers(rpc.calls).length, 0);

    resetIndexSession(config);
    saved.updatedAt = Date.now() - SNAPSHOT_FRESH_MS - 5_000;
    await store.set(indexStateKey(config), saved);
    head += 1;
    blocks.set(head, [mintTx(head, later)]);
    store.resetCommands();
    rpc.calls.length = 0;
    const advanced = await loadExplorer(config);
    assert.equal(advanced.data.mintCount, seeded + 2);
    assert.ok(advanced.data.feed.some((event) => event.hash === later && event.valid));
    assert.ok(advanced.data.feed.some((event) => event.hash === late && event.valid));
    assert.equal(advanced.indexing.scannedThrough, head);
    assert.equal(advanced.indexing.done, true);
    assert.equal(store.commands.nx, 1);
    assert.equal(store.commands.eval, 1);
    assert.ok(store.commands.total <= 5);
    assert.ok(blockNumbers(rpc.calls).includes(head));
    const after = store.commands.total;
    await loadExplorer(config);
    assert.equal(store.commands.total, after);
  } finally {
    rpc.server.close();
    resetIndexSession(config);
  }
});

test("a busy lock is not retried on every read and does not rewrite the snapshot", async () => {
  const head = Math.max(...checkpoint.transactions.map((tx) => tx.blockNumber));
  const rpc = await listen(async (method) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") return { number: "0x0", transactions: [] };
    if (method === "eth_getBlockReceipts") return [];
    throw new Error(`unexpected ${method}`);
  });
  const store = createMemoryStore();
  const config = liveConfig(rpc.url, store);
  const updatedAt = Date.now() - SNAPSHOT_FRESH_MS - 5_000;
  await store.set(indexStateKey(config), {
    v: 1,
    scannedThrough: head,
    txs: checkpoint.transactions,
    gaps: [],
    updatedAt,
    head,
    ready: true,
  });
  await store.set(indexLockKey(config), "holder", { nx: true, ex: 30 });
  store.resetCommands();

  try {
    const first = await loadExplorer(config);
    assert.equal(first.data.mintCount, checkpointMints().length);
    assert.equal(store.commands.nx, 1);
    assert.equal(store.commands.eval, 0);
    const held = store.commands.total;
    for (let i = 0; i < 5; i++) await loadExplorer(config);
    assert.equal(store.commands.total, held);
    assert.equal(store.commands.nx, 1);
    const saved = await store.get(indexStateKey(config));
    assert.equal(saved.updatedAt, updatedAt);
  } finally {
    rpc.server.close();
    resetIndexSession(config);
  }
});

test("Redis plan limits serve the last snapshot and stop issuing commands", async () => {
  const head = 40000;
  const retained = 39990;
  const late = "0x" + "66".repeat(32);
  const blocks = new Map([[head, [mintTx(head, late)]]]);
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
  const store = createMemoryStore();
  const config = liveConfig(rpc.url, store);

  try {
    const built = await loadExplorer(config);
    assert.equal(built.data.mintCount, checkpointMints().length + 1);
    resetIndexSession(config);
    failRedis(store);
    store.resetCommands();
    const degraded = await loadExplorer(config);
    assert.equal(degraded.mode, "live");
    assert.equal(degraded.data.mintCount, checkpointMints().length + 1);
    assert.ok(degraded.data.feed.some((event) => event.hash === late && event.valid));
    assert.equal(degraded.indexing.historySource, "redis");
    assert.equal(store.commands.total, 1);
    assert.equal(store.commands.get, 1);
    assert.equal(store.commands.set, 0);
    assert.equal(store.commands.nx, 0);
    const spent = store.commands.total;
    const again = await loadExplorer(config);
    assert.equal(again.data.mintCount, degraded.data.mintCount);
    assert.equal(store.commands.total, spent);

    store.resetCommands();
    const status = await loadStatus(config);
    assert.equal(status.reachable, true);
    assert.equal(store.commands.total, 0);
  } finally {
    rpc.server.close();
    resetIndexSession(config);
  }
});
