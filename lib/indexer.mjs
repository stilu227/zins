import { checkpointApplies, checkpointFloor, loadCheckpoint } from "./checkpoint.mjs";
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
  lookupAddress,
  projectState,
} from "./protocol.mjs";
import { mapPool, MINT_SOON, rpcBatch, rpcCall, RPC_BUSY } from "./rpc.mjs";
import { indexLockKey, indexStateKey, redisClient } from "./store.mjs";

const PREFIX_HEX = inscriptionPrefixHex();
const RETENTION_HINT = 240;
const LOCK_TTL_SEC = 25;
export { MINT_SOON, RPC_BUSY };

const globalStore = globalThis;

function freshSession(key) {
  return {
    key,
    state: null,
    next: 0,
    head: null,
    ready: false,
    chainOk: false,
    primed: false,
    error: "",
    codes: new Map(),
    lock: null,
    hydrated: false,
    seen: new Set(),
    txs: [],
    gaps: [],
    historySource: "memory",
    redisConfigured: false,
  };
}

function sessions() {
  if (!globalStore.__zinsSessions) globalStore.__zinsSessions = new Map();
  return globalStore.__zinsSessions;
}

export function resetIndexSession(config) {
  if (!config) {
    globalStore.__zinsSessions = new Map();
    return;
  }
  sessions().delete(sessionKey(config));
}

function sessionKey(config) {
  const storeId = config.store ? "memory" : "";
  return [config.rpcUrl, config.startBlock, config.treasury, config.mintPriceWei, config.redisUrl || "", storeId].join("|");
}

function ensureSession(config) {
  const key = sessionKey(config);
  const all = sessions();
  if (!all.has(key)) all.set(key, freshSession(key));
  return all.get(key);
}

function storeFor(config) {
  return redisClient(config);
}

function ctxFrom(config) {
  return { treasury: config.treasury, mintPriceWei: config.mintPriceWei };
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
      demo: Boolean(config.demo),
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
        demo: false,
        message: RPC_BUSY,
        detail: `Chain ID check failed (${id}). Expected ${CHAIN_ID}.`,
      });
    }
    await rpcCall(config.rpcUrl, "eth_blockNumber", [], { timeout: 4000, cacheTtl: 0 });
    try {
      await withLock(config, async (current) => {
        await withScanLock(current, config, () => scanForward(current, config, { maxBatches: 2, budgetMs: 8000 }));
      });
    } catch {
      // Chain status is already known. A slow scan must not hide it.
    }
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
      demo: false,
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

function blockHex(n) {
  return "0x" + n.toString(16);
}

export function classifyBlockError(message) {
  const text = String(message || "");
  const match = text.match(/first retained block is (\d+)/i);
  const firstRetained = match ? Number(match[1]) : null;
  const unavailable = /pruned|historical/i.test(text);
  return { unavailable, firstRetained };
}

function storedTx(tx) {
  return {
    hash: String(tx.hash || "").toLowerCase(),
    from: tx.from,
    to: tx.to ?? null,
    value: typeof tx.value === "bigint" ? tx.value.toString() : String(tx.value ?? "0"),
    input: tx.input || tx.data || "0x",
    blockNumber: Number(tx.blockNumber ?? 0),
    transactionIndex: Number(tx.transactionIndex ?? 0),
    status: tx.status ?? "0x1",
    contract: tx.contract === true,
  };
}

function remember(current, tx) {
  const stored = storedTx(tx);
  if (!stored.hash || current.seen.has(stored.hash)) return null;
  current.seen.add(stored.hash);
  current.txs.push(stored);
  return stored;
}

function applyStored(current, txs, config) {
  current.state = createState();
  current.seen = new Set();
  current.txs = [];
  const ordered = [...txs].sort(
    (a, b) => a.blockNumber - b.blockNumber || a.transactionIndex - b.transactionIndex,
  );
  for (const tx of ordered) {
    const stored = remember(current, tx);
    if (!stored) continue;
    ingest(current.state, stored, config);
  }
}

function mergeTxs(base, extra) {
  const map = new Map();
  for (const tx of [...base, ...extra]) {
    const hash = String(tx?.hash || "").toLowerCase();
    if (hash) map.set(hash, tx);
  }
  return [...map.values()];
}

const BIGINT_KEY = "$bigint";

export function serializeState(value) {
  if (typeof value === "bigint") return { [BIGINT_KEY]: value.toString() };
  if (value instanceof Map) {
    return { $map: [...value.entries()].map(([key, item]) => [serializeState(key), serializeState(item)]) };
  }
  if (value instanceof Set) return { $set: [...value].map((item) => serializeState(item)) };
  if (Array.isArray(value)) return value.map((item) => serializeState(item));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === "function" || item === undefined) continue;
      out[key] = serializeState(item);
    }
    return out;
  }
  return value;
}

export function deserializeState(value) {
  if (Array.isArray(value)) return value.map((item) => deserializeState(item));
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === BIGINT_KEY && typeof value[BIGINT_KEY] === "string") return BigInt(value[BIGINT_KEY]);
    if (keys.length === 1 && keys[0] === "$map" && Array.isArray(value.$map)) {
      return new Map(value.$map.map(([key, item]) => [deserializeState(key), deserializeState(item)]));
    }
    if (keys.length === 1 && keys[0] === "$set" && Array.isArray(value.$set)) {
      return new Set(value.$set.map((item) => deserializeState(item)));
    }
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = deserializeState(item);
    return out;
  }
  return value;
}

function rememberTxs(current, txs) {
  current.seen = new Set();
  current.txs = [];
  const ordered = [...txs].sort(
    (a, b) => a.blockNumber - b.blockNumber || a.transactionIndex - b.transactionIndex,
  );
  for (const tx of ordered) remember(current, tx);
}

function applyMissing(current, txs, config) {
  const ordered = [...txs].sort(
    (a, b) => a.blockNumber - b.blockNumber || a.transactionIndex - b.transactionIndex,
  );
  for (const tx of ordered) {
    const hash = String(tx?.hash || "").toLowerCase();
    if (!hash || current.seen.has(hash)) continue;
    const stored = remember(current, tx);
    if (!stored) continue;
    ingest(current.state, stored, config);
  }
}

function recordGap(current, from, to, reason) {
  if (to < from) return;
  const gap = { from, to, reason };
  current.gaps.push(gap);
  if (current.gaps.length > 8) current.gaps.splice(0, current.gaps.length - 8);
  console.warn(`zins index gap: blocks ${gap.from}-${gap.to} skipped (${reason})`);
}

async function fetchBlock(config, n) {
  try {
    const block = await rpcCall(config.rpcUrl, "eth_getBlockByNumber", [blockHex(n), true], { timeout: 12000 });
    if (!block || !Array.isArray(block.transactions)) {
      return { pruned: true, message: `Block ${n} was not returned`, firstRetained: null, blockNumber: n };
    }
    return { pruned: false, block, blockNumber: n };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const info = classifyBlockError(message);
    if (info.unavailable) {
      return { pruned: true, message, firstRetained: info.firstRetained, blockNumber: n };
    }
    throw error;
  }
}

async function binarySearchRetained(config, low, high) {
  let lo = low + 1;
  let hi = high;
  for (let probe = 0; lo < hi && probe < 14; probe++) {
    const mid = Math.floor((lo + hi) / 2);
    const got = await fetchBlock(config, mid);
    if (got.firstRetained && got.firstRetained > low) return got.firstRetained;
    if (got.pruned) lo = mid + 1;
    else hi = mid;
  }
  return hi;
}

async function locateStart(config, from, head) {
  const inspect = async (block) => {
    const got = await fetchBlock(config, block);
    if (!got.pruned) return { start: block };
    if (got.firstRetained && got.firstRetained > block) return { start: got.firstRetained };
    const found = await binarySearchRetained(config, block, head);
    if (found > block) return { start: found };
    throw new Error(got.message || `Block ${block} is not available`);
  };

  if (head - from <= RETENTION_HINT) return inspect(from);

  const near = Math.max(from, head - RETENTION_HINT);
  const nearGot = await fetchBlock(config, near);
  if (nearGot.firstRetained && nearGot.firstRetained > from) return { start: nearGot.firstRetained };
  if (nearGot.pruned) {
    const found = nearGot.firstRetained && nearGot.firstRetained > from
      ? nearGot.firstRetained
      : await binarySearchRetained(config, near, head);
    if (found > from) return { start: found };
    throw new Error(nearGot.message || `Block ${near} is not available`);
  }
  return inspect(from);
}

function jumpCursor(current, config, earliest, head) {
  const floor = checkpointFloor(config.startBlock);
  const resume = Math.min(head + 1, Math.max(current.next, earliest, floor));
  const gapFrom = Math.max(current.next, floor);
  if (resume > gapFrom) recordGap(current, gapFrom, resume - 1, "pruned");
  current.next = Math.max(current.next, resume);
  current.ready = current.next > head;
}

async function ingestBlock(current, config, blockNumber, block, receipts) {
  const statusByHash = new Map();
  if (Array.isArray(receipts)) {
    for (const receipt of receipts) {
      if (receipt?.transactionHash) statusByHash.set(String(receipt.transactionHash).toLowerCase(), receipt.status);
    }
  }
  const txs = [...block.transactions].filter((tx) => tx && typeof tx !== "string");
  txs.sort((a, b) => Number(BigInt(a.transactionIndex ?? 0)) - Number(BigInt(b.transactionIndex ?? 0)));
  for (const tx of txs) {
    if (!isInteresting(tx)) continue;
    const hash = String(tx.hash || "").toLowerCase();
    if (current.seen.has(hash)) continue;
    let status = statusByHash.get(hash);
    if (status == null) {
      const receipt = await rpcCall(config.rpcUrl, "eth_getTransactionReceipt", [tx.hash], { timeout: 8000 });
      status = receipt?.status;
      if (status == null) throw new Error(`Receipt missing for ${hash}`);
    }
    const contract = await isContract(current, config, tx.from);
    const normalized = {
      hash: tx.hash,
      from: tx.from,
      to: tx.to,
      value: tx.value,
      input: tx.input || tx.data || "0x",
      blockNumber: Number(BigInt(tx.blockNumber ?? blockNumber)),
      transactionIndex: Number(BigInt(tx.transactionIndex ?? 0)),
      status,
      contract,
    };
    const stored = remember(current, normalized);
    if (!stored) continue;
    ingest(current.state, stored, config);
  }
}

function asBlock(n, item) {
  if (!item || item.error || !item.result || !Array.isArray(item.result.transactions)) {
    const message = item?.error?.message || `Block ${n} was not returned`;
    const info = classifyBlockError(message);
    return { pruned: true, message, firstRetained: info.firstRetained, blockNumber: n };
  }
  return { pruned: false, block: item.result, blockNumber: n };
}

async function fetchBlockRange(config, numbers) {
  try {
    const items = await rpcBatch(
      config.rpcUrl,
      numbers.map((n) => ({ method: "eth_getBlockByNumber", params: [blockHex(n), true] })),
    );
    return items.map((item, index) => asBlock(numbers[index], item));
  } catch {
    return mapPool(numbers, 8, (n) => fetchBlock(config, n));
  }
}

async function fetchReceiptRange(config, numbers) {
  try {
    const items = await rpcBatch(
      config.rpcUrl,
      numbers.map((n) => ({ method: "eth_getBlockReceipts", params: [blockHex(n)] })),
    );
    return items.map((item) => (item && !item.error && Array.isArray(item.result) ? item.result : null));
  } catch {
    return mapPool(numbers, 8, async (n) => {
      try {
        return await rpcCall(config.rpcUrl, "eth_getBlockReceipts", [blockHex(n)], { timeout: 12000, cacheTtl: 0 });
      } catch {
        return null;
      }
    });
  }
}

async function scanBatch(current, config) {
  const headHex = await rpcCall(config.rpcUrl, "eth_blockNumber", [], { timeout: 8000, cacheTtl: 0 });
  const head = Number(BigInt(headHex));
  current.head = head;
  if (current.next < checkpointFloor(config.startBlock)) current.next = checkpointFloor(config.startBlock);
  if (current.next > head) {
    current.next = head + 1;
    current.ready = true;
    return;
  }

  const located = await locateStart(config, current.next, head);
  if (located.start > current.next) jumpCursor(current, config, located.start, head);
  if (current.ready || current.next > head) {
    current.ready = current.next > head;
    return;
  }

  const from = current.next;
  const to = Math.min(head, from + config.batch - 1);
  const numbers = [];
  for (let n = from; n <= to; n++) numbers.push(n);
  const fetched = await fetchBlockRange(config, numbers);
  const prunedAt = fetched.findIndex((item) => item.pruned);
  const usable = prunedAt === -1 ? fetched.length : prunedAt;
  const usableNumbers = numbers.slice(0, usable);
  const receipts = await fetchReceiptRange(config, usableNumbers);
  for (let i = 0; i < usable; i++) {
    await ingestBlock(current, config, numbers[i], fetched[i].block, receipts[i]);
    current.next = numbers[i] + 1;
  }
  if (prunedAt !== -1) {
    const failed = fetched[prunedAt];
    const earliest = failed.firstRetained && failed.firstRetained > numbers[prunedAt]
      ? failed.firstRetained
      : await binarySearchRetained(config, numbers[prunedAt], head);
    if (earliest > current.next) jumpCursor(current, config, earliest, head);
    else throw new Error(failed.message || `Block ${numbers[prunedAt]} is not available`);
    return;
  }
  current.ready = current.next > head;
}

async function scanForward(current, config, { maxBatches = 2, budgetMs = 8000 } = {}) {
  const started = Date.now();
  let batches = 0;
  while (batches < maxBatches && Date.now() - started < budgetMs) {
    const before = current.next;
    await scanBatch(current, config);
    batches += 1;
    if (current.ready && current.next === before) break;
    if (current.ready) break;
  }
}

async function hydrate(current, config) {
  if (current.hydrated) return;
  const redis = storeFor(config);
  current.redisConfigured = Boolean(redis);
  let saved = null;
  if (redis) {
    try {
      saved = await redis.get(indexStateKey(config));
    } catch (error) {
      current.error = error instanceof Error ? error.message : "Redis could not be read";
      saved = null;
    }
  }
  const savedOk = Boolean(saved && saved.v === 1 && Number.isInteger(saved.scannedThrough) && Array.isArray(saved.txs));
  if (savedOk) {
    const seed = checkpointApplies(config.startBlock) ? loadCheckpoint().transactions : [];
    const txs = mergeTxs(seed, saved.txs);
    if (saved.state && typeof saved.state === "object") {
      const restored = deserializeState(saved.state);
      current.state = restored && typeof restored === "object" ? restored : createState();
      if (!current.state.tokens || typeof current.state.tokens !== "object") current.state.tokens = {};
      if (!Array.isArray(current.state.feed)) current.state.feed = [];
      rememberTxs(current, saved.txs);
      applyMissing(current, seed, config);
    } else {
      applyStored(current, txs, config);
    }
    current.next = Math.max(saved.scannedThrough + 1, checkpointFloor(config.startBlock));
    current.gaps = Array.isArray(saved.gaps) ? saved.gaps.slice(-8) : [];
    current.historySource = "redis";
    current.hydrated = true;
    return;
  }
  if (checkpointApplies(config.startBlock)) {
    applyStored(current, loadCheckpoint().transactions, config);
    current.next = loadCheckpoint().scannedThrough + 1;
    current.historySource = "checkpoint";
    current.hydrated = true;
    return;
  }
  current.state = createState();
  current.seen = new Set();
  current.txs = [];
  current.next = config.startBlock;
  current.historySource = "memory";
  current.hydrated = true;
}

async function persist(current, config) {
  if (!current.hydrated) return;
  const redis = storeFor(config);
  if (!redis) return;
  try {
    await redis.set(indexStateKey(config), {
      v: 1,
      scannedThrough: current.next - 1,
      txs: current.txs,
      gaps: current.gaps,
      state: serializeState(current.state),
    });
    current.historySource = "redis";
  } catch (error) {
    current.error = error instanceof Error ? error.message : "Redis could not be saved";
  }
}

async function acquireLock(redis, config) {
  const token = globalThis.crypto.randomUUID();
  const result = await redis.set(indexLockKey(config), token, { nx: true, ex: LOCK_TTL_SEC });
  if (result !== "OK") return null;
  return token;
}

async function releaseLock(redis, config, token) {
  try {
    const current = await redis.get(indexLockKey(config));
    if (current === token) await redis.del(indexLockKey(config));
  } catch {
    // The TTL drops the lock if this instance dies.
  }
}

async function withScanLock(current, config, work) {
  await hydrate(current, config);
  const redis = storeFor(config);
  const token = redis ? await acquireLock(redis, config) : null;
  if (redis && !token) return { skipped: true };
  try {
    await work();
  } finally {
    if (redis && token) await releaseLock(redis, config, token);
    await persist(current, config);
  }
  return { skipped: false };
}

async function prime(current, config) {
  if (current.primed && current.chainOk) return true;
  const id = await rpcCall(config.rpcUrl, "eth_chainId", [], { timeout: 4000, cacheTtl: 30_000 });
  await rpcCall(config.rpcUrl, "eth_blockNumber", [], { timeout: 4000, cacheTtl: 0 });
  current.chainOk = BigInt(id) === BigInt(CHAIN_ID);
  current.primed = current.chainOk;
  if (!current.chainOk) current.error = `Chain ID check failed (${id}). Expected ${CHAIN_ID}.`;
  return current.chainOk;
}

function historyNote(current) {
  if (current.historySource !== "checkpoint") return null;
  if (current.error && current.redisConfigured) {
    return "History is from the checkpoint. Redis could not be reached.";
  }
  return "History is from the checkpoint. Connect Upstash Redis to persist the index.";
}

function indexing(current, config) {
  const gap = current.gaps.length ? current.gaps[current.gaps.length - 1] : null;
  const scannedThrough = current.head == null ? Math.max(config.startBlock, current.next - 1) : Math.min(current.head, current.next - 1);
  return {
    startBlock: config.startBlock,
    head: current.head,
    scannedThrough,
    done: current.ready,
    historySource: current.historySource,
    note: historyNote(current),
    gapWarning: gap ? `Skipped blocks ${gap.from}–${gap.to} (${gap.reason}).` : null,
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

function hasHistory(current) {
  if (!current?.hydrated || !current.state) return false;
  if (current.historySource === "checkpoint" || current.historySource === "redis") return true;
  return current.txs.length > 0 || current.state.feed.length > 0;
}

function syncingPayload(config, { phase = "busy", message = "Syncing", detail = null, reachable = false, chainIdOk = false } = {}) {
  return shell(config, {
    mode: "syncing",
    demo: false,
    reachable,
    chainIdOk,
    phase,
    message,
    detail,
    indexing: {
      startBlock: config.startBlock,
      head: null,
      scannedThrough: null,
      done: false,
      historySource: "memory",
      note: null,
      gapWarning: null,
    },
    data: projectState(createState()),
  });
}

function waitingPayload(config, detail) {
  if (!config.demo) {
    return syncingPayload(config, {
      phase: "busy",
      message: "Syncing",
      detail: detail || RPC_BUSY,
    });
  }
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
      "Simulated history. The public Zero RPC is allowlist-only until launch.",
    demoTreasury: DEMO_TREASURY,
    demoMintPriceWei: DEMO_MINT_PRICE_WEI,
    indexing: null,
    data: view,
  });
}

async function withLock(config, fn) {
  const current = ensureSession(config);
  const previous = current.lock || Promise.resolve();
  const run = previous.then(async () => {
    try {
      return await fn(current);
    } finally {
      if (current.lock === run) current.lock = null;
    }
  });
  current.lock = run;
  return run;
}

export async function loadExplorer(config) {
  if (!config.rpcUrl) {
    if (config.demo) return demoPayload(config);
    return syncingPayload(config, {
      phase: "soon",
      message: "Syncing",
      detail: "The explorer stays empty until ZERO_RPC_URL is set.",
      reachable: false,
      chainIdOk: false,
    });
  }
  return withLock(config, async (current) => {
    let primed = false;
    try {
      primed = await prime(current, config);
      if (!primed) current.error = current.error || RPC_BUSY;
    } catch (error) {
      primed = false;
      current.error = error instanceof Error ? error.message : RPC_BUSY;
    }
    try {
      if (primed) {
        await withScanLock(current, config, async () => {
          current.error = "";
          await scanForward(current, config, { maxBatches: 2, budgetMs: 8000 });
        });
      } else if (!current.hydrated) {
        await hydrate(current, config);
      }
    } catch (error) {
      current.error = error instanceof Error ? error.message : RPC_BUSY;
      if (!current.hydrated) {
        try {
          await hydrate(current, config);
        } catch {
          // Stay on the syncing payload when nothing real is available.
        }
      }
    }
    if (hasHistory(current)) return livePayload(config, current);
    if (config.demo) return waitingPayload(config, current.error);
    return syncingPayload(config, {
      phase: primed ? "live" : "busy",
      message: "Syncing",
      detail: current.error || "The indexer has not recorded any inscriptions yet.",
      reachable: primed,
      chainIdOk: current.chainOk,
    });
  });
}

export async function loadAddress(config, address) {
  const explorer = await loadExplorer(config);
  if (explorer.mode === "error" || !explorer.data) {
    return { ...explorer, lookup: null };
  }
  const state = explorer.mode === "demo" ? buildDemo().state : ensureSession(config).state || createState();
  return { ...explorer, lookup: lookupAddress(state, address) };
}

export async function scanToHead(config, { maxBlocks = 20000, budgetMs = 20000 } = {}) {
  if (!config.rpcUrl) {
    if (!config.demo) {
      return { mode: "syncing", minted: "0", mintCount: 0, holderCount: 0, holders: [], feed: [] };
    }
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
  return withLock(config, async (current) => {
    const ok = await prime(current, config);
    if (!ok) {
      const error = new Error(RPC_BUSY);
      error.detail = current.error;
      throw error;
    }
    const startedAt = Date.now();
    let skipped = false;
    const locked = await withScanLock(current, config, async () => {
      const started = current.next;
      while (current.next - started < maxBlocks && Date.now() - startedAt < budgetMs) {
        const before = current.next;
        await scanBatch(current, config);
        if (current.ready && current.next === before) break;
        if (current.ready) break;
      }
    });
    skipped = locked.skipped;
    const view = projectState(current.state, { feedLimit: 15, holderLimit: 15 });
    return {
      mode: "live",
      skipped,
      indexing: indexing(current, config),
      minted: view.minted,
      mintCount: view.mintCount,
      holderCount: view.holderCount,
      holders: view.holders,
      feed: view.feed,
    };
  });
}
