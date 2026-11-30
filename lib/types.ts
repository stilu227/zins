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

export interface AddressLookup {
  ok: boolean;
  error?: string;
  address?: string;
  balance?: string;
  pct?: string;
  available?: string;
  locked?: string;
  events?: FeedRow[];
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
  walletRpcPath?: string;
  phase?: "soon" | "busy" | "live";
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
  lookup?: AddressLookup | null;
}

export interface MarketListing {
  id: string;
  seller: string;
  amount: string;
  amountRaw: string;
  price: string;
  priceRaw: string;
  priceWei: string;
  unitPrice: string;
  status: "active" | "cancelling" | "sold" | "cancelled";
  listBlock: number;
  cancelAt: number | null;
  blocksLeft: number | null;
  closedBlock: number | null;
  buyer: string;
  saleTx: string;
  pending?: boolean;
}

export interface MarketView {
  open: boolean;
  deployed: boolean;
  minted: string;
  max: string;
  progress: number;
  unit: string;
  cancelDelay: number;
  minLot: string;
  head: number | null;
  floor: string | null;
  listedAmount: string;
  listingCount: number;
  saleCount: number;
  volume: string;
  listings: MarketListing[];
  sales: MarketListing[];
  mine: MarketListing[] | null;
}

export interface MarketPayload {
  mode: "demo" | "live" | "error";
  demo: boolean;
  message: string | null;
  detail: string | null;
  explorerBaseUrl: string;
  walletRpcPath: string;
  reachable: boolean;
  chainIdOk: boolean;
  indexing: ExplorerPayload["indexing"];
  synced: boolean;
  market: MarketView;
  account: { address: string; available: string; availableRaw: string; locked: string } | null;
}
