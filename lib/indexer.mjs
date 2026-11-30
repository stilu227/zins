import { buildDemo, DEMO_MINT_PRICE_WEI, DEMO_TREASURY } from "./demo.mjs";
import { decodeEndpointSend } from "./lzsend.mjs";
import {
  CHAIN_ID,
  ENDPOINT_V2,
  ZINS,
  applyTransaction,
  createState,
  formatZro,
  inscriptionPrefixHex,
  listingsFor,
  lookupAddress,
  projectMarket,
  projectState,
  releaseDue,
} from "./protocol.mjs";
import { mapPool, MINT_SOON, rpcCall, RPC_BUSY } from "./rpc.mjs";

const PREFIX_HEX = inscriptionPrefixHex();
export { MINT_SOON, RPC_BUSY };

const globalStore = globalThis;
if (!globalStore.__zinsIndex) {
  globalStore.__zinsIndex = {
    key: "",
    state: null,
    next: 0,
    head: null,
    ready: false,
    chainOk: false,
    primed: false,
    error: "",
    codes: new Map(),
    lock: null,
  };
}

function session() {
  return globalStore.__zinsIndex;
}

function sessionKey(config) {
  return [config.rpcUrl, config.startBlock, config.treasury, config.mintPriceWei, config.cancelDelay, config.minLot].join("|");
}

function resetSession(config) {
  const current = session();
  current.key = sessionKey(config);
  current.state = createState();
  current.next = config.startBlock;
  current.head = null;
  current.ready = false;
  current.chainOk = false;
  current.primed = false;
  current.error = "";
  current.codes = new Map();
}

function ensureSession(config) {
  const key = sessionKey(config);
  if (session().key !== key) resetSession(config);
  return session();
}

function ctxFrom(config) {
  return {
    treasury: config.treasury,
    mintPriceWei: config.mintPriceWei,
    cancelDelay: config.cancelDelay,
    minLot: config.minLot,
  };
}

function shell(config, extra) {
  return {
    chainId: CHAIN_ID,
    chainIdHex: "0x80ea",
    endpoint: ENDPOINT_V2,
    rpcUrl: "",
    walletRpcPath: extra.reachable ? "/api/rpc" : "",
    rpcConfigured: Boolean(config.rpcUrl),
    explorerBaseUrl: config.explorerBaseUrl,
    treasury: config.treasury || null,
    treasuryConfigured: config.treasuryConfigured,
    mintPriceWei: config.mintPriceWei,
    mintPriceLabel: formatZro(config.mintPriceWei),
    mintAmount: ZINS.lim,
    ...extra,
  };
}

export async function loadStatus(config) {
  if (!config.rpcUrl) {
    return shell(config, {
      phase: "soon",
      reachable: false,
      chainIdOk: false,
      demo: true,
      message: MINT_SOON,
      detail: "The mint button stays off until ZERO_RPC_URL is set and the endpoint answers with chain id 33002.",
    });
  }
  try {
    const id = await rpcCall(config.rpcUrl, "eth_chainId", [], { timeout: 4000, cacheTtl: 30_000 });
    if (BigInt(id) !== BigInt(CHAIN_ID)) {
      return shell(config, {
        phase: "busy",
        reachable: false,
        chainIdOk: false,
        demo: true,
        message: RPC_BUSY,
        detail: `Chain ID check failed (${id}). Expected ${CHAIN_ID}.`,
      });
    }
    await rpcCall(config.rpcUrl, "eth_blockNumber", [], { timeout: 4000, cacheTtl: 15_000 });
    return shell(config, {
      phase: "live",
      reachable: true,
      chainIdOk: true,
      demo: false,
      message: null,
      detail: null,
    });
  } catch (error) {
    const busy = Boolean(error?.busy);
    return shell(config, {
      phase: "busy",
      reachable: false,
      chainIdOk: false,
      demo: true,
      message: RPC_BUSY,
      detail: busy ? "The endpoint is rate limiting or not answering. Reads are paused." : "The RPC did not respond.",
    });
  }
}

function isInteresting(tx) {
  const to = String(tx.to || "").toLowerCase();
  if (to === ENDPOINT_V2) return true;
  const input = String(tx.input || tx.data || "0x");
  const body = input.startsWith("0x") || input.startsWith("0X") ? input.slice(2) : input;
  return body.toLowerCase().startsWith(PREFIX_HEX);
}

async function isContract(current, config, address) {
  const key = String(address || "").toLowerCase();
  if (!key) return false;
  if (current.codes.has(key)) return current.codes.get(key);
  const code = await rpcCall(config.rpcUrl, "eth_getCode", [key, "latest"], { timeout: 8000 });
  const contract = typeof code === "string" && code !== "0x" && code !== "0x0";
  current.codes.set(key, contract);
  return contract;
}

function ingest(state, tx, config) {
  const to = String(tx.to || "").toLowerCase();
  if (to === ENDPOINT_V2) {
    const decoded = decodeEndpointSend(tx.input || tx.data || "0x");
    if (decoded) {
      return applyTransaction(state, { ...tx, lz: decoded }, ctxFrom(config));
    }
  }
  return applyTransaction(state, tx, ctxFrom(config));
}

async function scanBatch(current, config) {
  const headHex = await rpcCall(config.rpcUrl, "eth_blockNumber", [], { timeout: 8000 });
  const head = Number(BigInt(headHex));
  current.head = head;
  const from = Math.max(config.startBlock, current.next);
  if (from > head) {
    current.next = head + 1;
    current.ready = true;
    return;
  }
  const to = Math.min(head, from + config.batch - 1);
  const numbers = [];
  for (let n = from; n <= to; n++) numbers.push(n);

  const blocks = await mapPool(numbers, 2, (n) =>
    rpcCall(config.rpcUrl, "eth_getBlockByNumber", ["0x" + n.toString(16), true], { timeout: 12000 }),
  );
  const receipts = await mapPool(numbers, 2, async (n) => {
    try {
      return await rpcCall(config.rpcUrl, "eth_getBlockReceipts", ["0x" + n.toString(16)], { timeout: 12000 });
    } catch {
      return null;
    }
  });

  for (let i = 0; i < numbers.length; i++) {
    const block = blocks[i];
    if (!block || !Array.isArray(block.transactions)) {
      throw new Error(`Block ${numbers[i]} was not returned`);
    }
    const statusByHash = new Map();
    if (Array.isArray(receipts[i])) {
      for (const receipt of receipts[i]) {
        if (receipt?.transactionHash) statusByHash.set(String(receipt.transactionHash).toLowerCase(), receipt.status);
      }
    }
    const txs = [...block.transactions].filter((tx) => tx && typeof tx !== "string");
    txs.sort((a, b) => Number(BigInt(a.transactionIndex ?? 0)) - Number(BigInt(b.transactionIndex ?? 0)));
    for (const tx of txs) {
      if (!isInteresting(tx)) continue;
      const hash = String(tx.hash || "").toLowerCase();
      let status = statusByHash.get(hash);
      if (status == null) {
        const receipt = await rpcCall(config.rpcUrl, "eth_getTransactionReceipt", [tx.hash], { timeout: 8000 });
        status = receipt?.status;
        if (status == null) throw new Error(`Receipt missing for ${hash}`);
      }
      const contract = await isContract(current, config, tx.from);
      ingest(
        current.state,
        {
          hash: tx.hash,
          from: tx.from,
          to: tx.to,
          value: tx.value,
          input: tx.input || tx.data || "0x",
          blockNumber: Number(BigInt(tx.blockNumber ?? numbers[i])),
          transactionIndex: Number(BigInt(tx.transactionIndex ?? 0)),
          status,
          contract,
        },
        config,
      );
    }
  }
  // Delayed cancels that are due before the next unscanned block return their lots now,
  // so reads between batches show the same state the next block will see.
  releaseDue(current.state, to + 1);
  current.next = to + 1;
  current.ready = current.next > head;
}

async function prime(current, config) {
  if (current.primed && current.chainOk) return true;
  const id = await rpcCall(config.rpcUrl, "eth_chainId", [], { timeout: 4000, cacheTtl: 30_000 });
  await rpcCall(config.rpcUrl, "eth_blockNumber", [], { timeout: 4000, cacheTtl: 15_000 });
  current.chainOk = BigInt(id) === BigInt(CHAIN_ID);
  current.primed = current.chainOk;
  if (!current.chainOk) current.error = `Chain ID check failed (${id}). Expected ${CHAIN_ID}.`;
  return current.chainOk;
}

function indexing(current, config) {
  return {
    startBlock: config.startBlock,
    head: current.head,
    scannedThrough: current.head == null ? null : Math.min(current.head, current.next - 1),
    done: current.ready,
  };
}

function livePayload(config, current) {
  return shell(config, {
    mode: "live",
    demo: false,
    reachable: true,
    chainIdOk: true,
    message: null,
    detail: current.error || null,
    indexing: indexing(current, config),
    data: projectState(current.state),
  });
}

function waitingPayload(config, detail) {
  return {
    ...demoPayload(config),
    phase: "busy",
    message: RPC_BUSY,
    detail: detail || "Live indexing is waiting. The table below is demo data.",
  };
}

export function demoPayload(config) {
  const { view } = buildDemo();
  return shell(config, {
    mode: "demo",
    demo: true,
    reachable: false,
    chainIdOk: false,
    message: null,
    detail:
      `Simulated history. The public Zero RPC is allowlist-only until launch. Demo mints pay 1 ZRO to ${DEMO_TREASURY}.`,
    demoTreasury: DEMO_TREASURY,
    demoMintPriceWei: DEMO_MINT_PRICE_WEI,
    indexing: null,
    data: view,
  });
}

async function withLock(fn) {
  const current = session();
  if (current.lock) return current.lock;
  current.lock = fn().finally(() => {
    current.lock = null;
  });
  return current.lock;
}

export async function loadExplorer(config) {
  if (!config.rpcUrl) return demoPayload(config);
  return withLock(async () => {
    const current = ensureSession(config);
    try {
      const ok = await prime(current, config);
      if (!ok) return waitingPayload(config, current.error);
      if (!current.ready) await scanBatch(current, config);
      current.error = "";
      return livePayload(config, current);
    } catch (error) {
      const detail = error instanceof Error ? error.message : RPC_BUSY;
      current.error = detail;
      if (!current.primed || !current.chainOk || current.next <= config.startBlock) {
        return waitingPayload(config, detail);
      }
      return livePayload(config, current);
    }
  });
}

export async function loadAddress(config, address) {
  const explorer = await loadExplorer(config);
  if (explorer.mode === "error" || !explorer.data) {
    return { ...explorer, lookup: null };
  }
  const state = explorer.mode === "demo" ? buildDemo().state : session().state;
  return { ...explorer, lookup: lookupAddress(state, address) };
}

function marketView(config, state, head, account) {
  const view = projectMarket(state, { head, cancelDelay: config.cancelDelay, minLot: config.minLot });
  view.mine = account ? listingsFor(state, account, { head }) : null;
  return view;
}

export async function loadMarket(config, account = "") {
  const explorer = await loadExplorer(config);
  const live = explorer.mode === "live";
  const state = live ? session().state : buildDemo().state;
  const head = live ? (explorer.indexing?.scannedThrough ?? null) : null;
  const market = marketView(config, state, head, account);
  const lookup = account ? lookupAddress(state, account) : null;
  return {
    mode: explorer.mode,
    demo: explorer.demo,
    message: explorer.message,
    detail: explorer.detail,
    explorerBaseUrl: explorer.explorerBaseUrl,
    walletRpcPath: explorer.walletRpcPath || "",
    reachable: explorer.reachable,
    chainIdOk: explorer.chainIdOk,
    indexing: explorer.indexing,
    synced: live && Boolean(explorer.indexing?.done),
    market,
    account: lookup && lookup.ok ? { address: lookup.address, available: lookup.available, availableRaw: lookup.availableRaw, locked: lookup.locked } : null,
  };
}

// Server-side view of one listing, used right before a buy is signed.
export async function readListing(config, id) {
  const payload = await loadMarket(config);
  if (payload.mode !== "live") return { payload, listing: null };
  const listing = session().state.listings?.[String(id || "").toLowerCase()] || null;
  return { payload, listing };
}

export async function scanToHead(config, { maxBlocks = 20000 } = {}) {
  if (!config.rpcUrl) {
    const demo = demoPayload(config);
    return {
      mode: "demo",
      minted: demo.data.minted,
      mintCount: demo.data.mintCount,
      holderCount: demo.data.holderCount,
      holders: demo.data.holders.slice(0, 15),
      feed: demo.data.feed.slice(0, 15),
    };
  }
  const current = ensureSession(config);
  const ok = await prime(current, config);
  if (!ok) {
    const error = new Error(RPC_BUSY);
    error.detail = current.error;
    throw error;
  }
  const started = current.next;
  while (!current.ready && current.next - started < maxBlocks) {
    await scanBatch(current, config);
  }
  const view = projectState(current.state, { feedLimit: 15, holderLimit: 15 });
  return {
    mode: "live",
    indexing: indexing(current, config),
    minted: view.minted,
    mintCount: view.mintCount,
    holderCount: view.holderCount,
    holders: view.holders,
    feed: view.feed,
  };
}
