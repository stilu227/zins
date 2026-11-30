// LZ-20 reference encoder and indexer rules.
// PROTOCOL.md is the spec. v0.2 replaced free self-mints with a paid mint.

export const PREFIX = "data:application/json,";
export const PROTOCOL_ID = "lz-20";
export const CHAIN_ID = 33002;
export const CHAIN_ID_HEX = "0x80ea";
export const ENDPOINT_V2 = "0xc8cb2dfb4e970e66cc1566703cdcd25a3e7cb9c0";
export const DEFAULT_MINT_PRICE_WEI = "1000000000000000000";
export const DEFAULT_TREASURY = "0x51cBfeFf1290026425d001EFB339e0aC95F949e2";
export const ZERO_ADDRESS = "0x" + "0".repeat(40);
export const ZINS = {
  tick: "zins",
  max: "21000000",
  lim: "1000",
  dec: "18",
};

const OPS = new Set(["deploy", "mint", "transfer", "lzsend"]);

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
  return { tokens: {}, feed: [] };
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
  return supply;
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
  const entries = Object.entries(token.balances).filter(([, balance]) => balance > 0n);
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
  const balance = token?.balances[addr] || 0n;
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
    events: events.slice(0, 50),
  };
}
