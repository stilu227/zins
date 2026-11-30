import assert from "node:assert/strict";
import test from "node:test";
import {
  ZERO_CHAIN,
  buildWalletMintTx,
  bumpGas,
  discoverEthereum,
  ensureZero,
  walletMessage,
} from "../lib/zero-network.mjs";

const FROM = "0xf5A02E1184509445dC9381A60173B3B40F00d5bf";
const DATA =
  "0x646174613a6170706c69636174696f6e2f6a736f6e2c7b2270223a226c7a2d3230222c226f70223a226d696e74222c227469636b223a227a696e73222c22616d74223a2231303030227d";

test("wallet errors that are plain objects keep their code and message", () => {
  const plain = { code: -32602, message: "Invalid parameters: must provide an Ethereum address." };
  assert.match(walletMessage(plain), /-32602/);
  assert.match(walletMessage(plain), /Ethereum address/);
  assert.equal(walletMessage({ code: 4001, message: "User rejected the request." }), "You rejected the request in your wallet.");
  assert.match(walletMessage({ code: -32000, message: "err", data: { message: "execution reverted" } }), /execution reverted/);
  assert.equal(walletMessage({}), "The wallet could not send the transaction.");
});

test("Add Zero uses the public RPC and does not set a block explorer", () => {
  assert.equal(ZERO_CHAIN.chainId, "0x80ea");
  assert.equal(ZERO_CHAIN.chainName, "Zero");
  assert.deepEqual(ZERO_CHAIN.nativeCurrency, { name: "ZRO", symbol: "ZRO", decimals: 18 });
  assert.deepEqual(ZERO_CHAIN.rpcUrls, ["https://public.evm.zero.layerzero.network"]);
  assert.equal("blockExplorerUrls" in ZERO_CHAIN, false);
});

test("a missing chain is added, then the switch is retried", async () => {
  const calls = [];
  const provider = {
    async request({ method, params }) {
      calls.push({ method, params });
      if (method === "wallet_switchEthereumChain" && calls.filter((call) => call.method === method).length === 1) {
        const error = { code: 4902, message: "Unrecognized chain ID 0x80ea" };
        throw error;
      }
      if (method === "eth_chainId") return "0x80ea";
      return null;
    },
  };
  assert.equal(await ensureZero(provider), "0x80ea");
  assert.deepEqual(
    calls.map((call) => call.method),
    ["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_switchEthereumChain", "eth_chainId"],
  );
  assert.deepEqual(calls[1].params, [ZERO_CHAIN]);
  const rejected = [];
  await assert.rejects(
    () =>
      ensureZero({
        async request() {
          rejected.push(1);
          throw { code: 4001, message: "User rejected the request." };
        },
      }),
    (error) => error.code === 4001,
  );
  assert.equal(rejected.length, 1);
});

test("EIP-6963 prefers MetaMask over another injected provider", async () => {
  const other = { name: "other", request() {} };
  const metamask = { name: "mm", isMetaMask: true, request() {} };
  const listeners = new Set();
  globalThis.window = {
    ethereum: other,
    addEventListener(type, fn) {
      if (type === "eip6963:announceProvider") listeners.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.delete(fn);
    },
    dispatchEvent() {
      for (const fn of listeners) {
        fn({ detail: { info: { rdns: "io.other" }, provider: other } });
        fn({ detail: { info: { rdns: "io.metamask" }, provider: metamask } });
      }
      return true;
    },
  };
  try {
    assert.equal(await discoverEthereum(0), metamask);
  } finally {
    delete globalThis.window;
  }
});

test("mint params use the selected account, hex value, and estimate plus 20 percent", async () => {
  assert.equal(bumpGas("0x5eea"), "0x" + ((BigInt("0x5eea") * 120n) / 100n).toString(16));
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.method);
    if (body.method === "eth_estimateGas") {
      assert.equal(body.params[0].from, FROM);
      assert.equal(body.params[0].value, "0xde0b6b3a7640000");
      assert.equal(body.params[0].data, DATA);
      return json({ result: "0x5eea" });
    }
    if (body.method === "eth_getBlockByNumber") {
      return json({ result: { baseFeePerGas: "0xdb58580" } });
    }
    throw new Error(`unexpected ${body.method}`);
  };
  try {
    const tx = await buildWalletMintTx({
      from: FROM,
      to: "0x51cbfeff1290026425d001efb339e0ac95f949e2",
      valueWei: "1000000000000000000",
      data: DATA,
    });
    assert.equal(tx.from, FROM);
    assert.equal(tx.value, "0xde0b6b3a7640000");
    assert.equal(tx.gas, bumpGas("0x5eea"));
    assert.equal("gasPrice" in tx, false);
    assert.equal("chainId" in tx, false);
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === "eth_estimateGas") return json({ result: "0x10" });
    if (body.method === "eth_getBlockByNumber") return json({ result: { number: "0x1" } });
    if (body.method === "eth_gasPrice") return json({ result: "0xdb58580" });
    throw new Error(`unexpected ${body.method}`);
  };
  try {
    const legacy = await buildWalletMintTx({
      from: FROM,
      to: "0x51cbfeff1290026425d001efb339e0ac95f949e2",
      valueWei: "1000000000000000000",
      data: DATA,
    });
    assert.equal(legacy.gasPrice, "0xdb58580");
    assert.equal(legacy.gas, bumpGas("0x10"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function json(body) {
  return { json: async () => ({ jsonrpc: "2.0", id: 1, ...body }) };
}
