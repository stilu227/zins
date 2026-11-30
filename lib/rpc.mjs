export const MINT_SOON = "Mint opens when Zero's public RPC goes live";
export const RPC_BUSY = "Zero RPC is busy / not live yet";

const SUCCESS_TTL_MS = 15_000;
const BACKOFF_MS = 60_000;
const MAX_ENTRIES = 400;

export class RpcError extends Error {
  constructor(message, { busy = false, status = 0, rpcCode = 0 } = {}) {
    super(message);
    this.name = "RpcError";
    this.busy = busy;
    this.status = status;
    this.rpcCode = rpcCode;
  }
}

function store() {
  if (!globalThis.__zinsRpc) {
    globalThis.__zinsRpc = { entries: new Map(), backoffUntil: new Map(), flight: new Map() };
  }
  return globalThis.__zinsRpc;
}

function cacheKey(url, method, params) {
  return `${url}\n${method}\n${JSON.stringify(params ?? [])}`;
}

function isBusyStatus(status) {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function isBusyMessage(message) {
  const text = String(message || "");
  // "historical routing busy" and pruned-block errors are missing history, not a dead RPC.
  if (/pruned|historical/i.test(text)) return false;
  return /429|rate limit|too many|busy|overloaded/i.test(text);
}

function remember(key, value, ttl) {
  const current = store();
  if (current.entries.size >= MAX_ENTRIES) {
    const oldest = current.entries.keys().next().value;
    current.entries.delete(oldest);
  }
  current.entries.set(key, { exp: Date.now() + ttl, value });
}

function isTransientRpcError(error) {
  if (!error || error.busy) return false;
  const message = String(error.message || "");
  // Pruned history and "historical routing busy" are definitive for that block.
  if (/pruned|historical/i.test(message)) return false;
  return error.rpcCode === -32603 || /internal json-rpc error/i.test(message);
}

const TRANSIENT_ATTEMPTS = 4;
const TRANSIENT_DELAYS_MS = [40, 80, 160];

async function rpcCallOnce(url, method, params, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: controller.signal,
      });
    } catch {
      throw new RpcError(RPC_BUSY, { busy: true, status: 0 });
    }
    if (isBusyStatus(response.status)) {
      throw new RpcError(RPC_BUSY, { busy: true, status: response.status });
    }
    if (!response.ok) {
      throw new RpcError(RPC_BUSY, { busy: true, status: response.status });
    }
    let body;
    try {
      body = await response.json();
    } catch {
      throw new RpcError(RPC_BUSY, { busy: true, status: response.status });
    }
    if (body.error) {
      const message = body.error.message || "RPC error";
      const rpcCode = Number(body.error.code) || 0;
      if (isBusyMessage(message) || rpcCode === 429) {
        throw new RpcError(RPC_BUSY, { busy: true, status: 429, rpcCode });
      }
      throw new RpcError(message, { busy: false, status: response.status, rpcCode });
    }
    return body.result;
  } finally {
    clearTimeout(timer);
  }
}

async function rpcCallUncached(url, method, params, timeout) {
  let last;
  for (let attempt = 0; attempt < TRANSIENT_ATTEMPTS; attempt++) {
    try {
      return await rpcCallOnce(url, method, params, timeout);
    } catch (error) {
      last = error;
      if (!isTransientRpcError(error) || attempt === TRANSIENT_ATTEMPTS - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, TRANSIENT_DELAYS_MS[attempt] ?? 160));
    }
  }
  throw last;
}

export async function rpcCall(url, method, params, { timeout = 8000, cacheTtl = SUCCESS_TTL_MS } = {}) {
  const current = store();
  const until = current.backoffUntil.get(url) || 0;
  if (until > Date.now()) {
    throw new RpcError(RPC_BUSY, { busy: true, status: 429 });
  }
  // The chain head must never be served from a previous request.
  if (method === "eth_blockNumber") cacheTtl = 0;
  const key = cacheKey(url, method, params);
  if (cacheTtl > 0) {
    const hit = current.entries.get(key);
    if (hit && hit.exp > Date.now()) return hit.value;
    const pending = current.flight.get(key);
    if (pending) return pending;
  }

  const run = rpcCallUncached(url, method, params, timeout)
    .then((value) => {
      if (cacheTtl > 0) remember(key, value, cacheTtl);
      return value;
    })
    .catch((error) => {
      if (error?.busy) current.backoffUntil.set(url, Date.now() + BACKOFF_MS);
      throw error;
    });

  if (cacheTtl > 0) {
    current.flight.set(key, run);
    run.then(
      () => {
        if (current.flight.get(key) === run) current.flight.delete(key);
      },
      () => {
        if (current.flight.get(key) === run) current.flight.delete(key);
      },
    );
  }
  return run;
}

export async function rpcBatch(url, calls, { timeout = 12000 } = {}) {
  if (!calls.length) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          calls.map((call, index) => ({ jsonrpc: "2.0", id: index + 1, method: call.method, params: call.params ?? [] })),
        ),
        signal: controller.signal,
      });
    } catch {
      throw new RpcError(RPC_BUSY, { busy: true, status: 0 });
    }
    if (!response.ok) throw new RpcError(RPC_BUSY, { busy: isBusyStatus(response.status), status: response.status });
    const body = await response.json();
    const list = Array.isArray(body) ? body : [body];
    const byId = new Map(list.map((item) => [item?.id, item]));
    return calls.map((_, index) => byId.get(index + 1) || { error: { message: "missing batch item" } });
  } finally {
    clearTimeout(timer);
  }
}

const READ_METHODS = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getBlockReceipts",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_getCode",
  "eth_call",
  "eth_getBalance",
  "eth_getTransactionCount",
  "eth_gasPrice",
  "eth_estimateGas",
  "eth_feeHistory",
  "eth_maxPriorityFeePerGas",
  "eth_getLogs",
  "net_version",
  "web3_clientVersion",
]);

const WRITE_METHODS = new Set(["eth_sendRawTransaction"]);

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export async function proxyRpc(url, body) {
  if (!url) {
    const id = body && !Array.isArray(body) ? body.id : null;
    return { status: 503, body: rpcError(id, -32000, MINT_SOON) };
  }
  const batch = Array.isArray(body);
  const calls = (batch ? body : [body]).slice(0, 16);
  if (!batch && (typeof body !== "object" || body == null || Array.isArray(body))) {
    return { status: 400, body: rpcError(null, -32600, "invalid request") };
  }
  const results = [];
  for (const call of calls) {
    const id = call?.id ?? null;
    const method = call?.method;
    if (typeof method !== "string" || (!READ_METHODS.has(method) && !WRITE_METHODS.has(method))) {
      results.push(rpcError(id, -32601, "method not allowed"));
      continue;
    }
    try {
      const result = await rpcCall(url, method, call.params ?? [], {
        cacheTtl: WRITE_METHODS.has(method) ? 0 : SUCCESS_TTL_MS,
      });
      results.push({ jsonrpc: "2.0", id, result });
    } catch (error) {
      const busy = Boolean(error?.busy);
      results.push(rpcError(id, busy ? 429 : -32000, busy ? RPC_BUSY : "The RPC did not respond."));
    }
  }
  return { status: 200, body: batch ? results : results[0] };
}

export async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}
