import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { encodeFunctionData, getAddress, pad, toHex } from "viem";
import { loadConfig } from "../lib/config.mjs";
import { actors, buildDemo, DEMO_MINT_PRICE_WEI } from "../lib/demo.mjs";
import { loadExplorer, loadStatus, scanToHead } from "../lib/indexer.mjs";
import { decodeEndpointSend, endpointSendAbi } from "../lib/lzsend.mjs";
import { MINT_SOON, RPC_BUSY } from "../lib/rpc.mjs";
import {
  applyTransaction,
  buildDeployTransaction,
  buildMintTransaction,
  buildTransferTransaction,
  createState,
  DEFAULT_MINT_PRICE_WEI,
  DEFAULT_TREASURY,
  deployOp,
  encodeInscription,
  ENDPOINT_V2,
  inscriptionCalldata,
  lzsendOp,
  mintOp,
  parseAmount,
  PREFIX,
  toHexQuantity,
  transferOp,
  utf8ToHex,
} from "../lib/protocol.mjs";

const MINT_TEXT = 'data:application/json,{"p":"lz-20","op":"mint","tick":"zins","amt":"1000"}';
const treasury = "0x2222222222222222222222222222222222222222";
const treasuryChecksum = getAddress(treasury);
const alice = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const bob = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function ctx(overrides = {}) {
  return { treasury, mintPriceWei: DEFAULT_MINT_PRICE_WEI, ...overrides };
}

function deployTx(from = alice) {
  return {
    hash: "0x01",
    from,
    to: from,
    value: "0x0",
    status: "0x1",
    blockNumber: 1,
    transactionIndex: 0,
    input: inscriptionCalldata(deployOp({ tick: "zins", max: "21000000", lim: "1000", dec: "18" })),
  };
}

function mintTx(from, overrides = {}) {
  return {
    hash: "0x02",
    from,
    to: treasury,
    value: DEFAULT_MINT_PRICE_WEI,
    status: "0x1",
    blockNumber: 2,
    transactionIndex: 0,
    input: inscriptionCalldata(mintOp("zins", "1000")),
    ...overrides,
  };
}

test("mint calldata matches the reference encoding", () => {
  const built = buildMintTransaction({
    tick: "ZINS",
    amt: "1000",
    treasury: treasury.toUpperCase(),
    mintPriceWei: DEFAULT_MINT_PRICE_WEI,
  });
  assert.equal(encodeInscription(mintOp("zins", "1000")), MINT_TEXT);
  assert.equal(built.text, MINT_TEXT);
  assert.equal(built.data, utf8ToHex(MINT_TEXT));
  assert.equal(built.data, inscriptionCalldata(mintOp("zins", "1000")));
  assert.equal(built.to, treasury);
  assert.equal(built.value, "1000000000000000000");
  assert.equal(toHexQuantity(built.value), "0xde0b6b3a7640000");
  assert.equal(built.text.startsWith(PREFIX), true);
  assert.equal(built.text.includes(" "), false);
});

test("deploy and transfer stay 0-value self transactions", () => {
  const deploy = buildDeployTransaction({
    tick: "zins",
    max: "21000000",
    lim: "1000",
    dec: "18",
    from: alice,
  });
  assert.equal(
    deploy.text,
    'data:application/json,{"p":"lz-20","op":"deploy","tick":"zins","max":"21000000","lim":"1000","dec":"18"}',
  );
  assert.equal(deploy.to, alice);
  assert.equal(deploy.value, "0");

  const transfer = buildTransferTransaction({ tick: "zins", amt: "10", from: alice, to: bob });
  assert.equal(
    transfer.text,
    `data:application/json,{"p":"lz-20","op":"transfer","tick":"zins","amt":"10","to":"${bob}"}`,
  );
  assert.equal(transfer.to, alice);
  assert.equal(transfer.value, "0");
  assert.equal(transfer.data, utf8ToHex(transfer.text));
});

test("a paid mint is valid only when it pays the treasury the exact price", () => {
  const state = createState();
  applyTransaction(state, deployTx(), ctx());
  const minted = applyTransaction(state, mintTx(alice), ctx());
  assert.equal(minted.valid, true);
  assert.equal(state.tokens.zins.balances[alice], parseAmount("1000", 18));
  assert.equal(state.tokens.zins.mintCount, 1);

  const wrongValue = applyTransaction(state, mintTx(bob, { hash: "0x03", value: "0x0" }), ctx());
  assert.equal(wrongValue.valid, false);
  assert.equal(wrongValue.reason, "mint price mismatch");
  assert.equal(state.tokens.zins.balances[bob], undefined);

  const wrongTo = applyTransaction(
    state,
    mintTx(bob, { hash: "0x04", to: bob }),
    ctx(),
  );
  assert.equal(wrongTo.valid, false);
  assert.equal(wrongTo.reason, "mint must pay the treasury");
  assert.equal(state.tokens.zins.balances[bob], undefined);

  const over = applyTransaction(
    state,
    mintTx(bob, { hash: "0x05", input: inscriptionCalldata(mintOp("zins", "1001")) }),
    ctx(),
  );
  assert.equal(over.valid, false);
  assert.equal(over.reason, "amt exceeds lim");
});

test("first deploy wins and the mint cap is first-come", () => {
  const state = createState();
  const rules = ctx();
  assert.equal(applyTransaction(state, deployTx(), rules).valid, true);
  const second = applyTransaction(state, deployTx(bob), rules);
  assert.equal(second.valid, false);
  assert.equal(second.reason, "tick already deployed");

  const tiny = createState();
  applyTransaction(
    tiny,
    {
      ...deployTx(),
      input: inscriptionCalldata(deployOp({ tick: "zins", max: "1000", lim: "1000", dec: "18" })),
    },
    rules,
  );
  assert.equal(applyTransaction(tiny, mintTx(alice), rules).valid, true);
  const late = applyTransaction(tiny, mintTx(bob, { hash: "0x09" }), rules);
  assert.equal(late.valid, false);
  assert.equal(late.reason, "amt exceeds remaining supply");
  assert.equal(tiny.tokens.zins.balances[bob], undefined);
});

test("transfer rules and contract senders", () => {
  const state = createState();
  const rules = ctx();
  applyTransaction(state, deployTx(), rules);
  applyTransaction(state, mintTx(alice), rules);
  const moved = applyTransaction(
    state,
    {
      hash: "0x10",
      from: alice,
      to: alice,
      value: "0x0",
      status: "0x1",
      input: inscriptionCalldata(transferOp({ tick: "zins", amt: "40", to: bob })),
    },
    rules,
  );
  assert.equal(moved.valid, true);
  assert.equal(state.tokens.zins.balances[alice], parseAmount("960", 18));
  assert.equal(state.tokens.zins.balances[bob], parseAmount("40", 18));

  const paid = applyTransaction(
    state,
    {
      hash: "0x11",
      from: alice,
      to: alice,
      value: "0x1",
      status: "0x1",
      input: inscriptionCalldata(transferOp({ tick: "zins", amt: "1", to: bob })),
    },
    rules,
  );
  assert.equal(paid.reason, "value must be zero");

  const elsewhere = applyTransaction(
    state,
    {
      hash: "0x12",
      from: alice,
      to: bob,
      value: "0x0",
      status: "0x1",
      input: inscriptionCalldata(transferOp({ tick: "zins", amt: "1", to: bob })),
    },
    rules,
  );
  assert.equal(elsewhere.reason, "transfer must be a self-transaction");

  const short = applyTransaction(
    state,
    {
      hash: "0x13",
      from: bob,
      to: bob,
      value: "0x0",
      status: "0x1",
      input: inscriptionCalldata(transferOp({ tick: "zins", amt: "41", to: alice })),
    },
    rules,
  );
  assert.equal(short.reason, "insufficient balance");

  const contract = applyTransaction(state, mintTx(bob, { hash: "0x14", contract: true }), rules);
  assert.equal(contract.reason, "not an eoa");

  const reverted = applyTransaction(state, mintTx(bob, { hash: "0x15", status: "0x0" }), rules);
  assert.equal(reverted, null);
  assert.equal(state.tokens.zins.mintCount, 1);
});

test("endpoint lzsend debits the sender and waits for destination verification", () => {
  const remote = "0xcccccccccccccccccccccccccccccccccccccccc";
  const text = encodeInscription(lzsendOp({ tick: "zins", amt: "100", to: remote }));
  const data = encodeFunctionData({
    abi: endpointSendAbi,
    functionName: "send",
    args: [
      {
        dstEid: 30101,
        receiver: pad(remote, { size: 32 }),
        message: toHex(new TextEncoder().encode(text)),
        options: "0x",
        payInLzToken: false,
      },
      alice,
    ],
  });
  const decoded = decodeEndpointSend(data);
  assert.ok(decoded);
  assert.equal(decoded.dstEid, 30101);
  assert.equal(decoded.messageText, text);

  const state = createState();
  const rules = ctx();
  applyTransaction(state, deployTx(), rules);
  applyTransaction(state, mintTx(alice), rules);
  const sent = applyTransaction(
    state,
    {
      hash: "0x20",
      from: alice,
      to: ENDPOINT_V2,
      value: "0x10",
      status: "0x1",
      input: data,
      lz: decoded,
    },
    rules,
  );
  assert.equal(sent.valid, true);
  assert.equal(sent.note, "awaiting DVN on destination");
  assert.equal(state.tokens.zins.balances[alice], parseAmount("900", 18));
  assert.equal(state.tokens.zins.balances[remote], undefined);

  const inbound = applyTransaction(
    state,
    {
      hash: "0x21",
      from: remote,
      to: ENDPOINT_V2,
      value: "0x0",
      status: "0x1",
      input: "0x",
      inbound: { srcEid: 30101, verified: true, messageText: text },
    },
    rules,
  );
  assert.equal(inbound.valid, true);
  assert.equal(state.tokens.zins.balances[remote], parseAmount("100", 18));
  assert.equal(state.tokens.zins.mintCount, 1);

  const pending = applyTransaction(
    state,
    {
      hash: "0x22",
      from: remote,
      to: ENDPOINT_V2,
      value: "0x0",
      status: "0x1",
      input: "0x",
      inbound: {
        srcEid: 30101,
        verified: false,
        messageText: encodeInscription(lzsendOp({ tick: "zins", amt: "5", to: bob })),
      },
    },
    rules,
  );
  assert.equal(pending.valid, false);
  assert.equal(pending.reason, "awaiting DVN");
  assert.equal(state.tokens.zins.balances[bob], undefined);
});

test("demo data is a paid-mint history with invalid rows", () => {
  const { state, view } = buildDemo();
  assert.equal(view.deployed, true);
  assert.equal(view.mintedRaw, "2149000");
  assert.equal(view.progress, 10.23);
  assert.equal(view.holderCount > 1, true);
  assert.equal(state.tokens.zins.balances[actors.alice], parseAmount("1350", 18));
  assert.equal(state.tokens.zins.balances[actors.bob], parseAmount("1250", 18));
  assert.equal(state.tokens.zins.balances[actors.carol], parseAmount("900", 18));
  assert.equal(state.tokens.zins.balances[actors.dave], undefined);
  assert.equal(state.tokens.zins.balances[actors.inbound], parseAmount("2000", 18));
  assert.ok(view.feed.some((event) => event.reason === "mint price mismatch"));
  assert.ok(view.feed.some((event) => event.reason === "mint must pay the treasury"));
  assert.ok(view.feed.some((event) => event.reason === "amt exceeds lim"));
  const paidMint = view.feed.find((event) => event.op === "mint" && event.valid);
  assert.equal(paidMint.recipient, DEFAULT_TREASURY.toLowerCase());
  assert.equal(
    view.feed.some((event) => event.hash.endsWith("0") && event.from === actors.ghost),
    false,
  );
  const seen = new Set(Object.values(actors));
  assert.equal(seen.size, Object.values(actors).length);
});

test("config reads the treasury and mint price from the environment", () => {
  const checksummed = getAddress("0xabcdef0000000000000000000000000000000001");
  const config = loadConfig({
    TREASURY_ADDRESS: checksummed,
    MINT_PRICE: "1000000000000000000",
    ZERO_RPC_URL: "",
    START_BLOCK: "12",
  });
  assert.equal(config.treasury, checksummed);
  assert.equal(config.treasuryConfigured, true);
  assert.equal(config.mintPriceWei, DEMO_MINT_PRICE_WEI);
  assert.equal(config.startBlock, 12);
  assert.equal(loadConfig({}).treasury, DEFAULT_TREASURY);
  assert.equal(loadConfig({}).mintPriceWei, "1000000000000000000");
  assert.equal(loadConfig({ TREASURY_ADDRESS: DEFAULT_TREASURY.toLowerCase() }).treasuryConfigured, false);
  assert.equal(loadConfig({ TREASURY_ADDRESS: "0xABCDEF0000000000000000000000000000000001" }).treasuryConfigured, false);
  assert.equal(loadConfig({ TREASURY_ADDRESS: "0x" + "0".repeat(40) }).treasuryConfigured, false);
  assert.equal(loadConfig({ MINT_PRICE_WEI: "2" }).mintPriceWei, "2");
});

function listen(handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const json = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const reply = async (call) => {
      try {
        const result = await handler(call.method, call.params || []);
        return { jsonrpc: "2.0", id: call.id, result };
      } catch (error) {
        return { jsonrpc: "2.0", id: call.id, error: { code: -32000, message: error.message } };
      }
    };
    const body = Array.isArray(json) ? await Promise.all(json.map(reply)) : await reply(json);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

test("RPC chain id check and a paid mint scan", async () => {
  const wrong = await listen(async (method) => {
    if (method === "eth_chainId") return "0x1";
    throw new Error(`unexpected ${method}`);
  });
  try {
    const status = await loadStatus(loadConfig({ ZERO_RPC_URL: wrong.url, TREASURY_ADDRESS: treasuryChecksum }));
    assert.equal(status.message, RPC_BUSY);
    assert.equal(status.reachable, false);
    assert.match(status.detail, /Chain ID check failed/);
  } finally {
    wrong.server.close();
  }

  const closed = await loadStatus(loadConfig({ ZERO_RPC_URL: "http://127.0.0.1:1", TREASURY_ADDRESS: treasuryChecksum }));
  assert.equal(closed.message, RPC_BUSY);
  assert.equal(closed.reachable, false);

  const sender = alice;
  const deployInput = inscriptionCalldata(deployOp({ tick: "zins", max: "21000000", lim: "1000", dec: "18" }));
  const goodMint = inscriptionCalldata(mintOp("zins", "1000"));
  const blocks = [
    {
      from: sender,
      to: sender,
      value: "0x0",
      input: deployInput,
    },
    {
      from: sender,
      to: treasury,
      value: "0xde0b6b3a7640000",
      input: goodMint,
    },
    {
      from: bob,
      to: sender,
      value: "0xde0b6b3a7640000",
      input: goodMint,
    },
  ].map((tx, index) => ({
    ...tx,
    hash: "0x" + (index + 1).toString(16).padStart(64, "ab"),
    blockNumber: "0x" + index.toString(16),
    transactionIndex: "0x0",
  }));

  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x2";
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") {
      const index = Number(BigInt(params[0]));
      return { number: params[0], transactions: [blocks[index]] };
    }
    if (method === "eth_getBlockReceipts") {
      const index = Number(BigInt(params[0]));
      return [{ transactionHash: blocks[index].hash, status: "0x1" }];
    }
    if (method === "eth_getTransactionReceipt") {
      return { status: "0x1", transactionHash: params[0] };
    }
    throw new Error(`unexpected ${method}`);
  });

  try {
    const summary = await scanToHead(
      loadConfig({
        ZERO_RPC_URL: rpc.url,
        TREASURY_ADDRESS: treasuryChecksum,
        MINT_PRICE_WEI: DEFAULT_MINT_PRICE_WEI,
        START_BLOCK: "0",
        INDEX_BATCH: "10",
      }),
    );
    assert.equal(summary.mode, "live");
    assert.equal(summary.indexing.done, true);
    assert.equal(summary.mintCount, 1);
    assert.equal(summary.holderCount, 1);
    assert.equal(summary.holders[0].address, sender);
    assert.equal(summary.holders[0].balanceRaw, "1000");
    assert.ok(summary.feed.some((event) => event.reason === "mint must pay the treasury"));
  } finally {
    rpc.server.close();
  }
});

test("unset RPC keeps mint closed and does not invent explorer data", async () => {
  const config = loadConfig({});
  assert.equal(config.rpcUrl, "");
  assert.equal(config.demo, false);
  assert.equal(config.mintPriceWei, "1000000000000000000");
  assert.equal(config.treasury, DEFAULT_TREASURY);
  const status = await loadStatus(config);
  assert.equal(status.message, MINT_SOON);
  assert.equal(status.phase, "soon");
  assert.equal(status.reachable, false);
  assert.equal(status.demo, false);
  assert.equal(status.rpcUrl, "");
  assert.equal(status.walletRpcPath, "");
  const explorer = await loadExplorer(config);
  assert.equal(explorer.demo, false);
  assert.equal(explorer.mode, "syncing");
  assert.equal(explorer.message, "Syncing");
  assert.equal(explorer.data.mintedRaw, "0");
  assert.equal(explorer.data.holderCount, 0);
  assert.equal(JSON.stringify(explorer).includes("2149000"), false);

  const demo = await loadExplorer(loadConfig({ ZINS_DEMO: "1" }));
  assert.equal(demo.demo, true);
  assert.equal(demo.mode, "demo");
  assert.equal(demo.data.mintedRaw, "2149000");
});

test("429 backs off and the explorer does not fall back to demo data", async () => {
  let hits = 0;
  const server = createServer((req, res) => {
    hits += 1;
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 429, message: "too many requests" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const config = loadConfig({ ZERO_RPC_URL: url, TREASURY_ADDRESS: DEFAULT_TREASURY });
  try {
    const first = await loadStatus(config);
    assert.equal(first.message, RPC_BUSY);
    assert.equal(first.reachable, false);
    assert.equal(first.chainIdOk, false);
    const afterFirst = hits;
    const second = await loadStatus(config);
    assert.equal(second.message, RPC_BUSY);
    assert.equal(hits, afterFirst);
    const explorer = await loadExplorer(config);
    assert.equal(explorer.demo, false);
    assert.equal(explorer.mode, "syncing");
    assert.equal(explorer.message, "Syncing");
    assert.equal(explorer.data.mintedRaw, "0");
    assert.equal(explorer.data.holderCount, 0);
    assert.equal(JSON.stringify(explorer).includes("2149000"), false);
    assert.equal(hits, afterFirst);
  } finally {
    server.close();
  }
});
