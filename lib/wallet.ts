import { CHAIN_ID_HEX } from "@/lib/protocol.mjs";

export interface EthereumProvider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, handler: (...args: unknown[]) => void) => void;
}

export function ethereum(): EthereumProvider | null {
  if (typeof window === "undefined") return null;
  const provider = (window as Window & { ethereum?: EthereumProvider }).ethereum;
  return provider ?? null;
}

export function walletMessage(error: unknown) {
  const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
  if (code === 4001) return "Signature declined.";
  if (code === 4902) return "Zero is not in this wallet yet.";
  if (error instanceof Error && error.message) return error.message;
  return "The wallet could not send the transaction.";
}

export async function switchToZero(provider: EthereumProvider, walletRpc: string, explorerBaseUrl: string) {
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_ID_HEX }] });
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
    if (code !== 4902 || !walletRpc) throw error;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: CHAIN_ID_HEX,
          chainName: "Zero Interop Zone",
          nativeCurrency: { name: "ZRO", symbol: "ZRO", decimals: 18 },
          rpcUrls: [walletRpc],
          blockExplorerUrls: explorerBaseUrl ? [explorerBaseUrl] : undefined,
        },
      ],
    });
  }
  return String(await provider.request({ method: "eth_chainId" })).toLowerCase();
}

export async function waitForReceipt(provider: EthereumProvider, hash: string, attempts = 45) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const receipt = (await provider.request({ method: "eth_getTransactionReceipt", params: [hash] })) as {
      status?: string;
    } | null;
    if (!receipt) continue;
    return receipt.status === "0x1" || receipt.status === "1" ? "confirmed" : "reverted";
  }
  return "pending";
}
