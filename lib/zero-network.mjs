// Wallet helpers for adding Zero and building a mint MetaMask will prompt.
// Kept out of lib/wallet.ts so the marketplace branch can add that file on rebase.

export const ZERO_CHAIN = {
  chainId: "0x80ea",
  chainName: "Zero",
  nativeCurrency: { name: "ZRO", symbol: "ZRO", decimals: 18 },
  rpcUrls: ["https://public.evm.zero.layerzero.network"],
};

export const PUBLIC_ZERO_RPC = ZERO_CHAIN.rpcUrls[0];

export function errorCode(error) {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = Number(error.code);
  return Number.isFinite(code) ? code : undefined;
}

export function errorText(error) {
  if (!error || typeof error !== "object") return "";
  if (typeof error.message === "string" && error.message) return error.message;
  const data = error.data;
  if (data && typeof data === "object" && typeof data.message === "string") return data.message;
  if (typeof data === "string") return data;
  return "";
}

export const RPC_BUSY_RETRY = "Zero RPC is busy, retrying...";
export const RPC_BUSY_LATER = "Zero RPC is busy, try again in a minute";

export function isRpcBusyError(error) {
  if (errorCode(error) === -32603) return true;
  return /internal json-rpc error|-32603/i.test(errorText(error));
}

export function walletMessage(error) {
  const code = errorCode(error);
  const message = errorText(error);
  const data = error && typeof error === "object" ? error.data : undefined;
  const dataMessage =
    data && typeof data === "object" && typeof data.message === "string" && data.message !== message
      ? data.message
      : "";
  if (code === 4001) return "You rejected the request in your wallet.";
  if (error && typeof error === "object" && error.pendingMint) {
    return "Zero RPC is busy. A mint may already be pending, so it was not sent again.";
  }
  if (isRpcBusyError(error)) return RPC_BUSY_LATER;
  if (code === 4902) return message ? `4902: ${message}` : "Zero is not in this wallet yet.";
  const parts = [];
  if (code != null) parts.push(String(code));
  if (message) parts.push(message);
  if (dataMessage) parts.push(dataMessage);
  if (parts.length) return parts.join(": ");
  if (error instanceof Error && error.message) return error.message;
  return "The wallet could not send the transaction.";
}

export function isMissingChain(error) {
  if (errorCode(error) === 4902) return true;
  return /unrecognized chain|not been added|unknown chain/i.test(errorText(error));
}

export function discoverEthereum(timeoutMs = 80) {
  if (typeof window === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const found = [];
    const onAnnounce = (event) => {
      const detail = event?.detail;
      if (detail?.provider) found.push(detail);
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const finish = () => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      const byRdns = found.find((detail) => detail.info?.rdns === "io.metamask");
      const byFlag = found.find((detail) => detail.provider?.isMetaMask === true);
      const announced = byRdns?.provider || byFlag?.provider;
      if (announced) {
        resolve(announced);
        return;
      }
      const injected = window.ethereum ?? null;
      resolve(injected?.isMetaMask ? injected : injected);
    };
    if (timeoutMs <= 0) finish();
    else setTimeout(finish, timeoutMs);
  });
}

export async function addZeroChain(provider) {
  await provider.request({ method: "wallet_addEthereumChain", params: [ZERO_CHAIN] });
}

const DEFAULT_ATTEMPTS = 4;
const DEFAULT_DELAYS_MS = [400, 900, 1800];

/**
 * @param {(attempt: number) => Promise<unknown>} fn
 * @param {{ attempts?: number, delays?: number[], onRetry?: (attempt: number) => void }} [retry]
 */
export async function withRpcRetry(fn, retry = {}) {
  const attempts = retry.attempts ?? DEFAULT_ATTEMPTS;
  const delays = retry.delays ?? DEFAULT_DELAYS_MS;
  const onRetry = retry.onRetry;
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      last = error;
      if (!isRpcBusyError(error) || attempt === attempts - 1) throw error;
      if (onRetry) onRetry(attempt);
      const wait = delays[Math.min(attempt, Math.max(delays.length - 1, 0))] ?? 0;
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw last;
}

/**
 * @param {{ request: (args: { method: string, params?: unknown[] }) => Promise<unknown> }} provider
 * @param {{ attempts?: number, delays?: number[], onRetry?: (attempt: number) => void }} [retry]
 */
export async function ensureZero(provider, retry) {
  const request = (args) => withRpcRetry(() => provider.request(args), retry);
  const switchTo = () => request({ method: "wallet_switchEthereumChain", params: [{ chainId: ZERO_CHAIN.chainId }] });
  try {
    await switchTo();
  } catch (error) {
    if (!isMissingChain(error)) throw error;
    await addZeroChain(provider);
    await switchTo();
  }
  return String(await request({ method: "eth_chainId" })).toLowerCase();
}

export function hexQuantity(value) {
  const n = typeof value === "bigint" ? value : BigInt(value);
  if (n < 0n) throw new Error("negative quantity");
  return "0x" + n.toString(16);
}

const MINT_GAS_CAP = 500_000n;
const MINT_GAS_FALLBACK = 100_000n;
const MINT_GAS_PRICE_CAP = 10_000_000_000n;
// Zero's published base fee is 0.23 gwei. 15% above that is the fallback price.
const MINT_GAS_PRICE_FALLBACK = 264_500_000n;

export function bumpGas(estimateHex) {
  const bumped = (BigInt(estimateHex) * 120n) / 100n;
  return hexQuantity(bumped > MINT_GAS_CAP ? MINT_GAS_CAP : bumped);
}

export function bumpGasPrice(priceHex) {
  const bumped = (BigInt(priceHex) * 115n) / 100n;
  if (bumped <= 0n) return hexQuantity(MINT_GAS_PRICE_FALLBACK);
  return hexQuantity(bumped > MINT_GAS_PRICE_CAP ? MINT_GAS_PRICE_CAP : bumped);
}

async function rpcOnce(url, method, params) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.json();
  if (body.error) {
    const error = new Error(body.error.message || "RPC error");
    error.code = body.error.code;
    throw error;
  }
  return body.result;
}

async function rpc(url, method, params, retry) {
  return withRpcRetry(() => rpcOnce(url, method, params), retry);
}

/**
 * @param {{
 *   from: string,
 *   to: string,
 *   valueWei: string,
 *   data: string,
 *   rpcUrl?: string,
 *   provider?: { request: (args: { method: string, params?: unknown[] }) => Promise<unknown> } | null,
 *   onRetry?: (attempt: number) => void,
 *   attempts?: number,
 *   delays?: number[],
 * }} input
 */
export async function buildWalletMintTx({
  from,
  to,
  valueWei,
  data,
  rpcUrl = PUBLIC_ZERO_RPC,
  provider = null,
  onRetry,
  attempts,
  delays,
}) {
  const retry = { onRetry, attempts, delays };
  if (typeof from !== "string" || !from) throw new Error("The wallet did not return an account.");
  if (!/^0x[0-9a-fA-F]+$/.test(String(data || ""))) throw new Error("Mint calldata is not hex.");
  const value = hexQuantity(valueWei);
  const fields = { from, to, value, data };
  let gas = hexQuantity(MINT_GAS_FALLBACK);
  try {
    let estimate;
    try {
      estimate = await rpc(rpcUrl, "eth_estimateGas", [fields], retry);
    } catch (error) {
      if (!provider) throw error;
      estimate = await withRpcRetry(() => provider.request({ method: "eth_estimateGas", params: [fields] }), retry);
    }
    gas = bumpGas(estimate);
  } catch {
    gas = hexQuantity(MINT_GAS_FALLBACK);
  }
  let price = null;
  try {
    price = await rpc(rpcUrl, "eth_gasPrice", [], retry);
  } catch (error) {
    if (provider) {
      try {
        price = await withRpcRetry(() => provider.request({ method: "eth_gasPrice", params: [] }), retry);
      } catch {
        price = null;
      }
    }
  }
  return {
    from,
    to,
    value,
    data,
    gas,
    gasPrice: price == null ? hexQuantity(MINT_GAS_PRICE_FALLBACK) : bumpGasPrice(price),
  };
}

/**
 * @param {{
 *   provider: { request: (args: { method: string, params?: unknown[] }) => Promise<unknown> },
 *   tx: { from?: string },
 *   onRetry?: (attempt: number) => void,
 *   attempts?: number,
 *   delays?: number[],
 * }} input
 */
export async function sendMintTransaction({ provider, tx, onRetry, attempts = DEFAULT_ATTEMPTS, delays = DEFAULT_DELAYS_MS }) {
  const retry = { onRetry, attempts, delays };
  const from = tx?.from;
  if (typeof from !== "string" || !from) throw new Error("The wallet did not return an account.");
  let pendingBefore = null;
  try {
    pendingBefore = await withRpcRetry(
      () => provider.request({ method: "eth_getTransactionCount", params: [from, "pending"] }),
      retry,
    );
  } catch {
    pendingBefore = null;
  }
  const sendAttempts = pendingBefore == null ? 1 : attempts;
  let last;
  for (let attempt = 0; attempt < sendAttempts; attempt++) {
    try {
      const hash = await provider.request({ method: "eth_sendTransaction", params: [tx] });
      if (typeof hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(hash)) return hash;
      const error = new Error("The wallet did not return a transaction hash.");
      error.code = -32603;
      throw error;
    } catch (error) {
      last = error;
      if (!isRpcBusyError(error) || attempt === sendAttempts - 1) throw error;
      let pendingNow = null;
      try {
        pendingNow = await provider.request({ method: "eth_getTransactionCount", params: [from, "pending"] });
      } catch {
        pendingNow = null;
      }
      if (pendingBefore == null || pendingNow == null) throw error;
      if (BigInt(pendingNow) > BigInt(pendingBefore)) {
        const pending = new Error(RPC_BUSY_LATER);
        pending.code = -32603;
        pending.pendingMint = true;
        throw pending;
      }
      if (onRetry) onRetry(attempt);
      const wait = delays[Math.min(attempt, Math.max(delays.length - 1, 0))] ?? 0;
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw last;
}
