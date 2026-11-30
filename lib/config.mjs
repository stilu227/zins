import { getAddress } from "viem";
import {
  CHAIN_ID,
  DEFAULT_CANCEL_DELAY_BLOCKS,
  DEFAULT_MIN_LOT,
  DEFAULT_MINT_PRICE_WEI,
  DEFAULT_TREASURY,
  ENDPOINT_V2,
  ZERO_ADDRESS,
} from "./protocol.mjs";

export function checksumTreasury(value) {
  const raw = String(value ?? "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) return null;
  if (raw.toLowerCase() === ZERO_ADDRESS) return null;
  try {
    const checksummed = getAddress(raw);
    if (checksummed !== raw) return null;
    return checksummed;
  } catch {
    return null;
  }
}

export function loadConfig(env = process.env) {
  const rpcUrl = String(env.ZERO_RPC_URL || "").trim();
  const startParsed = Number.parseInt(String(env.START_BLOCK || "0"), 10);
  const startBlock = Number.isFinite(startParsed) && startParsed >= 0 ? startParsed : 0;
  const explorerBaseUrl = String(env.EXPLORER_BASE_URL || "")
    .trim()
    .replace(/\/$/, "");
  const provided = env.TREASURY_ADDRESS;
  const treasuryInput = provided == null || String(provided).trim() === "" ? DEFAULT_TREASURY : provided;
  const treasury = checksumTreasury(treasuryInput) || "";
  const treasuryConfigured = treasury !== "";
  const priceRaw = String(env.MINT_PRICE_WEI || env.MINT_PRICE || DEFAULT_MINT_PRICE_WEI).trim();
  const mintPriceWei = /^\d+$/.test(priceRaw) ? priceRaw : DEFAULT_MINT_PRICE_WEI;
  const batchParsed = Number.parseInt(String(env.INDEX_BATCH || "24"), 10);
  const batch = Number.isFinite(batchParsed) && batchParsed > 0 ? Math.min(batchParsed, 200) : 24;
  // v0.3 market rules. These are consensus: every indexer must use the same values.
  const delayRaw = String(env.CANCEL_DELAY_BLOCKS ?? "").trim();
  const cancelDelay = /^\d+$/.test(delayRaw) ? Number(delayRaw) : DEFAULT_CANCEL_DELAY_BLOCKS;
  const lotRaw = String(env.MIN_LOT ?? "").trim();
  const minLot = /^(0|[1-9]\d*)(\.\d+)?$/.test(lotRaw) ? lotRaw : DEFAULT_MIN_LOT;
  // Optional Upstash Redis REST credentials, used for the 90 s buy reservation.
  const redisUrl = String(env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || "").trim().replace(/\/$/, "");
  const redisToken = String(env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || "").trim();
  return {
    rpcUrl,
    startBlock,
    explorerBaseUrl,
    treasury,
    treasuryConfigured,
    mintPriceWei,
    batch,
    cancelDelay,
    minLot,
    redisUrl,
    redisToken,
    chainId: CHAIN_ID,
    endpoint: ENDPOINT_V2,
  };
}
