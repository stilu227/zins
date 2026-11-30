// LZ-20 reference encoder and indexer rules.
// PROTOCOL.md is the spec. v0.2 replaced free self-mints with a paid mint.
// v0.3 adds a contractless market: list (lock), buy (pay the seller), cancel (delayed).

export const PREFIX = "data:application/json,";
export const PROTOCOL_ID = "lz-20";
export const CHAIN_ID = 33002;
export const CHAIN_ID_HEX = "0x80ea";
export const ENDPOINT_V2 = "0xc8cb2dfb4e970e66cc1566703cdcd25a3e7cb9c0";
export const DEFAULT_MINT_PRICE_WEI = "1000000000000000000";
export const DEFAULT_TREASURY = "0x51cBfeFf1290026425d001EFB339e0aC95F949e2";
export const ZERO_ADDRESS = "0x" + "0".repeat(40);
// v0.3 market defaults. Zero averages ~2.5 s per block (measured 2026-11-30 on the
// public RPC: 240 blocks in 608 s, median gap 2 s), so 24 blocks is about one minute.
export const DEFAULT_CANCEL_DELAY_BLOCKS = 24;
export const DEFAULT_MIN_LOT = "1";
export const ZINS = {
  tick: "zins",
  max: "21000000",
  lim: "1000",
  dec: "18",
};

const OPS = new Set(["deploy", "mint", "transfer", "lzsend", "list", "buy", "cancel"]);

export function utf8ToHex(text) {
  const bytes = new TextEncoder().encode(text);
  let hex = "0x";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export function hexToUtf8(hex) {
  if (typeof hex !== "string") return null;
  const body = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (body.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(body)) return null;
  const bytes = new Uint8Array(body.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(body.slice(i * 2, i * 2 + 2), 16);
  }
  return new TextDecoder().decode(bytes);
}

export function toHexQuantity(value) {
  const n = typeof value === "bigint" ? value : BigInt(value);
  if (n < 0n) throw new Error("negative quantity");
  return "0x" + n.toString(16);
}

export function inscriptionPrefixHex() {
  return utf8ToHex(PREFIX).slice(2);
}

export function mintOp(tick = ZINS.tick, amt = ZINS.lim) {
  return { p: PROTOCOL_ID, op: "mint", tick: String(tick).toLowerCase(), amt: String(amt) };
}

export function deployOp({ tick, max, lim, dec = "18" }) {
  return {
    p: PROTOCOL_ID,
    op: "deploy",
    tick: String(tick).toLowerCase(),
    max: String(max),
    lim: String(lim),
    dec: String(dec),
  };
}

export function transferOp({ tick, amt, to }) {
  return {
    p: PROTOCOL_ID,
    op: "transfer",
    tick: String(tick).toLowerCase(),
    amt: String(amt),
    to: String(to).toLowerCase(),
  };
}

export function lzsendOp({ tick, amt, to }) {
  return {
    p: PROTOCOL_ID,
    op: "lzsend",
    tick: String(tick).toLowerCase(),
    amt: String(amt),
    to: String(to).toLowerCase(),
  };
}

export function listOp({ tick, amt, price }) {
  return { p: PROTOCOL_ID, op: "list", tick: String(tick).toLowerCase(), amt: String(amt), price: String(price) };
}

export function buyOp({ tick, id }) {
  return { p: PROTOCOL_ID, op: "buy", tick: String(tick).toLowerCase(), id: String(id).toLowerCase() };
}

export function cancelOp({ tick, id }) {
  return { p: PROTOCOL_ID, op: "cancel", tick: String(tick).toLowerCase(), id: String(id).toLowerCase() };
}

export function encodeInscription(op) {
  return PREFIX + JSON.stringify(op);
}

export function inscriptionCalldata(op) {
  return utf8ToHex(encodeInscription(op));
}

export function buildMintTransaction({
  tick = ZINS.tick,
  amt = ZINS.lim,
  treasury,
  mintPriceWei = DEFAULT_MINT_PRICE_WEI,
}) {
  const text = encodeInscription(mintOp(tick, amt));
  return {
    to: String(treasury).toLowerCase(),
    value: String(mintPriceWei),
    data: utf8ToHex(text),
    text,
  };
}

export function buildTransferTransaction({ tick = ZINS.tick, amt, from, to }) {
  const text = encodeInscription(transferOp({ tick, amt, to }));
  return {
    to: String(from).toLowerCase(),
    value: "0",
    data: utf8ToHex(text),
    text,
  };
}

export function buildDeployTransaction({ tick, max, lim, dec = "18", from }) {
  const text = encodeInscription(deployOp({ tick, max, lim, dec }));
  return {
    to: String(from).toLowerCase(),
    value: "0",
    data: utf8ToHex(text),
    text,
  };
}

export function buildListTransaction({ tick = ZINS.tick, amt, price, from }) {
  const text = encodeInscription(listOp({ tick, amt, price }));
  return { to: String(from).toLowerCase(), value: "0", data: utf8ToHex(text), text };
}

// A buy pays the seller the exact listed price, in the same transaction that carries the op.
export function buildBuyTransaction({ tick = ZINS.tick, id, seller, priceWei }) {
  const text = encodeInscription(buyOp({ tick, id }));
  return { to: String(seller).toLowerCase(), value: String(priceWei), data: utf8ToHex(text), text };
}

export function buildCancelTransaction({ tick = ZINS.tick, id, from }) {
  const text = encodeInscription(cancelOp({ tick, id }));
  return { to: String(from).toLowerCase(), value: "0", data: utf8ToHex(text), text };
}

export function normalizeAddress(value) {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(v)) return null;
  return v;
}

export function parseWei(value) {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  if (typeof value !== "string" || value === "") return null;
  if (value.startsWith("0x") || value.startsWith("0X")) {
    if (!/^0x[0-9a-fA-F]+$/.test(value)) return null;
    return BigInt(value);
  }
  if (!/^\d+$/.test(value)) return null;
  return BigInt(value);
}

export function parseAmount(value, dec) {
  if (typeof value !== "string") return null;
  if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(value)) return null;
  const [whole, frac = ""] = value.split(".");
  if (whole.length > 78 || frac.length > dec) return null;
  const digits = (whole + frac.padEnd(dec, "0")).replace(/^0+/, "") || "0";
  return BigInt(digits);
}

export function formatAmount(base, dec) {
  const negative = base < 0n;
  const v = negative ? -base : base;
  const scale = 10n ** BigInt(dec);
  const whole = v / scale;
  const frac = v % scale;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (frac === 0n) return (negative ? "-" : "") + wholeStr;
  const fracStr = frac.toString().padStart(dec, "0").replace(/0+$/, "");
  return (negative ? "-" : "") + wholeStr + "." + fracStr;
}

export function formatDecimal(value) {
  if (value == null || value === "") return "—";
  const raw = String(value);
  const negative = raw.startsWith("-");
  const body = negative ? raw.slice(1) : raw;
  const [whole, frac] = body.split(".");
  if (!/^\d+$/.test(whole)) return raw;
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const shown = frac ? `${withCommas}.${frac}` : withCommas;
  return negative ? `-${shown}` : shown;
}

export function formatZro(wei) {
  const n = parseWei(wei);
  if (n == null) return "—";
  return `${formatAmount(n, 18)} ZRO`;
}

function amountToDecimal(base, dec) {
  const scale = 10n ** BigInt(dec);
  const whole = base / scale;
  const frac = base % scale;
  if (frac === 0n) return whole.toString();
  return `${whole.toString()}.${frac.toString().padStart(dec, "0").replace(/0+$/, "")}`;
}

function formatPct(part, whole) {
  if (whole <= 0n) return "0.00";
  const hundredths = (part * 10000n) / whole;
  const wholePct = hundredths / 100n;
  const frac = hundredths % 100n;
  return `${wholePct.toString()}.${frac.toString().padStart(2, "0")}`;
}

function normalizeTick(tick) {
  if (typeof tick !== "string") return null;
  const t = tick.toLowerCase();
  if (!/^[a-z0-9]{4}$/.test(t)) return null;
  return t;
}

function parseDec(value) {
  if (value == null) return 18;
  if (typeof value !== "string" || !/^(0|[1-9]|1[0-8])$/.test(value)) return null;
  return Number(value);
}

function isReverted(tx) {
  const status = tx.status;
  if (status == null) return false;
  if (status === 0 || status === false) return true;
  if (typeof status === "string" && /^0x0+$/i.test(status)) return true;
  return false;
}

export function readInscription(input) {
  if (typeof input !== "string" || input === "" || input === "0x") return null;
  let text = input;
  if (input.startsWith("0x") || input.startsWith("0X")) {
    text = hexToUtf8(input);
    if (text == null) return null;
  }
  if (!text.startsWith(PREFIX)) return null;
  try {
    const obj = JSON.parse(text.slice(PREFIX.length));
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { error: "invalid json" };
    return { obj };
  } catch {
    return { error: "invalid json" };
  }
}

export function createState() {
  return { tokens: {}, feed: [], listings: {}, cancelling: [] };
}

// Trading opens strictly at mint-out. There is no burn, so once minted == max it stays true.
export function tradingOpen(token) {
  return Boolean(token) && token.maxBase > 0n && token.minted === token.maxBase;
}

function lockedOf(token) {
  if (!token.locked) token.locked = {};
  return token.locked;
}

function listingsOf(state) {
  if (!state.listings) state.listings = {};
  return state.listings;
}

function cancelDelayOf(ctx) {
  const n = Number(ctx?.cancelDelay ?? DEFAULT_CANCEL_DELAY_BLOCKS);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_CANCEL_DELAY_BLOCKS;
}

// Finish delayed cancels. A listing whose cancelAt <= blockNumber returns its lot to the seller
// before any transaction of that block is applied. Calling it again, or with an earlier block, is a no-op.
export function releaseDue(state, blockNumber) {
  const released = [];
  if (!Array.isArray(state.cancelling) || state.cancelling.length === 0) return released;
  const listings = listingsOf(state);
  const waiting = [];
  for (const id of state.cancelling) {
    const listing = listings[id];
    if (!listing || listing.status !== "cancelling") continue;
    if (listing.cancelAt == null || listing.cancelAt > blockNumber) {
      waiting.push(id);
      continue;
    }
    const token = state.tokens[listing.tick];
    if (!token) continue;
    const amt = BigInt(listing.amtBase);
    const locked = lockedOf(token);
    const held = locked[listing.seller] || 0n;
    const back = held < amt ? held : amt;
    const rest = held - back;
    if (rest === 0n) delete locked[listing.seller];
    else locked[listing.seller] = rest;
    token.balances[listing.seller] = (token.balances[listing.seller] || 0n) + back;
    listing.status = "cancelled";
    listing.closedBlock = listing.cancelAt;
    released.push(listing.id);
  }
  state.cancelling = waiting;
  return released;
}

function baseEvent(tx) {
  const value = parseWei(tx.value);
  return {
    hash: typeof tx.hash === "string" ? tx.hash.toLowerCase() : "",
    blockNumber: Number(tx.blockNumber ?? 0),
    transactionIndex: Number(tx.transactionIndex ?? 0),
    op: "unknown",
    tick: "",
    from: normalizeAddress(tx.from) || "",
    amount: "",
    valid: false,
    reason: "",
    note: "",
    txTo: normalizeAddress(tx.to) || "",
    recipient: "",
    direction: "",
    dstEid: null,
    value: value == null ? "" : value.toString(),
  };
}

function finish(state, event) {
  state.feed.push(event);
  return event;
}

function senderIsContract(tx, ctx, from) {
  if (tx.contract === true) return true;
  if (typeof ctx.isContract === "function" && ctx.isContract(from)) return true;
  return false;
}

export function applyTransaction(state, tx, ctx) {
  if (isReverted(tx)) return null;
  releaseDue(state, Number(tx.blockNumber ?? 0));
  if (tx.inbound) return applyInbound(state, tx, ctx);
  if (tx.lz) return applyLz(state, tx, ctx);

  const parsed = readInscription(tx.input);
  if (!parsed) return null;
  if (parsed.error) {
    const event = baseEvent(tx);
    event.reason = "invalid json";
    return finish(state, event);
  }
  if (parsed.obj.p !== PROTOCOL_ID) return null;
  return applyOp(state, tx, ctx, parsed.obj, {});
}

function applyOp(state, tx, ctx, obj, extra) {
  const event = baseEvent(tx);
  event.op = typeof obj.op === "string" ? obj.op : "unknown";
  event.direction = extra.direction || "";
  event.dstEid = extra.dstEid ?? null;
  const tick = normalizeTick(obj.tick);
  event.tick = tick || "";
  if (!tick) {
    event.reason = "bad tick";
    return finish(state, event);
  }
  if (!OPS.has(obj.op)) {
    event.reason = "unknown op";
    return finish(state, event);
  }
  const from = event.from;
  if (!from) {
    event.reason = "bad sender";
    return finish(state, event);
  }
  if (extra.direction !== "in" && senderIsContract(tx, ctx, from)) {
    event.reason = "not an eoa";
    return finish(state, event);
  }
  if (obj.op === "deploy") return applyDeploy(state, tx, obj, event);
  if (obj.op === "mint") return applyMint(state, tx, ctx, obj, event);
  if (obj.op === "transfer") return applyTransfer(state, tx, obj, event);
  if (obj.op === "list") return applyList(state, tx, ctx, obj, event);
  if (obj.op === "buy") return applyBuy(state, tx, obj, event);
  if (obj.op === "cancel") return applyCancel(state, tx, ctx, obj, event);
  return applyLzBody(state, tx, obj, event, extra);
}

function applyDeploy(state, tx, obj, event) {
  const value = parseWei(tx.value);
  if (value == null || value !== 0n) {
    event.reason = "value must be zero";
    return finish(state, event);
  }
  if (!event.txTo || event.txTo !== event.from) {
    event.reason = "deploy must be a self-transaction";
    return finish(state, event);
  }
  const dec = parseDec(obj.dec);
  if (dec == null) {
    event.reason = "bad decimals";
    return finish(state, event);
  }
  const max = parseAmount(typeof obj.max === "string" ? obj.max : "", dec);
  const lim = parseAmount(typeof obj.lim === "string" ? obj.lim : "", dec);
  if (max == null || max <= 0n) {
    event.reason = "bad max";
    return finish(state, event);
  }
  if (lim == null || lim <= 0n) {
    event.reason = "bad lim";
    return finish(state, event);
  }
  if (lim > max) {
    event.reason = "lim exceeds max";
    return finish(state, event);
  }
  if (state.tokens[event.tick]) {
    event.reason = "tick already deployed";
    return finish(state, event);
  }
  state.tokens[event.tick] = {
    tick: event.tick,
    max: amountToDecimal(max, dec),
    lim: amountToDecimal(lim, dec),
    dec,
    maxBase: max,
    limBase: lim,
    minted: 0n,
    mintCount: 0,
    deployer: event.from,
    deployTx: event.hash,
    balances: {},
  };
  event.amount = state.tokens[event.tick].max;
  event.valid = true;
  return finish(state, event);
}

function applyMint(state, tx, ctx, obj, event) {
  const token = state.tokens[event.tick];
  if (!token) {
    event.reason = "tick not deployed";
    return finish(state, event);
  }
  const amt = parseAmount(typeof obj.amt === "string" ? obj.amt : "", token.dec);
  if (amt == null || amt <= 0n) {
    event.reason = "bad amt";
    return finish(state, event);
  }
  event.amount = obj.amt;
  const treasury = normalizeAddress(ctx.treasury || "");
  if (!treasury || event.txTo !== treasury) {
    event.reason = "mint must pay the treasury";
    event.recipient = event.txTo;
    return finish(state, event);
  }
  event.recipient = treasury;
  const value = parseWei(tx.value);
  const price = parseWei(ctx.mintPriceWei);
  if (value == null || price == null || value !== price) {
    event.reason = "mint price mismatch";
    return finish(state, event);
  }
  if (amt > token.limBase) {
    event.reason = "amt exceeds lim";
    return finish(state, event);
  }
  if (token.minted + amt > token.maxBase) {
    event.reason = "amt exceeds remaining supply";
    return finish(state, event);
  }
  token.minted += amt;
  token.mintCount += 1;
  token.balances[event.from] = (token.balances[event.from] || 0n) + amt;
  event.valid = true;
  return finish(state, event);
}

function applyTransfer(state, tx, obj, event) {
  const value = parseWei(tx.value);
  if (value == null || value !== 0n) {
    event.reason = "value must be zero";
    return finish(state, event);
  }
  if (!event.txTo || event.txTo !== event.from) {
    event.reason = "transfer must be a self-transaction";
    return finish(state, event);
  }
  const token = state.tokens[event.tick];
  if (!token) {
    event.reason = "tick not deployed";
    return finish(state, event);
  }
  const recipient = normalizeAddress(typeof obj.to === "string" ? obj.to : "");
  event.recipient = recipient || "";
  const amt = parseAmount(typeof obj.amt === "string" ? obj.amt : "", token.dec);
  if (amt == null || amt <= 0n) {
    event.reason = "bad amt";
    return finish(state, event);
  }
  event.amount = obj.amt;
  if (!recipient || recipient === ZERO_ADDRESS || recipient === event.from) {
    event.reason = "bad recipient";
    return finish(state, event);
  }
  const balance = token.balances[event.from] || 0n;
  if (balance < amt) {
    event.reason = "insufficient balance";
    return finish(state, event);
  }
  const next = balance - amt;
  if (next === 0n) delete token.balances[event.from];
  else token.balances[event.from] = next;
  token.balances[recipient] = (token.balances[recipient] || 0n) + amt;
  event.valid = true;
  return finish(state, event);
}

function normalizeId(value) {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(v)) return null;
  return v;
}

function applyList(state, tx, ctx, obj, event) {
  const value = parseWei(tx.value);
  if (value == null || value !== 0n) {
    event.reason = "value must be zero";
    return finish(state, event);
  }
  if (!event.txTo || event.txTo !== event.from) {
    event.reason = "list must be a self-transaction";
    return finish(state, event);
  }
  const token = state.tokens[event.tick];
  if (!token) {
    event.reason = "tick not deployed";
    return finish(state, event);
  }
  if (!tradingOpen(token)) {
    event.reason = "trading not open";
    return finish(state, event);
  }
  const amt = parseAmount(typeof obj.amt === "string" ? obj.amt : "", token.dec);
  if (amt == null || amt <= 0n) {
    event.reason = "bad amt";
    return finish(state, event);
  }
  event.amount = obj.amt;
  const minLot = parseAmount(String(ctx?.minLot ?? DEFAULT_MIN_LOT), token.dec) ?? 0n;
  if (amt < minLot) {
    event.reason = "below minimum lot";
    return finish(state, event);
  }
  const price = parseAmount(typeof obj.price === "string" ? obj.price : "", 18);
  if (price == null || price <= 0n) {
    event.reason = "bad price";
    return finish(state, event);
  }
  const id = normalizeId(event.hash);
  const listings = listingsOf(state);
  if (!id || listings[id]) {
    event.reason = "bad listing id";
    return finish(state, event);
  }
  const balance = token.balances[event.from] || 0n;
  if (balance < amt) {
    event.reason = "insufficient balance";
    return finish(state, event);
  }
  const next = balance - amt;
  if (next === 0n) delete token.balances[event.from];
  else token.balances[event.from] = next;
  const locked = lockedOf(token);
  locked[event.from] = (locked[event.from] || 0n) + amt;
  listings[id] = {
    id,
    tick: event.tick,
    seller: event.from,
    amt: amountToDecimal(amt, token.dec),
    amtBase: amt.toString(),
    price: amountToDecimal(price, 18),
    priceWei: price.toString(),
    status: "active",
    listBlock: event.blockNumber,
    listIndex: event.transactionIndex,
    cancelAt: null,
    closedBlock: null,
    buyer: "",
    saleTx: "",
  };
  event.listing = id;
  event.price = price.toString();
  event.valid = true;
  event.note = "locked until sold or cancelled";
  return finish(state, event);
}

function applyBuy(state, tx, obj, event) {
  const token = state.tokens[event.tick];
  if (!token) {
    event.reason = "tick not deployed";
    return finish(state, event);
  }
  const id = normalizeId(typeof obj.id === "string" ? obj.id : "");
  event.listing = id || "";
  if (!tradingOpen(token)) {
    event.reason = "trading not open";
    return finish(state, event);
  }
  const listing = id ? listingsOf(state)[id] : null;
  if (!listing || listing.tick !== event.tick) {
    event.reason = "unknown listing";
    return finish(state, event);
  }
  event.amount = listing.amt;
  event.recipient = event.from;
  const paid = parseWei(tx.value);
  const lost = event.txTo === listing.seller && paid != null && paid > 0n;
  if (listing.status === "sold") {
    event.reason = "listing already sold";
    if (lost) event.note = "payment reached the seller; nothing was delivered";
    return finish(state, event);
  }
  if (listing.status !== "active" && listing.status !== "cancelling") {
    event.reason = "listing cancelled";
    if (lost) event.note = "payment reached the seller; nothing was delivered";
    return finish(state, event);
  }
  if (event.txTo !== listing.seller) {
    event.reason = "buy must pay the seller";
    return finish(state, event);
  }
  if (event.from === listing.seller) {
    event.reason = "seller cannot buy own listing";
    return finish(state, event);
  }
  const value = paid;
  if (value == null || value !== BigInt(listing.priceWei)) {
    event.reason = "price mismatch";
    if (lost) event.note = "payment reached the seller; nothing was delivered";
    return finish(state, event);
  }
  const amt = BigInt(listing.amtBase);
  const locked = lockedOf(token);
  const held = locked[listing.seller] || 0n;
  if (held < amt) {
    event.reason = "lot not locked";
    return finish(state, event);
  }
  const rest = held - amt;
  if (rest === 0n) delete locked[listing.seller];
  else locked[listing.seller] = rest;
  token.balances[event.from] = (token.balances[event.from] || 0n) + amt;
  listing.status = "sold";
  listing.buyer = event.from;
  listing.saleTx = event.hash;
  listing.closedBlock = event.blockNumber;
  listing.cancelAt = null;
  token.saleCount = (token.saleCount || 0) + 1;
  token.volumeWei = ((token.volumeWei ? BigInt(token.volumeWei) : 0n) + value).toString();
  event.valid = true;
  return finish(state, event);
}

function applyCancel(state, tx, ctx, obj, event) {
  const value = parseWei(tx.value);
  if (value == null || value !== 0n) {
    event.reason = "value must be zero";
    return finish(state, event);
  }
  if (!event.txTo || event.txTo !== event.from) {
    event.reason = "cancel must be a self-transaction";
    return finish(state, event);
  }
  const id = normalizeId(typeof obj.id === "string" ? obj.id : "");
  event.listing = id || "";
  const listing = id ? listingsOf(state)[id] : null;
  if (!listing || listing.tick !== event.tick) {
    event.reason = "unknown listing";
    return finish(state, event);
  }
  event.amount = listing.amt;
  if (listing.seller !== event.from) {
    event.reason = "not the seller";
    return finish(state, event);
  }
  if (listing.status === "cancelling") {
    event.reason = "cancel already pending";
    return finish(state, event);
  }
  if (listing.status !== "active") {
    event.reason = `listing ${listing.status}`;
    return finish(state, event);
  }
  const delay = cancelDelayOf(ctx);
  listing.status = "cancelling";
  listing.cancelAt = event.blockNumber + delay;
  if (!Array.isArray(state.cancelling)) state.cancelling = [];
  state.cancelling.push(id);
  if (delay === 0) releaseDue(state, event.blockNumber);
  event.valid = true;
  event.note = `takes effect at block ${event.blockNumber + delay}`;
  return finish(state, event);
}

function messageObject(messageText) {
  if (typeof messageText !== "string" || messageText === "") return null;
  const parsed = readInscription(messageText);
  if (!parsed || parsed.error || parsed.obj.p !== PROTOCOL_ID) return null;
  return parsed.obj;
}

function applyLz(state, tx, ctx) {
  const obj = messageObject(tx.lz.messageText);
  if (!obj || obj.op !== "lzsend") return null;
  const dstEid = Number(tx.lz.dstEid);
  return applyOp(state, tx, ctx, obj, { direction: "out", dstEid });
}

function applyLzBody(state, tx, obj, event, extra) {
  if (extra.direction !== "out" && extra.direction !== "in") {
    event.reason = "lzsend goes through EndpointV2";
    return finish(state, event);
  }
  const token = state.tokens[event.tick];
  if (!token) {
    event.reason = "tick not deployed";
    return finish(state, event);
  }
  const recipient = normalizeAddress(typeof obj.to === "string" ? obj.to : "");
  event.recipient = recipient || "";
  const amt = parseAmount(typeof obj.amt === "string" ? obj.amt : "", token.dec);
  if (amt == null || amt <= 0n) {
    event.reason = "bad amt";
    return finish(state, event);
  }
  event.amount = obj.amt;
  if (!recipient || recipient === ZERO_ADDRESS) {
    event.reason = "bad recipient";
    return finish(state, event);
  }
  const eid = event.dstEid;
  if (!Number.isInteger(eid) || eid <= 0 || eid > 0xffffffff) {
    event.reason = "bad destination";
    return finish(state, event);
  }
  if (extra.direction === "out" && eid === CHAIN_ID) {
    event.reason = "destination is this chain";
    return finish(state, event);
  }
  if (extra.direction === "out") {
    const balance = token.balances[event.from] || 0n;
    if (balance < amt) {
      event.reason = "insufficient balance";
      return finish(state, event);
    }
    const next = balance - amt;
    if (next === 0n) delete token.balances[event.from];
    else token.balances[event.from] = next;
    event.valid = true;
    event.note = "awaiting DVN on destination";
    return finish(state, event);
  }
  if (!tx.inbound?.verified) {
    event.reason = "awaiting DVN";
    return finish(state, event);
  }
  token.balances[recipient] = (token.balances[recipient] || 0n) + amt;
  event.valid = true;
  event.note = "credited after DVN verification";
  return finish(state, event);
}

function applyInbound(state, tx, ctx) {
  const obj = messageObject(tx.inbound.messageText);
  if (!obj || obj.op !== "lzsend") return null;
  const srcEid = Number(tx.inbound.srcEid);
  return applyOp(state, tx, ctx, obj, { direction: "in", dstEid: srcEid });
}

function sumBalances(token) {
  let supply = 0n;
  for (const balance of Object.values(token.balances)) supply += balance;
  for (const balance of Object.values(token.locked || {})) supply += balance;
  return supply;
}

// Holder view: available plus locked in open listings.
function holdings(token) {
  const out = { ...token.balances };
  for (const [address, amount] of Object.entries(token.locked || {})) {
    out[address] = (out[address] || 0n) + amount;
  }
  return out;
}

export function projectState(state, { feedLimit = 20, holderLimit = 50 } = {}) {
  const token = state.tokens[ZINS.tick] || null;
  const dec = token?.dec ?? 18;
  const feed = state.feed.filter((event) => event.tick === ZINS.tick).slice(-feedLimit).reverse();
  if (!token) {
    return {
      deployed: false,
      tick: ZINS.tick,
      max: ZINS.max,
      maxDisplay: formatDecimal(ZINS.max),
      lim: ZINS.lim,
      limDisplay: formatDecimal(ZINS.lim),
      dec: 18,
      minted: "0",
      mintedRaw: "0",
      progress: 0,
      mintCount: 0,
      holderCount: 0,
      supply: "0",
      holders: [],
      feed,
      deployer: "",
    };
  }
  const entries = Object.entries(holdings(token)).filter(([, balance]) => balance > 0n);
  entries.sort((a, b) => {
    if (a[1] === b[1]) return a[0] < b[0] ? -1 : 1;
    return a[1] > b[1] ? -1 : 1;
  });
  const supply = sumBalances(token);
  return {
    deployed: true,
    tick: token.tick,
    max: token.max,
    maxDisplay: formatAmount(token.maxBase, dec),
    lim: token.lim,
    limDisplay: formatAmount(token.limBase, dec),
    dec,
    minted: formatAmount(token.minted, dec),
    mintedRaw: amountToDecimal(token.minted, dec),
    progress: token.maxBase === 0n ? 0 : Number((token.minted * 10000n) / token.maxBase) / 100,
    mintCount: token.mintCount,
    holderCount: entries.length,
    supply: formatAmount(supply, dec),
    holders: entries.slice(0, holderLimit).map(([address, balance]) => ({
      address,
      balance: formatAmount(balance, dec),
      balanceRaw: amountToDecimal(balance, dec),
      pct: formatPct(balance, supply),
    })),
    feed,
    deployer: token.deployer,
  };
}

export function lookupAddress(state, address) {
  const addr = normalizeAddress(address);
  if (!addr) return { ok: false, error: "bad address" };
  const token = state.tokens[ZINS.tick];
  const dec = token?.dec ?? 18;
  const available = token?.balances[addr] || 0n;
  const locked = token?.locked?.[addr] || 0n;
  const balance = available + locked;
  const supply = token ? sumBalances(token) : 0n;
  const events = state.feed
    .filter(
      (event) =>
        event.tick === ZINS.tick &&
        (event.from === addr || event.recipient === addr || event.txTo === addr),
    )
    .slice()
    .reverse();
  return {
    ok: true,
    address: addr,
    balance: formatAmount(balance, dec),
    balanceRaw: token ? amountToDecimal(balance, dec) : "0",
    pct: formatPct(balance, supply),
    available: formatAmount(available, dec),
    availableRaw: token ? amountToDecimal(available, dec) : "0",
    locked: formatAmount(locked, dec),
    events: events.slice(0, 50),
  };
}

const UNIT = 1000n;

// Wei per 1,000 zins, the unit the market quotes in.
function unitPriceWei(listing, dec) {
  const amt = BigInt(listing.amtBase);
  if (amt === 0n) return 0n;
  return (BigInt(listing.priceWei) * UNIT * 10n ** BigInt(dec)) / amt;
}

function listingView(listing, dec, head) {
  const unit = unitPriceWei(listing, dec);
  return {
    id: listing.id,
    seller: listing.seller,
    amount: formatAmount(BigInt(listing.amtBase), dec),
    amountRaw: listing.amt,
    price: formatAmount(BigInt(listing.priceWei), 18),
    priceRaw: listing.price,
    priceWei: listing.priceWei,
    unitPrice: formatAmount(unit, 18),
    status: listing.status,
    listBlock: listing.listBlock,
    cancelAt: listing.cancelAt,
    blocksLeft: listing.status === "cancelling" && head != null ? Math.max(0, listing.cancelAt - head) : null,
    closedBlock: listing.closedBlock,
    buyer: listing.buyer,
    saleTx: listing.saleTx,
  };
}

export function projectMarket(state, { head = null, cancelDelay = DEFAULT_CANCEL_DELAY_BLOCKS, minLot = DEFAULT_MIN_LOT, limit = 200 } = {}) {
  const token = state.tokens[ZINS.tick] || null;
  const dec = token?.dec ?? 18;
  const all = Object.values(state.listings || {}).filter((listing) => listing.tick === ZINS.tick);
  const open = all.filter((listing) => listing.status === "active" || listing.status === "cancelling");
  open.sort((a, b) => {
    const ua = unitPriceWei(a, dec);
    const ub = unitPriceWei(b, dec);
    if (ua !== ub) return ua < ub ? -1 : 1;
    if (a.listBlock !== b.listBlock) return a.listBlock - b.listBlock;
    return a.listIndex - b.listIndex;
  });
  const sales = all
    .filter((listing) => listing.status === "sold")
    .sort((a, b) => (b.closedBlock ?? 0) - (a.closedBlock ?? 0));
  let listed = 0n;
  for (const listing of open) listed += BigInt(listing.amtBase);
  const active = open.filter((listing) => listing.status === "active");
  const minted = token ? token.minted : 0n;
  const max = token ? token.maxBase : parseAmount(ZINS.max, 18);
  return {
    open: tradingOpen(token),
    deployed: Boolean(token),
    minted: formatAmount(minted, dec),
    max: formatAmount(max, dec),
    progress: max === 0n ? 0 : Number((minted * 10000n) / max) / 100,
    unit: "1,000",
    cancelDelay,
    minLot,
    head,
    floor: active.length ? formatAmount(unitPriceWei(active[0], dec), 18) : null,
    listedAmount: formatAmount(listed, dec),
    listingCount: open.length,
    saleCount: token?.saleCount || 0,
    volume: formatAmount(token?.volumeWei ? BigInt(token.volumeWei) : 0n, 18),
    listings: open.slice(0, limit).map((listing) => listingView(listing, dec, head)),
    sales: sales.slice(0, 50).map((listing) => listingView(listing, dec, head)),
    mine: null,
  };
}

export function listingsFor(state, address, { head = null } = {}) {
  const addr = normalizeAddress(address || "");
  if (!addr) return [];
  const dec = state.tokens[ZINS.tick]?.dec ?? 18;
  return Object.values(state.listings || {})
    .filter((listing) => listing.tick === ZINS.tick && listing.seller === addr)
    .sort((a, b) => b.listBlock - a.listBlock || b.listIndex - a.listIndex)
    .slice(0, 50)
    .map((listing) => listingView(listing, dec, head));
}
