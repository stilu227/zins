import assert from "node:assert/strict";
import test from "node:test";
import {
  NO_WALLET,
  RPC_BUSY_LATER,
  WALLET_RDNS_KEY,
  ZERO_CHAIN,
  availableWallet,
  buildWalletMintTx,
  bumpGas,
  bumpGasPrice,
  chooseWallet,
  clearChosenWallet,
  discoverEthereum,
  discoverWallets,
  ensureZero,
  rememberedWalletRdns,
  sendMintTransaction,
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
  assert.equal(
    walletMessage({ code: -32603, message: "Internal JSON-RPC error" }),
    RPC_BUSY_LATER,
  );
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

test("wallet copy is not tied to one extension", () => {
  assert.equal(NO_WALLET.includes("MetaMask"), false);
  assert.match(NO_WALLET, /wallet/i);
});

test("EIP-6963 lists every announced wallet and does not prefer one", async () => {
  const announced = [
    ["io.rabby", "Rabby"],
    ["io.zerion.wallet", "Zerion"],
    ["com.okex.wallet", "OKX Wallet"],
    ["com.coinbase.wallet", "Coinbase Wallet"],
    ["app.phantom", "Phantom"],
    ["com.brave.wallet", "Brave Wallet"],
    ["io.metamask", "MetaMask"],
  ].map(([rdns, name]) => ({
    info: { rdns, name, icon: `data:image/svg+xml,${rdns}` },
    provider: { rdns, request() {} },
  }));
  installDom({
    ethereum: announced[6].provider,
    announce: [...announced, announced[6]],
  });
  try {
    const wallets = await discoverWallets(0);
    assert.deepEqual(
      wallets.map((wallet) => wallet.rdns),
      announced.map((detail) => detail.info.rdns),
    );
    assert.deepEqual(
      wallets.map((wallet) => wallet.name),
      announced.map((detail) => detail.info.name),
    );
    assert.equal(wallets[0].icon, "data:image/svg+xml,io.rabby");
    assert.equal(wallets[0].provider, announced[0].provider);
    assert.equal(wallets.length, 7);
    assert.equal(availableWallet(wallets), null);
    assert.equal(await discoverEthereum(0), null);
  } finally {
    restoreDom();
  }
});

test("one announced wallet is used, and window.ethereum is not added beside it", async () => {
  const rabby = { request() {} };
  const injected = { request() {} };
  installDom({
    ethereum: injected,
    announce: [{ info: { rdns: "io.rabby", name: "Rabby", icon: "data:image/png,rabby" }, provider: rabby }],
  });
  try {
    const wallets = await discoverWallets(0);
    assert.equal(wallets.length, 1);
    assert.equal(wallets[0].name, "Rabby");
    assert.equal(availableWallet(wallets)?.provider, rabby);
    assert.equal(await discoverEthereum(0), rabby);
  } finally {
    restoreDom();
  }
});

test("no announcement falls back to window.ethereum as Browser wallet", async () => {
  const injected = { request() {} };
  installStorage();
  installDom({ ethereum: injected, announce: [] });
  try {
    const wallets = await discoverWallets(0);
    assert.equal(wallets.length, 1);
    assert.equal(wallets[0].name, "Browser wallet");
    assert.equal(wallets[0].provider, injected);
    assert.equal(await discoverEthereum(0), injected);
    assert.equal(chooseWallet(wallets[0]), injected);
    assert.equal(localStorage.getItem(WALLET_RDNS_KEY), wallets[0].rdns);
    clearChosenWallet();
    localStorage.setItem(WALLET_RDNS_KEY, wallets[0].rdns);
    assert.equal(await discoverEthereum(0), injected);
  } finally {
    restoreDom();
  }
});

test("nothing injected yields no wallet", async () => {
  installDom({ ethereum: null, announce: [] });
  try {
    assert.deepEqual(await discoverWallets(0), []);
    assert.equal(await discoverEthereum(0), null);
    assert.equal(availableWallet([]), null);
  } finally {
    restoreDom();
  }
});

test("remembered rdns reconnects to that wallet until disconnect", async () => {
  const rabby = { request() {} };
  const metamask = { isMetaMask: true, request() {} };
  installStorage();
  installDom({
    ethereum: metamask,
    announce: [
      { info: { rdns: "io.rabby", name: "Rabby", icon: "data:image/svg+xml,r" }, provider: rabby },
      { info: { rdns: "io.metamask", name: "MetaMask", icon: "data:image/svg+xml,m" }, provider: metamask },
    ],
  });
  try {
    localStorage.setItem(WALLET_RDNS_KEY, "io.rabby");
    assert.equal(rememberedWalletRdns(), "io.rabby");
    const wallets = await discoverWallets(0);
    assert.equal(availableWallet(wallets)?.provider, rabby);
    assert.equal(await discoverEthereum(0), rabby);
    assert.equal(chooseWallet(wallets[1]), metamask);
    assert.equal(localStorage.getItem(WALLET_RDNS_KEY), "io.metamask");
    assert.equal(await discoverEthereum(0), metamask);
    clearChosenWallet();
    assert.equal(localStorage.getItem(WALLET_RDNS_KEY), null);
    assert.equal(rememberedWalletRdns(), null);
    assert.equal(availableWallet(wallets), null);
    assert.equal(await discoverEthereum(0), null);
  } finally {
    restoreDom();
  }
});

test("a remembered wallet that is gone does not block the only remaining one", async () => {
  const rabby = { request() {} };
  installStorage();
  installDom({
    announce: [{ info: { rdns: "io.rabby", name: "Rabby", icon: "" }, provider: rabby }],
  });
  try {
    localStorage.setItem(WALLET_RDNS_KEY, "io.metamask");
    const wallets = await discoverWallets(0);
    assert.equal(availableWallet(wallets)?.provider, rabby);
    assert.equal(await discoverEthereum(0), rabby);
  } finally {
    restoreDom();
  }
});

test("mint params use the selected account, hex value, and estimate plus 20 percent", async () => {
  assert.equal(bumpGas("0x5eea"), "0x" + ((BigInt("0x5eea") * 120n) / 100n).toString(16));
  assert.equal(bumpGas("0x1000000"), "0x" + (500_000).toString(16));
  assert.equal(bumpGasPrice("0xdb58580"), "0x" + ((BigInt("0xdb58580") * 115n) / 100n).toString(16));
  assert.equal(bumpGasPrice("0x2540be400"), "0x2540be400");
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
    if (body.method === "eth_gasPrice") return json({ result: "0xdb58580" });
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
    assert.equal(tx.gasPrice, bumpGasPrice("0xdb58580"));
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
    assert.equal(legacy.gasPrice, bumpGasPrice("0xdb58580"));
    assert.equal(legacy.gas, bumpGas("0x10"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("estimateGas retries a busy RPC and then succeeds", async () => {
  let estimates = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === "eth_estimateGas") {
      estimates += 1;
      if (estimates < 3) return json({ error: { code: -32603, message: "Internal JSON-RPC error" } });
      return json({ result: "0x10" });
    }
    if (body.method === "eth_getBlockByNumber") return json({ result: { baseFeePerGas: "0x1" } });
    throw new Error(`unexpected ${body.method}`);
  };
  try {
    const tx = await buildWalletMintTx({
      from: FROM,
      to: "0x51cbfeff1290026425d001efb339e0ac95f949e2",
      valueWei: "1000000000000000000",
      data: DATA,
      delays: [0, 0, 0],
    });
    assert.equal(estimates, 3);
    assert.equal(tx.gas, bumpGas("0x10"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a failed gas estimate uses the fixed fallback and a bounded gas price", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === "eth_estimateGas") return json({ error: { code: -32000, message: "estimate failed" } });
    if (body.method === "eth_gasPrice") return json({ error: { code: -32000, message: "price failed" } });
    throw new Error(`unexpected ${body.method}`);
  };
  try {
    const tx = await buildWalletMintTx({
      from: FROM,
      to: "0x51cbfeff1290026425d001efb339e0ac95f949e2",
      valueWei: "1000000000000000000",
      data: DATA,
      delays: [0, 0, 0],
    });
    assert.equal(tx.gas, "0x" + (100_000).toString(16));
    assert.equal(tx.gasPrice, "0x" + (264_500_000).toString(16));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a mint send retries only before a hash exists and the nonce is unchanged", async () => {
  const tx = {
    from: FROM,
    to: "0x51cbfeff1290026425d001efb339e0ac95f949e2",
    value: "0xde0b6b3a7640000",
    data: DATA,
    gas: "0x10",
  };
  const hash = "0x" + "ab".repeat(32);
  const retry = { attempts: 4, delays: [0, 0, 0] };

  let sends = 0;
  let nonce = 5;
  const sameNonce = {
    async request({ method }) {
      if (method === "eth_getTransactionCount") return "0x" + nonce.toString(16);
      if (method === "eth_sendTransaction") {
        sends += 1;
        if (sends === 1) throw { code: -32603, message: "Internal JSON-RPC error" };
        return hash;
      }
      throw new Error(method);
    },
  };
  assert.equal(await sendMintTransaction({ provider: sameNonce, tx, ...retry }), hash);
  assert.equal(sends, 2);

  sends = 0;
  const firstHash = {
    async request({ method }) {
      if (method === "eth_getTransactionCount") return "0x5";
      if (method === "eth_sendTransaction") {
        sends += 1;
        return hash;
      }
      throw new Error(method);
    },
  };
  assert.equal(await sendMintTransaction({ provider: firstHash, tx, ...retry }), hash);
  assert.equal(sends, 1);

  sends = 0;
  const moved = {
    async request({ method }) {
      if (method === "eth_getTransactionCount") return sends === 0 ? "0x5" : "0x6";
      if (method === "eth_sendTransaction") {
        sends += 1;
        throw { code: -32603, message: "Internal JSON-RPC error" };
      }
      throw new Error(method);
    },
  };
  await assert.rejects(
    () => sendMintTransaction({ provider: moved, tx, ...retry }),
    (error) => error.pendingMint === true,
  );
  assert.equal(sends, 1);

  sends = 0;
  const rejected = {
    async request({ method }) {
      if (method === "eth_getTransactionCount") return "0x5";
      if (method === "eth_sendTransaction") {
        sends += 1;
        throw { code: 4001, message: "User rejected the request." };
      }
      throw new Error(method);
    },
  };
  await assert.rejects(
    () => sendMintTransaction({ provider: rejected, tx, ...retry }),
    (error) => error.code === 4001,
  );
  assert.equal(sends, 1);
});

function installDom({ ethereum = null, announce = [] } = {}) {
  const listeners = new Set();
  globalThis.window = {
    ethereum,
    addEventListener(type, fn) {
      if (type === "eip6963:announceProvider") listeners.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.delete(fn);
    },
    dispatchEvent() {
      for (const fn of listeners) {
        for (const detail of announce) fn({ detail });
      }
      return true;
    },
  };
}

function installStorage() {
  const map = new Map();
  globalThis.localStorage = {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function restoreDom() {
  clearChosenWallet();
  delete globalThis.window;
  delete globalThis.localStorage;
}

function json(body) {
  return { json: async () => ({ jsonrpc: "2.0", id: 1, ...body }) };
}
