export const PREFIX: string;
export const PROTOCOL_ID: string;
export const CHAIN_ID: number;
export const CHAIN_ID_HEX: string;
export const ENDPOINT_V2: string;
export const DEFAULT_MINT_PRICE_WEI: string;
export const DEFAULT_TREASURY: string;
export const ZERO_ADDRESS: string;
export const DEFAULT_CANCEL_DELAY_BLOCKS: number;
export const DEFAULT_MIN_LOT: string;
export const ZINS: { tick: string; max: string; lim: string; dec: string };

export interface Inscription {
  p: string;
  op: string;
  tick: string;
  max?: string;
  lim?: string;
  dec?: string;
  amt?: string;
  to?: string;
  price?: string;
  id?: string;
}

export interface BuiltTx {
  to: string;
  value: string;
  data: string;
  text: string;
}

export function utf8ToHex(text: string): string;
export function toHexQuantity(value: string | bigint): string;
export function mintOp(tick?: string, amt?: string): Inscription;
export function transferOp(input: { tick: string; amt: string; to: string }): Inscription;
export function encodeInscription(op: Inscription): string;
export function buildMintTransaction(input: {
  tick?: string;
  amt?: string;
  treasury: string;
  mintPriceWei?: string;
}): BuiltTx;
export function buildTransferTransaction(input: {
  tick?: string;
  amt: string;
  from: string;
  to: string;
}): BuiltTx;
export function formatDecimal(value: string | number | null | undefined): string;
export function formatZro(wei: string | bigint): string;
export function normalizeAddress(value: string): string | null;
export function listOp(input: { tick: string; amt: string; price: string }): Inscription;
export function buyOp(input: { tick: string; id: string }): Inscription;
export function cancelOp(input: { tick: string; id: string }): Inscription;
export function buildListTransaction(input: { tick?: string; amt: string; price: string; from: string }): BuiltTx;
export function buildBuyTransaction(input: { tick?: string; id: string; seller: string; priceWei: string }): BuiltTx;
export function buildCancelTransaction(input: { tick?: string; id: string; from: string }): BuiltTx;
export function parseAmount(value: string, dec: number): bigint | null;
export function formatAmount(base: bigint, dec: number): string;
