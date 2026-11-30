import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadConfig } from "../lib/config.mjs";
import { eoaTransferCoversGas, ingestTransactionHash, intrinsicGas, loadExplorer, loadStatus, resetIndexSession, scanToHead } from "../lib/indexer.mjs";
import { indexKeepaliveAuthorized } from "../lib/index-auth.mjs";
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
  const deploy = checkpoint.transactions.find((tx) => tx.blockNumber === 31402);
  const mint = checkpoint.transactions.find((tx) => tx.hash === MINT_HASH);
  assert.ok(deploy);
  assert.equal(deploy.hash, "0xf711d638146ed523bad9b088f50b1303093755d522dcf61e732ec50fc1970c87");
  assert.equal(deploy.transactionIndex, 4);
  assert.equal(deploy.from, DEPLOYER);
  assert.ok(mint);
  assert.equal(mint.blockNumber, 31686);
  assert.equal(mint.transactionIndex, 22);
  assert.equal(utf8ToHex(mint.input), MINT_INPUT);
  const owner = checkpoint.transactions.find((tx) => tx.hash === "0xc48fab09844605221f6e628b085dfb9486b4a82755ddc6baa7789b3762868e3a");
  assert.ok(owner);
  assert.equal(owner.blockNumber, 33219);
  assert.equal(owner.transactionIndex, 0);
  assert.equal(owner.from, "0xf5a02e1184509445dc9381a60173b3b40f00d5bf");
  const mints = checkpoint.transactions.filter((tx) => tx.input.includes('"op":"mint"'));
  assert.ok(mints.length > 1);
  for (const tx of mints) {
    assert.equal(tx.input, mint.input);
    assert.equal(tx.value, "1000000000000000000");
    assert.equal(tx.to, DEFAULT_TREASURY.toLowerCase());
    assert.equal(tx.status, "0x1");
    assert.equal(tx.contract, false);
  }
  const blocks = checkpoint.transactions.map((tx) => tx.blockNumber);
  const sorted = [...blocks].sort((a, b) => a - b);
  assert.deepEqual(blocks, sorted);
  for (const hash of [
    "0x2d650950dd70c14d39c07fe034c980310473ae4c173ecd8d83490cd50260f1ec",
    "0xc3d830242157fc46e984fd8384eb9c9d03d5730c8d285ced86de413297fc3ae5",
    "0xa76120accc02d9f09545ddb7504a717b4ab7b2fed94120b6c7d64afa4d93b3ec",
    "0x29801069e042c23e94cd9389424b3592baa0a26175d4e0ee22742b9ada7617d4",
    "0xdb391080c3586246053b3ef3581f005fe0d826314335e986308038f6d4d82ab5",
    "0x273c4b9aaffbaf368d7a59c7503ea234402774aba9b41ade2568146f382f4d60",
  ]) {
    const tx = checkpoint.transactions.find((row) => row.hash === hash);
    assert.ok(tx);
    assert.equal(tx.from, "0x5cdb2a3f635369dac90106d8e2a31d1987d69d01");
  }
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

test("a finished scan reads a fresh head and continues", async () => {
  let head = 31688;
  const blocks = new Map();
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(params[0]));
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
    const config = liveConfig(rpc.url);
    const first = await loadExplorer(config);
    assert.equal(first.indexing.done, true);
    assert.equal(first.indexing.head, 31688);
    rpc.calls.length = 0;
    head = 31690;
    const late = "0x" + "44".repeat(32);
    blocks.set(31690, [mintTx(31690, late)]);
    const second = await loadExplorer(config);
    assert.equal(second.indexing.head, 31690);
    assert.equal(second.indexing.done, true);
    assert.equal(second.indexing.scannedThrough, 31690);
    assert.ok(blockNumbers(rpc.calls).includes(31690));
    assert.ok(second.data.feed.some((event) => event.hash === late && event.valid));
    rpc.calls.length = 0;
    head = 31691;
    await loadStatus(config);
    assert.ok(blockNumbers(rpc.calls).includes(31691));
  } finally {
    rpc.server.close();
  }
});

test("a short budget reports catching up instead of a final total", async () => {
  const head = 31820;
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") return { number: params[0], transactions: [] };
    if (method === "eth_getBlockReceipts") return [];
    throw new Error(`unexpected ${method}`);
  });
  try {
    const summary = await scanToHead(liveConfig(rpc.url), { maxBlocks: 1, budgetMs: 5000 });
    assert.equal(summary.indexing.done, false);
    assert.equal(summary.indexing.catchingUp, true);
    assert.ok(summary.indexing.scannedThrough < head);
    assert.equal(summary.indexing.gapWarning, null);
  } finally {
    rpc.server.close();
  }
});

test("internal JSON-RPC errors are retried and do not open a gap", async () => {
  const head = 31690;
  let busy = 0;
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") {
      if (busy < 2) {
        busy += 1;
        const error = new Error("Internal JSON-RPC error");
        error.code = -32603;
        throw error;
      }
      return { number: params[0], transactions: [] };
    }
    if (method === "eth_getBlockReceipts") return [];
    throw new Error(`unexpected ${method}`);
  });
  try {
    const explorer = await loadExplorer(liveConfig(rpc.url));
    assert.equal(explorer.indexing.done, true);
    assert.equal(explorer.indexing.catchingUp, false);
    assert.equal(explorer.indexing.gapWarning, null);
    assert.equal(busy, 2);
  } finally {
    rpc.server.close();
  }
});

test("a submitted hash is verified once and applied when its block is pruned", async () => {
  const head = 31700;
  const retained = 31696;
  const submitted = "0x" + "ab".repeat(32);
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getTransactionByHash") {
      return {
        hash: submitted,
        from: bob,
        to: DEFAULT_TREASURY,
        value: "0xde0b6b3a7640000",
        input: inscriptionCalldata(mintOp("zins", "1000")),
        blockNumber: "0x" + (31690).toString(16),
        transactionIndex: "0x3",
      };
    }
    if (method === "eth_getTransactionReceipt") {
      return { status: "0x1", transactionHash: params[0], transactionIndex: "0x3" };
    }
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(params[0]));
      if (n < retained) {
        throw new Error(`block ${n} was pruned; first retained block is ${retained} (genesis remains available)`);
      }
      return { number: params[0], transactions: [] };
    }
    if (method === "eth_getBlockReceipts") return [];
    throw new Error(`unexpected ${method}`);
  });
  const store = createMemoryStore();
  const config = liveConfig(rpc.url);
  config.store = store;
  try {
    const first = await ingestTransactionHash(config, submitted);
    assert.equal(first.ok, true);
    assert.equal(first.duplicate, false);
    assert.equal(first.mintCount, 1);
    const second = await ingestTransactionHash(config, submitted.toUpperCase());
    assert.equal(second.ok, true);
    assert.equal(second.duplicate, true);
    assert.equal(second.mintCount, 1);
    resetIndexSession(config);
    const scanned = await scanToHead(config, { maxBlocks: 80, budgetMs: 5000 });
    assert.equal(scanned.mintCount, 2);
    assert.match(scanned.indexing.gapWarning || "", /31687/);
    assert.match(scanned.indexing.gapWarning || "", /31695/);
    const again = await ingestTransactionHash(config, submitted);
    assert.equal(again.duplicate, true);
    assert.equal(again.mintCount, 2);
  } finally {
    rpc.server.close();
  }
});

test("intrinsic gas accepts a treasury EOA transfer and rejects a short gas limit", () => {
  assert.equal(intrinsicGas(MINT_INPUT), 22184n);
  const mint = {
    to: DEFAULT_TREASURY,
    value: "0xde0b6b3a7640000",
    input: MINT_INPUT,
    gas: "0x8000",
  };
  assert.equal(eoaTransferCoversGas(mint, { treasury: DEFAULT_TREASURY, recipientIsContract: false }), true);
  assert.equal(
    eoaTransferCoversGas({ ...mint, gas: "0x5208" }, { treasury: DEFAULT_TREASURY, recipientIsContract: false }),
    false,
  );
  assert.equal(
    eoaTransferCoversGas({ ...mint, to: bob }, { treasury: DEFAULT_TREASURY, recipientIsContract: false }),
    false,
  );
  assert.equal(eoaTransferCoversGas(mint, { treasury: DEFAULT_TREASURY, recipientIsContract: true }), false);
});

test("a missing receipt still counts a treasury transfer that covers intrinsic gas", async () => {
  const deployHash = "0x" + "11".repeat(32);
  const mintHash = "0x" + "22".repeat(32);
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x1";
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(params[0]));
      if (n === 0) {
        return {
          number: params[0],
          transactions: [
            {
              hash: deployHash,
              from: DEPLOYER,
              to: DEPLOYER,
              value: "0x0",
              input: inscriptionCalldata({ p: "lz-20", op: "deploy", tick: "zins", max: "21000000", lim: "1000", dec: "18" }),
              blockNumber: "0x0",
              transactionIndex: "0x0",
              gas: "0x8000",
            },
          ],
        };
      }
      return {
        number: params[0],
        transactions: [
          {
            hash: mintHash,
            from: bob,
            to: DEFAULT_TREASURY,
            value: "0xde0b6b3a7640000",
            input: MINT_INPUT,
            blockNumber: "0x1",
            transactionIndex: "0x0",
            gas: "0x8000",
          },
        ],
      };
    }
    if (method === "eth_getBlockReceipts") return null;
    if (method === "eth_getTransactionReceipt") {
      if (String(params[0]).toLowerCase() === deployHash) return { status: "0x1", transactionHash: deployHash };
      return null;
    }
    throw new Error(`unexpected ${method}`);
  });
  try {
    const explorer = await loadExplorer(
      liveConfig(rpc.url, { START_BLOCK: "0", TREASURY_ADDRESS: DEFAULT_TREASURY }),
    );
    assert.equal(explorer.data.deployed, true);
    assert.equal(explorer.data.mintCount, 1);
    assert.ok(explorer.data.feed.some((event) => event.hash === mintHash && event.valid));
  } finally {
    rpc.server.close();
  }
});

test("a null lookup after pruning does not drop a verified checkpoint mint", async () => {
  const owner = "0xc48fab09844605221f6e628b085dfb9486b4a82755ddc6baa7789b3762868e3a";
  assert.ok(checkpoint.transactions.some((tx) => tx.hash === owner));
  const head = 40000;
  const retained = 39990;
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getTransactionByHash") return null;
    if (method === "eth_getTransactionReceipt") return null;
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(params[0]));
      if (n < retained) {
        throw new Error(`block ${n} was pruned; first retained block is ${retained} (genesis remains available)`);
      }
      return { number: params[0], transactions: [] };
    }
    if (method === "eth_getBlockReceipts") return [];
    throw new Error(`unexpected ${method}`);
  });
  const config = liveConfig(rpc.url);
  try {
    const explorer = await loadExplorer(config);
    const mints = checkpoint.transactions.filter((tx) => tx.input.includes('"op":"mint"'));
    assert.equal(explorer.data.mintCount, mints.length);
    assert.ok(explorer.data.feed.some((event) => event.hash === owner && event.valid));
    const lookup = await ingestTransactionHash(config, owner);
    assert.equal(lookup.ok, true);
    assert.equal(lookup.duplicate, true);
    assert.equal(lookup.mintCount, mints.length);
    const again = await loadExplorer(config);
    assert.equal(again.data.mintCount, mints.length);
    assert.ok(again.data.feed.some((event) => event.hash === owner && event.valid));
  } finally {
    rpc.server.close();
  }
});

test("the index keepalive accepts the pinger secret and leaves ordinary reads alone", () => {
  const env = { CRON_SECRET: "vercel-secret", INDEX_CRON_SECRET: "ping-secret" };
  assert.equal(indexKeepaliveAuthorized({ authorization: "Bearer vercel-secret" }, env), true);
  assert.equal(indexKeepaliveAuthorized({ key: "ping-secret" }, env), true);
  assert.equal(indexKeepaliveAuthorized({ authorization: "Bearer ping-secret" }, env), false);
  assert.equal(indexKeepaliveAuthorized({}, env), false);
  assert.equal(indexKeepaliveAuthorized({}, {}), true);
});

test("checkpoint mints inside a prune gap are applied in order", async () => {
  const head = 40000;
  const retained = 39990;
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(params[0]));
      if (n < retained) {
        throw new Error(`block ${n} was pruned; first retained block is ${retained} (genesis remains available)`);
      }
      return { number: params[0], transactions: [] };
    }
    if (method === "eth_getBlockReceipts") return [];
    throw new Error(`unexpected ${method}`);
  });
  try {
    const explorer = await loadExplorer(liveConfig(rpc.url));
    const mints = checkpoint.transactions.filter((tx) => tx.input.includes('"op":"mint"'));
    assert.equal(explorer.data.mintCount, mints.length);
    assert.equal(explorer.data.mintedRaw, String(mints.length * 1000));
    assert.equal(explorer.indexing.done, true);
    assert.match(explorer.indexing.gapWarning || "", /31687/);
    const owner = "0xc48fab09844605221f6e628b085dfb9486b4a82755ddc6baa7789b3762868e3a";
    assert.ok(explorer.data.feed.some((event) => event.hash === owner && event.valid));
  } finally {
    rpc.server.close();
  }
});
