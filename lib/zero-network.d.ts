export const ZERO_CHAIN: {
  chainId: "0x80ea";
  chainName: "Zero";
  nativeCurrency: { name: "ZRO"; symbol: "ZRO"; decimals: 18 };
  rpcUrls: string[];
};

export const RPC_BUSY_RETRY: string;
export const RPC_BUSY_LATER: string;

export function isRpcBusyError(error: unknown): boolean;
export function walletMessage(error: unknown): string;

export interface RpcRetry {
  attempts?: number;
  delays?: number[];
  onRetry?: (attempt: number) => void;
}

export function withRpcRetry<T>(fn: (attempt: number) => Promise<T>, retry?: RpcRetry): Promise<T>;
export interface EthereumProvider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  isMetaMask?: boolean;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, handler: (...args: unknown[]) => void) => void;
}

export function discoverEthereum(timeoutMs?: number): Promise<EthereumProvider | null>;
export function addZeroChain(provider: {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
}): Promise<void>;
export function ensureZero(
  provider: {
    request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  },
  retry?: RpcRetry,
): Promise<string>;
export function buildWalletMintTx(input: {
  from: string;
  to: string;
  valueWei: string;
  data: string;
  rpcUrl?: string;
  provider?: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> } | null;
  onRetry?: (attempt: number) => void;
  attempts?: number;
  delays?: number[];
}): Promise<{
  from: string;
  to: string;
  value: string;
  data: string;
  gas: string;
  gasPrice?: string;
}>;
export function sendMintTransaction(input: {
  provider: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };
  tx: { from: string; to: string; value: string; data: string; gas: string; gasPrice?: string };
  onRetry?: (attempt: number) => void;
  attempts?: number;
  delays?: number[];
}): Promise<string>;
