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
  parseWei,
  projectState,
} from "./protocol.mjs";
import { mapPool, MINT_SOON, rpcBatch, rpcCall, RPC_BUSY } from "./rpc.mjs";
import { indexLockKey, indexStateKey, redisClient } from "./store.mjs";

const PREFIX_HEX = inscriptionPrefixHex();
const RETENTION_HINT = 240;
const LOCK_TTL_SEC = 40;
const TX_INTRINSIC_GAS = 21000n;
// Caught-up snapshots are reused so explorer polls do not take the lock.
// Two minutes stays inside the public RPC's ~10 minute prune window.
export const SNAPSHOT_FRESH_MS = 120_000;
const REDIS_BACKOFF_MS = 60_000;
const LOCK_MISS_MS = 20_000;

const UNLOCK_SCRIPT = `-- zins-unlock
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

const SAVE_AND_UNLOCK_SCRIPT = `-- zins-save
if redis.call("get", KEYS[1]) == ARGV[1] then
  redis.call("set", KEYS[2], ARGV[2])
  redis.call("del", KEYS[1])
  return 1
end
return 0
`;

// A transaction in a canonical block already passed the client's inclusion check.
// The only way a value transfer to an EOA then fails is by running out of gas.
// An EOA runs no code, so gas limit >= 21000 + calldata cost means it succeeded.
export function intrinsicGas(input) {
  const body = String(input || "0x").replace(/^0x/i, "");
  if (body.length % 2 !== 0 || /[^0-9a-f]/i.test(body)) return null;
  let gas = TX_INTRINSIC_GAS;
  for (let i = 0; i < body.length; i += 2) {
    gas += body.slice(i, i + 2).toLowerCase() === "00" ? 4n : 16n;
  }
  return gas;
}

export function eoaTransferCoversGas(tx, { treasury, recipientIsContract }) {
  const to = String(tx?.to || "").toLowerCase();
  const expected = String(treasury || "").toLowerCase();
  if (!expected || to !== expected || recipientIsContract) return false;
  const value = parseWei(tx?.value);
  if (value == null || value <= 0n) return false;
  const gas = parseWei(tx?.gas ?? tx?.gasLimit);
  const floor = intrinsicGas(tx?.input || tx?.data || "0x");
  if (gas == null || floor == null) return false;
  return gas >= floor;
}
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
    updatedAt: 0,
    redisBlockedUntil: 0,
    redisError: "",
    lockMissUntil: 0,
  };
}

function sessions() {
  if (!globalStore.__zinsSessions) globalStore.__zinsSessions = new Map();
  return globalStore.__zinsSessions;
}

export function resetIndexSession(config) {
  if (!config) {
    globalStore.__zinsSessions = new Map();
    globalStore.__zinsSnapshotCache = new Map();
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
    // With Redis, mint-page status must not take the scan lock. The snapshot
    // and /api/index advance the cursor. Without Redis, this process still scans.
    if (!storeFor(config)) {
      try {
        await withLock(config, async (current) => {
          await withScanLock(
            current,
            config,
            () => catchUp(current, config, { maxBlocks: 48, budgetMs: 8000 }),
            { force: true },
          );
        });
      } catch {
        // Chain status is already known. A slow scan must not hide it.
      }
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
  if (!current.txs.some((item) => item.hash === stored.hash)) current.txs.push(stored);
  return current.txs.find((item) => item.hash === stored.hash) || stored;
}

const TOKEN_FIELDS = new Set([
  "tick",
  "max",
  "lim",
  "dec",
  "maxBase",
  "limBase",
  "minted",
  "mintCount",
  "deployer",
  "deployTx",
  "balances",
]);

function restoreExtras(next, previous) {
  if (!previous || typeof previous !== "object") return;
  for (const [key, value] of Object.entries(previous)) {
    if (key === "tokens" || key === "feed") continue;
    if (!(key in next)) next[key] = value;
  }
  if (!previous.tokens || typeof previous.tokens !== "object" || !next.tokens) return;
  for (const [tick, token] of Object.entries(previous.tokens)) {
    if (!token || typeof token !== "object" || !next.tokens[tick]) continue;
    for (const [key, value] of Object.entries(token)) {
      if (TOKEN_FIELDS.has(key) || key in next.tokens[tick]) continue;
      next.tokens[tick][key] = value;
    }
  }
}

function parkTx(current, tx) {
  const stored = storedTx(tx);
  if (!stored.hash || current.seen.has(stored.hash)) return false;
  if (!current.txs.some((item) => item.hash === stored.hash)) current.txs.push(stored);
  return true;
}

// Transactions below the cursor are already behind the scanner, including ones
// recovered from a checkpoint or a submitted hash. Later ones stay parked so a
// block scan can apply them in chain order, or a prune jump can apply them
// when their block is skipped.
function adoptTxs(current, txs, config, next, previous) {
  const ordered = [...txs].sort(
    (a, b) => Number(a.blockNumber) - Number(b.blockNumber) || Number(a.transactionIndex) - Number(b.transactionIndex),
  );
  const matured = ordered.filter((tx) => Number(tx.blockNumber) < next);
  const parked = ordered.filter((tx) => Number(tx.blockNumber) >= next);
  applyStored(current, matured, config);
  for (const tx of parked) parkTx(current, tx);
  if (previous) restoreExtras(current.state, previous);
}

function applyParked(current, config, from, to) {
  if (!current.state) current.state = createState();
  const parked = current.txs
    .filter((tx) => {
      const hash = String(tx?.hash || "").toLowerCase();
      const block = Number(tx?.blockNumber);
      return hash && !current.seen.has(hash) && block >= from && block <= to;
    })
    .sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber) || Number(a.transactionIndex) - Number(b.transactionIndex));
  for (const tx of parked) {
    const stored = remember(current, tx);
    if (!stored) continue;
    ingest(current.state, stored, config);
  }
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

function recordGap(current, from, to, reason) {
  if (to < from) return;
  const gap = { from, to, reason };
  current.gaps.push(gap);
  if (current.gaps.length > 8) current.gaps.splice(0, current.gaps.length - 8);
  console.warn(`zins index gap: blocks ${gap.from}-${gap.to} skipped (${reason})`);
}

async function fetchBlock(config, n) {
  try {
    const block = await rpcCall(config.rpcUrl, "eth_getBlockByNumber", [blockHex(n), true], { timeout: 12000, cacheTtl: 0 });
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
  if (resume > gapFrom) {
    recordGap(current, gapFrom, resume - 1, "pruned");
    applyParked(current, config, gapFrom, resume - 1);
  }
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
      let receipt = null;
      try {
        receipt = await rpcCall(config.rpcUrl, "eth_getTransactionReceipt", [tx.hash], { timeout: 8000, cacheTtl: 0 });
      } catch {
        receipt = null;
      }
      status = receipt?.status;
      if (status == null) {
        const recipientIsContract = await isContract(current, config, tx.to);
        if (eoaTransferCoversGas(tx, { treasury: config.treasury, recipientIsContract })) status = "0x1";
        else throw new Error(`Receipt missing for ${hash}`);
      }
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
    // A busy -32603 is not a prune. Retry that block on its own.
    if (item?.error && !info.unavailable) return { retry: true, message, blockNumber: n };
    return { pruned: true, message, firstRetained: info.firstRetained, blockNumber: n };
  }
  return { pruned: false, block: item.result, blockNumber: n };
}

async function fetchBlockRange(config, numbers) {
  let parsed;
  try {
    const items = await rpcBatch(
      config.rpcUrl,
      numbers.map((n) => ({ method: "eth_getBlockByNumber", params: [blockHex(n), true] })),
    );
    parsed = items.map((item, index) => asBlock(numbers[index], item));
  } catch {
    return mapPool(numbers, 4, (n) => fetchBlock(config, n));
  }
  const retryAt = parsed.map((item, index) => (item.retry ? index : -1)).filter((index) => index >= 0);
  if (!retryAt.length) return parsed;
  const retried = await mapPool(retryAt, 4, (index) => fetchBlock(config, numbers[index]));
  retryAt.forEach((index, position) => {
    parsed[index] = retried[position];
  });
  return parsed;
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
  current.ready = false;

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
    applyParked(current, config, numbers[i], numbers[i]);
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

const READ_BUDGET_MS = 8000;
const READ_MAX_BLOCKS = 512;

async function catchUp(current, config, { budgetMs = READ_BUDGET_MS, maxBlocks = READ_MAX_BLOCKS } = {}) {
  const startedAt = Date.now();
  let scanned = 0;
  const batchCap = config.batch || 24;
  while (Date.now() - startedAt < budgetMs && scanned < maxBlocks) {
    const cursor = current.next;
    await scanBatch(current, config);
    // A prune jump moves the cursor across blocks that were not read.
    scanned += Math.min(Math.max(0, current.next - cursor), batchCap);
    if (current.ready && current.head != null && current.next > current.head) break;
    if (current.next === cursor) break;
  }
}

function snapshotCache() {
  if (!globalStore.__zinsSnapshotCache) globalStore.__zinsSnapshotCache = new Map();
  return globalStore.__zinsSnapshotCache;
}

function rememberSnapshot(config, saved) {
  try {
    snapshotCache().set(sessionKey(config), JSON.parse(JSON.stringify(saved)));
  } catch {
    // A snapshot that cannot be cloned stays in the live session only.
  }
}

function savedOk(saved) {
  return Boolean(saved && saved.v === 1 && Number.isInteger(saved.scannedThrough) && Array.isArray(saved.txs));
}

function snapshotFresh(current, now = Date.now()) {
  if (!current?.hydrated || !current.state || !current.ready) return false;
  if (current.head == null || current.next <= current.head) return false;
  if (!current.updatedAt) return false;
  return now - current.updatedAt < SNAPSHOT_FRESH_MS;
}

function redisBlocked(current, now = Date.now()) {
  return Boolean(current.redisBlockedUntil && now < current.redisBlockedUntil);
}

function noteRedisError(current, error) {
  const message = error instanceof Error ? error.message : "Redis could not be reached";
  current.redisError = message;
  current.redisBlockedUntil = Date.now() + REDIS_BACKOFF_MS;
  console.warn(`zins redis: ${message}`);
  if (current.historySource !== "redis") current.error = message;
}

function hydrateLocal(current, config) {
  if (checkpointApplies(config.startBlock)) {
    const next = loadCheckpoint().scannedThrough + 1;
    adoptTxs(current, loadCheckpoint().transactions, config, next, null);
    current.next = next;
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

function adoptFallback(current, config) {
  const cached = snapshotCache().get(sessionKey(config));
  if (savedOk(cached)) {
    mergeSnapshot(current, config, cached);
    return;
  }
  hydrateLocal(current, config);
}

function mergeSnapshot(current, config, saved) {
  const seed = checkpointApplies(config.startBlock) ? loadCheckpoint().transactions : [];
  const localTxs = current.hydrated ? current.txs : [];
  const txs = mergeTxs(seed, mergeTxs(localTxs, saved.txs));
  const savedThrough = saved.scannedThrough;
  const localThrough = current.hydrated ? current.next - 1 : -1;
  const next = Math.max(savedThrough + 1, localThrough + 1, checkpointFloor(config.startBlock));
  const localAhead = current.hydrated && localThrough > savedThrough;
  const previousSource = localAhead
    ? current.state
    : saved.state && typeof saved.state === "object"
      ? deserializeState(saved.state)
      : current.state;
  adoptTxs(current, txs, config, next, previousSource && typeof previousSource === "object" ? previousSource : null);
  current.next = next;
  if (!localAhead && Array.isArray(saved.gaps)) current.gaps = saved.gaps.slice(-8);
  const updatedAt = Number(saved.updatedAt);
  if (!localAhead) current.updatedAt = Number.isFinite(updatedAt) ? updatedAt : 0;
  if (!localAhead && Number.isInteger(saved.head)) current.head = saved.head;
  const caughtUp = current.head != null && current.next > current.head;
  if (!localAhead) current.ready = saved.ready === true ? caughtUp : Boolean(caughtUp && current.updatedAt);
  current.historySource = "redis";
  current.hydrated = true;
  if (current.error && current.error === current.redisError) current.error = "";
}

function snapshotPayload(current) {
  const head = Number.isInteger(current.head) ? current.head : null;
  const ready = Boolean(current.ready && head != null && current.next > head);
  return {
    v: 1,
    scannedThrough: current.next - 1,
    txs: current.txs,
    gaps: current.gaps,
    state: serializeState(current.state),
    updatedAt: Date.now(),
    head,
    ready,
  };
}

function markSaved(current, config, payload) {
  current.updatedAt = payload.updatedAt;
  current.ready = payload.ready ? true : current.ready;
  if (Number.isInteger(payload.head)) current.head = payload.head;
  current.historySource = "redis";
  current.redisError = "";
  current.redisBlockedUntil = 0;
  rememberSnapshot(config, payload);
}

async function refreshFromStore(current, config) {
  const redis = storeFor(config);
  current.redisConfigured = Boolean(redis);
  if (!redis) {
    if (!current.hydrated) hydrateLocal(current, config);
    return;
  }
  if (redisBlocked(current)) {
    if (!current.hydrated) adoptFallback(current, config);
    return;
  }
  try {
    const saved = await redis.get(indexStateKey(config));
    if (savedOk(saved)) {
      mergeSnapshot(current, config, saved);
      rememberSnapshot(config, saved);
      current.redisBlockedUntil = 0;
      return;
    }
    if (!current.hydrated) hydrateLocal(current, config);
  } catch (error) {
    noteRedisError(current, error);
    if (!current.hydrated) adoptFallback(current, config);
  }
}

async function acquireLock(redis, current, config) {
  const token = globalThis.crypto.randomUUID();
  try {
    const result = await redis.set(indexLockKey(config), token, { nx: true, ex: LOCK_TTL_SEC });
    if (result !== "OK" && result !== true) return null;
    return token;
  } catch (error) {
    noteRedisError(current, error);
    return null;
  }
}

async function releaseLock(redis, config, token) {
  try {
    if (typeof redis.eval === "function") {
      await redis.eval(UNLOCK_SCRIPT, [indexLockKey(config)], [token]);
      return;
    }
    const current = await redis.get(indexLockKey(config));
    if (current === token) await redis.del(indexLockKey(config));
  } catch {
    // The TTL drops the lock if this instance dies.
  }
}

async function persistLocked(redis, current, config, token) {
  if (!current.hydrated || !current.state) {
    await releaseLock(redis, config, token);
    return;
  }
  const payload = snapshotPayload(current);
  if (typeof redis.eval === "function") {
    try {
      const saved = await redis.eval(
        SAVE_AND_UNLOCK_SCRIPT,
        [indexLockKey(config), indexStateKey(config)],
        [token, payload],
      );
      if (Number(saved) === 1) {
        markSaved(current, config, payload);
        return;
      }
      current.redisError = "Redis lock expired before the index could be saved.";
      return;
    } catch (error) {
      noteRedisError(current, error);
      if (/plan limit|quota/i.test(String(error?.message || error))) return;
    }
  }
  try {
    const held = await redis.get(indexLockKey(config));
    if (held !== token) return;
    await redis.set(indexStateKey(config), payload);
    markSaved(current, config, payload);
  } catch (error) {
    noteRedisError(current, error);
    return;
  }
  await releaseLock(redis, config, token);
}

async function withScanLock(current, config, work, { force = false } = {}) {
  const redis = storeFor(config);
  current.redisConfigured = Boolean(redis);
  if (!redis) {
    if (!current.hydrated) hydrateLocal(current, config);
    await work();
    return { skipped: false };
  }
  if (redisBlocked(current)) {
    if (!current.hydrated) adoptFallback(current, config);
    if (!force) return { skipped: true, degraded: true };
    await work();
    return { skipped: false, degraded: true };
  }
  const token = await acquireLock(redis, current, config);
  if (!token) {
    current.lockMissUntil = Date.now() + LOCK_MISS_MS;
    if (!current.hydrated || !snapshotFresh(current)) await refreshFromStore(current, config);
    return { skipped: true };
  }
  const cursor = current.next;
  let ran = false;
  let failed = false;
  try {
    await refreshFromStore(current, config);
    if (!force && snapshotFresh(current)) return { skipped: true, fresh: true };
    ran = true;
    await work();
    return { skipped: false };
  } catch (error) {
    failed = true;
    if (!current.error) current.error = error instanceof Error ? error.message : "Index scan failed";
    throw error;
  } finally {
    if (ran && (!failed || current.next !== cursor)) await persistLocked(redis, current, config, token);
    else await releaseLock(redis, config, token);
  }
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
  const done = Boolean(current.ready && current.head != null && current.next > current.head);
  return {
    startBlock: config.startBlock,
    head: current.head,
    scannedThrough,
    done,
    catchingUp: !done,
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
      catchingUp: true,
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
  if (current.lock) {
    try {
      await current.lock;
    } catch {
      // The scan that held the lock stored its own error.
    }
    return fn(current, { joined: true });
  }
  let resolveRun;
  let rejectRun;
  const run = new Promise((resolve, reject) => {
    resolveRun = resolve;
    rejectRun = reject;
  });
  run.catch(() => {});
  current.lock = run;
  try {
    const value = await fn(current, { joined: false });
    resolveRun(value);
    return value;
  } catch (error) {
    rejectRun(error);
    throw error;
  } finally {
    if (current.lock === run) current.lock = null;
  }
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
  return withLock(config, async (current, ctx) => {
    if (ctx.joined) {
      if (!current.hydrated) {
        try {
          await refreshFromStore(current, config);
        } catch {
          // Stay on the syncing payload when nothing real is available.
        }
      }
      if (hasHistory(current)) return livePayload(config, current);
      return syncingPayload(config, {
        phase: current.chainOk ? "live" : "busy",
        message: "Syncing",
        detail: current.error || "The indexer has not recorded any inscriptions yet.",
        reachable: current.chainOk,
        chainIdOk: current.chainOk,
      });
    }
    if (storeFor(config)) {
      if (snapshotFresh(current)) return livePayload(config, current);
      if (current.lockMissUntil > Date.now() && hasHistory(current)) return livePayload(config, current);
      if (!current.hydrated || redisBlocked(current)) {
        await refreshFromStore(current, config);
        if (snapshotFresh(current) || (redisBlocked(current) && hasHistory(current))) {
          return livePayload(config, current);
        }
        if (redisBlocked(current)) {
          return syncingPayload(config, {
            phase: "busy",
            message: "Syncing",
            detail: current.error || "Redis could not be reached.",
            reachable: false,
            chainIdOk: false,
          });
        }
      }
    }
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
          await catchUp(current, config);
        });
      } else if (!current.hydrated) {
        await refreshFromStore(current, config);
      }
    } catch (error) {
      current.error = error instanceof Error ? error.message : RPC_BUSY;
      if (!current.hydrated) {
        try {
          await refreshFromStore(current, config);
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
    let skipped = false;
    const locked = await withScanLock(
      current,
      config,
      async () => {
        await catchUp(current, config, { budgetMs, maxBlocks });
      },
      { force: true },
    );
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

function isSuccessStatus(status) {
  if (status == null) return false;
  if (status === 0 || status === false) return false;
  if (typeof status === "string" && /^0x0+$/i.test(status)) return false;
  return true;
}

export async function ingestTransactionHash(config, hash) {
  const normalized = String(hash || "").trim().toLowerCase();
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) return { ok: false, error: "bad hash" };
  if (!config.rpcUrl) return { ok: false, error: "rpc not configured" };
  return withLock(config, async (current) => {
    const ok = await prime(current, config);
    if (!ok) {
      const error = new Error(RPC_BUSY);
      error.detail = current.error;
      throw error;
    }
    let result = { ok: false, error: "unavailable" };
    const locked = await withScanLock(current, config, async () => {
      const existing = current.txs.find((tx) => tx.hash === normalized);
      if (current.seen.has(normalized) || (existing && Number(existing.blockNumber) >= current.next)) {
        result = { ok: true, duplicate: true, hash: normalized };
        return;
      }
      if (existing && Number(existing.blockNumber) < current.next) {
        const previous = current.state;
        adoptTxs(current, current.txs, config, current.next, previous);
        result = { ok: true, duplicate: false, hash: normalized, blockNumber: Number(existing.blockNumber) };
        return;
      }
      const tx = await rpcCall(config.rpcUrl, "eth_getTransactionByHash", [normalized], { timeout: 8000, cacheTtl: 0 });
      let receipt = null;
      try {
        receipt = await rpcCall(config.rpcUrl, "eth_getTransactionReceipt", [normalized], { timeout: 8000, cacheTtl: 0 });
      } catch {
        receipt = null;
      }
      // A null lookup means the public RPC pruned the transaction. Never delete a row
      // that was already verified into the checkpoint or the saved cursor.
      if (!tx || tx.blockNumber == null) {
        result = { ok: false, error: "not found" };
        return;
      }
      let status = receipt?.status;
      if (receipt && !isSuccessStatus(status)) {
        result = { ok: false, error: "reverted" };
        return;
      }
      if (status == null) {
        const recipientIsContract = await isContract(current, config, tx.to);
        if (!eoaTransferCoversGas(tx, { treasury: config.treasury, recipientIsContract })) {
          result = { ok: false, error: "not found" };
          return;
        }
        status = "0x1";
      }
      const blockNumber = Number(BigInt(tx.blockNumber));
      const normalizedTx = {
        hash: tx.hash,
        from: tx.from,
        to: tx.to,
        value: tx.value,
        input: tx.input || tx.data || "0x",
        blockNumber,
        transactionIndex: Number(BigInt(tx.transactionIndex ?? receipt?.transactionIndex ?? 0)),
        status,
        contract: await isContract(current, config, tx.from),
        gas: tx.gas,
      };
      if (!isInteresting(normalizedTx)) {
        result = { ok: false, error: "not an inscription" };
        return;
      }
      parkTx(current, normalizedTx);
      if (blockNumber < current.next) {
        const previous = current.state;
        adoptTxs(current, current.txs, config, current.next, previous);
      }
      result = { ok: true, duplicate: false, hash: normalized, blockNumber };
    }, { force: true });
    if (locked.skipped && !locked.fresh) return { ok: false, error: "busy" };
    const view = projectState(current.state || createState());
    return { ...result, mintCount: view.mintCount, minted: view.minted, indexing: indexing(current, config) };
  });
}
