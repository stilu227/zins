import type { ZinsConfig } from "./config.mjs";
import type { MarketPayload } from "./types";

export interface HolderRow {
  address: string;
  balance: string;
  balanceRaw: string;
  pct: string;
}

export interface FeedRow {
  hash: string;
  blockNumber: number;
  transactionIndex: number;
  op: string;
  tick: string;
  from: string;
  amount: string;
  valid: boolean;
  reason: string;
  note: string;
  txTo: string;
  recipient: string;
  direction: string;
  dstEid: number | null;
  value: string;
  listing?: string;
  price?: string;
}

export interface ExplorerData {
  deployed: boolean;
  tick: string;
  max: string;
  maxDisplay: string;
  lim: string;
  limDisplay: string;
  dec: number;
  minted: string;
  mintedRaw: string;
  progress: number;
  mintCount: number;
  holderCount: number;
  supply: string;
  holders: HolderRow[];
  feed: FeedRow[];
  deployer: string;
}

export interface ExplorerPayload {
  mode: "demo" | "live" | "error";
  demo: boolean;
  message: string | null;
  detail: string | null;
  chainId: number;
  chainIdHex: string;
  endpoint: string;
  rpcUrl: string;
  rpcConfigured: boolean;
  reachable: boolean;
  chainIdOk: boolean;
  explorerBaseUrl: string;
  treasury: string | null;
  treasuryConfigured: boolean;
  mintPriceWei: string;
  mintPriceLabel: string;
  mintAmount: string;
  demoTreasury?: string;
  indexing: {
    startBlock: number;
    head: number | null;
    scannedThrough: number | null;
    done: boolean;
  } | null;
  data: ExplorerData | null;
  lookup?: {
    ok: boolean;
    error?: string;
    address?: string;
    balance?: string;
    pct?: string;
    events?: FeedRow[];
  } | null;
}

export function loadStatus(config: ZinsConfig): Promise<ExplorerPayload>;
export function loadExplorer(config: ZinsConfig): Promise<ExplorerPayload>;
export function loadAddress(config: ZinsConfig, address: string): Promise<ExplorerPayload>;
export function loadMarket(config: ZinsConfig, account?: string): Promise<MarketPayload>;
export interface IndexedListing {
  id: string;
  tick: string;
  seller: string;
  amt: string;
  amtBase: string;
  price: string;
  priceWei: string;
  status: "active" | "cancelling" | "sold" | "cancelled";
  listBlock: number;
  listIndex: number;
  cancelAt: number | null;
  closedBlock: number | null;
  buyer: string;
  saleTx: string;
}
export function readListing(config: ZinsConfig, id: string): Promise<{ payload: MarketPayload; listing: IndexedListing | null }>;
