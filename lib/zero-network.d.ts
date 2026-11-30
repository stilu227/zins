export const ZERO_CHAIN: {
  chainId: "0x80ea";
  chainName: "Zero";
  nativeCurrency: { name: "ZRO"; symbol: "ZRO"; decimals: 18 };
  rpcUrls: string[];
};

export function walletMessage(error: unknown): string;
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
export function ensureZero(provider: {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
}): Promise<string>;
export function buildWalletMintTx(input: {
  from: string;
  to: string;
  valueWei: string;
  data: string;
  rpcUrl?: string;
  provider?: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> } | null;
}): Promise<{
  from: string;
  to: string;
  value: string;
  data: string;
  gas: string;
  gasPrice?: string;
}>;
