import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { loadConfig } from "../lib/config.mjs";
import { loadMarket, scanToHead } from "../lib/indexer.mjs";
import {
  applyTransaction,
  buildBuyTransaction,
  buildCancelTransaction,
  buildListTransaction,
  createState,
  DEFAULT_CANCEL_DELAY_BLOCKS,
  DEFAULT_MINT_PRICE_WEI,
  deployOp,
  encodeInscription,
  hexToUtf8,
  inscriptionCalldata,
  lookupAddress,
  mintOp,
  projectMarket,
  projectState,
  releaseDue,
  transferOp,
  tradingOpen,
} from "../lib/protocol.mjs";
import { reserve, reservations, RESERVATION_SECONDS } from "../lib/reserve.mjs";

const treasury = "0x2222222222222222222222222222222222222222";
const alice = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const bob = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const carol = "0xcccccccccccccccccccccccccccccccccccccccc";
const WEI = 10n ** 18n;
const ctx = { treasury, mintPriceWei: DEFAULT_MINT_PRICE_WEI, cancelDelay: 24, minLot: "1" };

let counter = 0;
function hash() {
  counter += 1;
  return "0x" + counter.toString(16).padStart(64, "0");
}

function tx({ from, to = from, value = "0", op, block, index = 0, status = "0x1" }) {
  return {
    hash: hash(),
    from,
    to,
    value,
    status,
    blockNumber: block,
    transactionIndex: index,
    input: inscriptionCalldata(op),
  };
}

function apply(state, input, c = ctx) {
  return applyTransaction(state, tx(input), c);
}

function list(state, from, amt, price, block, index = 0, c = ctx) {
  const built = buildListTransaction({ amt, price, from });
  return applyTransaction(
    state,
    { hash: hash(), from, to: built.to, value: built.value, status: "0x1", blockNumber: block, transactionIndex: index, input: built.data },
    c,
  );
}

function buy(state, from, listing, block, index = 0, overrides = {}) {
  const built = buildBuyTransaction({ id: listing.id, seller: listing.seller, priceWei: listing.priceWei });
  return applyTransaction(
    state,
    {
      hash: hash(),
      from,
      to: overrides.to ?? built.to,
      value: overrides.value ?? built.value,
      status: "0x1",
      blockNumber: block,
      transactionIndex: index,
      input: built.data,
    },
    ctx,
  );
}

function cancel(state, from, id, block, index = 0, c = ctx) {
  const built = buildCancelTransaction({ id, from });
  return applyTransaction(
    state,
    { hash: hash(), from, to: built.to, value: "0", status: "0x1", blockNumber: block, transactionIndex: index, input: built.data },
    c,
  );
}

// A 3,000-supply tick so mint-out takes three mints. alice mints 2,000 and bob 1,000.
function world({ mintOut = true } = {}) {
  const state = createState();
  apply(state, { from: alice, op: deployOp({ tick: "zins", max: "3000", lim: "1000", dec: "18" }), block: 1 });
  apply(state, { from: alice, to: treasury, value: DEFAULT_MINT_PRICE_WEI, op: mintOp("zins", "1000"), block: 2 });
  apply(state, { from: alice, to: treasury, value: DEFAULT_MINT_PRICE_WEI, op: mintOp("zins", "1000"), block: 3 });
  if (mintOut) apply(state, { from: bob, to: treasury, value: DEFAULT_MINT_PRICE_WEI, op: mintOp("zins", "1000"), block: 4 });
  return state;
}

const bal = (state, who) => state.tokens.zins.balances[who] || 0n;
const locked = (state, who) => state.tokens.zins.locked?.[who] || 0n;
const Z = (n) => BigInt(n) * WEI;

test("market ops encode as self-transactions and a paid buy to the seller", () => {
  const id = "0x" + "ab".repeat(32);
  const l = buildListTransaction({ amt: "500", price: "2.5", from: alice.toUpperCase().replace("0X", "0x") });
  assert.equal(l.to, alice);
  assert.equal(l.value, "0");
  assert.equal(l.text, 'data:application/json,{"p":"lz-20","op":"list","tick":"zins","amt":"500","price":"2.5"}');
  const b = buildBuyTransaction({ id, seller: alice, priceWei: "2500000000000000000" });
  assert.equal(b.to, alice);
  assert.equal(b.value, "2500000000000000000");
  assert.equal(hexToUtf8(b.data), `data:application/json,{"p":"lz-20","op":"buy","tick":"zins","id":"${id}"}`);
  const c = buildCancelTransaction({ id, from: alice });
  assert.equal(c.to, alice);
  assert.equal(c.text, `data:application/json,{"p":"lz-20","op":"cancel","tick":"zins","id":"${id}"}`);
  assert.equal(DEFAULT_CANCEL_DELAY_BLOCKS, 24);
});

test("trading stays closed until minted == max", () => {
  const state = world({ mintOut: false });
  assert.equal(tradingOpen(state.tokens.zins), false);
  const listed = list(state, alice, "500", "1", 10);
  assert.equal(listed.valid, false);
  assert.equal(listed.reason, "trading not open");
  assert.equal(bal(state, alice), Z(2000));
  assert.equal(locked(state, alice), 0n);
  assert.deepEqual(state.listings, {});
  const fakeBuy = buy(state, bob, { id: "0x" + "11".repeat(32), seller: alice, priceWei: WEI.toString() }, 10, 1);
  assert.equal(fakeBuy.valid, false);
  assert.equal(fakeBuy.reason, "trading not open");
  assert.equal(projectMarket(state).open, false);

  // The last mint opens the market for later transactions in the same block.
  apply(state, { from: bob, to: treasury, value: DEFAULT_MINT_PRICE_WEI, op: mintOp("zins", "1000"), block: 11, index: 0 });
  assert.equal(tradingOpen(state.tokens.zins), true);
  assert.equal(list(state, alice, "500", "1", 11, 1).valid, true);
  assert.equal(projectMarket(state).open, true);
});

test("list locks the lot: it cannot be transferred and still counts for holders", () => {
  const state = world();
  const event = list(state, alice, "1500", "3", 10);
  assert.equal(event.valid, true);
  assert.equal(event.listing, event.hash);
  assert.equal(bal(state, alice), Z(500));
  assert.equal(locked(state, alice), Z(1500));
  const listing = state.listings[event.hash];
  assert.equal(listing.status, "active");
  assert.equal(listing.priceWei, Z(3).toString());
  assert.equal(listing.seller, alice);

  const moved = apply(state, { from: alice, op: transferOp({ tick: "zins", amt: "1000", to: carol }), block: 11 });
  assert.equal(moved.valid, false);
  assert.equal(moved.reason, "insufficient balance");

  const view = projectState(state);
  assert.equal(view.supply, "3,000");
  assert.equal(view.holders.find((h) => h.address === alice).balance, "2,000");
  const who = lookupAddress(state, alice);
  assert.equal(who.balance, "2,000");
  assert.equal(who.available, "500");
  assert.equal(who.locked, "1,500");

  assert.equal(list(state, alice, "501", "1", 12).reason, "insufficient balance");
  assert.equal(list(state, alice, "0", "1", 12).reason, "bad amt");
  assert.equal(list(state, alice, "1", "0", 12).reason, "bad price");
  assert.equal(list(state, alice, "1", "1e3", 12).reason, "bad price");
  const notSelf = apply(state, { from: alice, to: bob, op: { p: "lz-20", op: "list", tick: "zins", amt: "1", price: "1" }, block: 12 });
  assert.equal(notSelf.reason, "list must be a self-transaction");
  const paid = apply(state, { from: alice, value: "1", op: { p: "lz-20", op: "list", tick: "zins", amt: "1", price: "1" }, block: 12 });
  assert.equal(paid.reason, "value must be zero");
});

test("minimum lot is enforced", () => {
  const state = world();
  const strict = { ...ctx, minLot: "1000" };
  assert.equal(list(state, alice, "999", "1", 10, 0, strict).reason, "below minimum lot");
  assert.equal(list(state, alice, "1000", "1", 10, 1, strict).valid, true);
});

test("buy pays the seller the exact price and moves the lot atomically", () => {
  const state = world();
  const listed = list(state, alice, "1000", "2.5", 10);
  const listing = state.listings[listed.hash];

  assert.equal(buy(state, carol, listing, 11, 0, { value: Z(2).toString() }).reason, "price mismatch");
  assert.equal(buy(state, carol, listing, 11, 1, { value: (Z(3)).toString() }).reason, "price mismatch");
  assert.equal(buy(state, carol, listing, 11, 2, { to: bob }).reason, "buy must pay the seller");
  assert.equal(buy(state, alice, listing, 11, 3).reason, "seller cannot buy own listing");
  assert.equal(buy(state, carol, { ...listing, id: "0x" + "99".repeat(32) }, 11, 4).reason, "unknown listing");
  const reverted = applyTransaction(
    state,
    { ...tx({ from: carol, to: alice, value: listing.priceWei, op: { p: "lz-20", op: "buy", tick: "zins", id: listing.id }, block: 11 }), status: "0x0" },
    ctx,
  );
  assert.equal(reverted, null);
  assert.equal(listing.status, "active");

  const bought = buy(state, carol, listing, 12, 0);
  assert.equal(bought.valid, true);
  assert.equal(bal(state, carol), Z(1000));
  assert.equal(locked(state, alice), 0n);
  assert.equal(bal(state, alice), Z(1000));
  assert.equal(listing.status, "sold");
  assert.equal(listing.buyer, carol);
  assert.equal(listing.saleTx, bought.hash);
  assert.equal(state.tokens.zins.saleCount, 1);
  const market = projectMarket(state);
  assert.equal(market.saleCount, 1);
  assert.equal(market.volume, "2.5");
  assert.equal(market.listings.length, 0);
  assert.equal(market.sales[0].buyer, carol);
  // The buyer can move what they bought.
  assert.equal(apply(state, { from: carol, op: transferOp({ tick: "zins", amt: "1000", to: bob }), block: 13 }).valid, true);
});

test("double buy: the first buy in block order wins, the second delivers nothing", () => {
  const state = world();
  const listing = state.listings[list(state, alice, "1000", "1", 10).hash];
  const first = buy(state, bob, listing, 20, 3);
  const second = buy(state, carol, listing, 20, 4);
  const third = buy(state, carol, listing, 21, 0);
  assert.equal(first.valid, true);
  assert.equal(second.valid, false);
  assert.equal(second.reason, "listing already sold");
  assert.equal(second.note, "payment reached the seller; nothing was delivered");
  assert.equal(third.reason, "listing already sold");
  assert.equal(bal(state, bob), Z(2000));
  assert.equal(bal(state, carol), 0n);
  assert.equal(listing.buyer, bob);
  assert.equal(state.tokens.zins.saleCount, 1);
  assert.equal(projectState(state).supply, "3,000");
});

test("cancel is delayed so it cannot front-run a buy", () => {
  const state = world();
  const listing = state.listings[list(state, alice, "1000", "1", 10).hash];
  assert.equal(cancel(state, bob, listing.id, 30).reason, "not the seller");

  // Cancel lands first in block 30; a buy later in the same block, or before block 54, still fills.
  const cancelled = cancel(state, alice, listing.id, 30, 1);
  assert.equal(cancelled.valid, true);
  assert.equal(listing.status, "cancelling");
  assert.equal(listing.cancelAt, 54);
  assert.equal(cancel(state, alice, listing.id, 31).reason, "cancel already pending");
  assert.equal(projectMarket(state, { head: 40 }).listings[0].blocksLeft, 14);
  const bought = buy(state, carol, listing, 53, 0);
  assert.equal(bought.valid, true);
  assert.equal(listing.status, "sold");
  assert.equal(bal(state, carol), Z(1000));
  assert.equal(bal(state, alice), Z(1000));
  // Nothing comes back later: the lot is gone.
  releaseDue(state, 100);
  assert.equal(bal(state, alice), Z(1000));
  assert.equal(listing.status, "sold");
});

test("a due cancel returns the lot before that block's transactions", () => {
  const state = world();
  const listing = state.listings[list(state, alice, "1500", "1", 10).hash];
  cancel(state, alice, listing.id, 30);
  assert.equal(locked(state, alice), Z(1500));
  const late = buy(state, carol, listing, 54, 0);
  assert.equal(late.valid, false);
  assert.equal(late.reason, "listing cancelled");
  assert.equal(listing.status, "cancelled");
  assert.equal(listing.closedBlock, 54);
  assert.equal(bal(state, alice), Z(2000));
  assert.equal(locked(state, alice), 0n);
  assert.equal(bal(state, carol), 0n);
  assert.equal(cancel(state, alice, listing.id, 60).reason, "listing cancelled");
  // The returned zins are spendable again in the same block they came back.
  assert.equal(apply(state, { from: alice, op: transferOp({ tick: "zins", amt: "2000", to: bob }), block: 54, index: 1 }).valid, true);
});

test("releaseDue between batches matches per-block release", () => {
  const state = world();
  const listing = state.listings[list(state, alice, "1000", "1", 10).hash];
  cancel(state, alice, listing.id, 30);
  assert.deepEqual(releaseDue(state, 53), []);
  assert.equal(listing.status, "cancelling");
  assert.deepEqual(releaseDue(state, 54), [listing.id]);
  assert.equal(listing.status, "cancelled");
  assert.equal(bal(state, alice), Z(2000));
  assert.deepEqual(releaseDue(state, 54), []);
  assert.equal(bal(state, alice), Z(2000));
});

test("v0.2 history and older state snapshots are unaffected", () => {
  const plain = world();
  const before = JSON.stringify(projectState(plain), (_, v) => (typeof v === "bigint" ? v.toString() : v));
  // An older snapshot without market fields still applies market ops.
  delete plain.listings;
  delete plain.cancelling;
  const again = JSON.stringify(projectState(plain), (_, v) => (typeof v === "bigint" ? v.toString() : v));
  assert.equal(again, before);
  const event = list(plain, alice, "10", "1", 10);
  assert.equal(event.valid, true);
  assert.ok(plain.listings[event.hash]);
  // Mint and transfer rules are unchanged by the new ops.
  const extraMint = apply(plain, { from: carol, to: treasury, value: DEFAULT_MINT_PRICE_WEI, op: mintOp("zins", "1000"), block: 11 });
  assert.equal(extraMint.reason, "amt exceeds remaining supply");
  assert.equal(encodeInscription(mintOp()), 'data:application/json,{"p":"lz-20","op":"mint","tick":"zins","amt":"1000"}');
});

test("market view sorts by price per 1,000 zins", () => {
  const state = world();
  list(state, alice, "1000", "3", 10, 0);
  list(state, alice, "500", "1", 10, 1); // 2 ZRO per 1,000
  list(state, bob, "1000", "2.5", 10, 2);
  const market = projectMarket(state, { head: 10 });
  assert.deepEqual(
    market.listings.map((row) => row.unitPrice),
    ["2", "2.5", "3"],
  );
  assert.equal(market.floor, "2");
  assert.equal(market.listedAmount, "2,500");
  assert.equal(market.listingCount, 3);
});

test("config reads the market rules", () => {
  const base = loadConfig({});
  assert.equal(base.cancelDelay, 24);
  assert.equal(base.minLot, "1");
  const custom = loadConfig({ CANCEL_DELAY_BLOCKS: "40", MIN_LOT: "1000", KV_REST_API_URL: "https://x.upstash.io/", KV_REST_API_TOKEN: "t" });
  assert.equal(custom.cancelDelay, 40);
  assert.equal(custom.minLot, "1000");
  assert.equal(custom.redisUrl, "https://x.upstash.io");
  assert.equal(loadConfig({ CANCEL_DELAY_BLOCKS: "-1" }).cancelDelay, 24);
});

test("a reservation holds a listing for one buyer for 90 seconds", async () => {
  const config = loadConfig({});
  const id = "0x" + "77".repeat(32);
  const t0 = 1_000_000;
  assert.equal(RESERVATION_SECONDS, 90);
  assert.equal((await reserve(config, id, bob, { now: t0 })).ok, true);
  assert.equal((await reserve(config, id, bob.toUpperCase().replace("0X", "0x"), { now: t0 + 1000 })).ok, true);
  const other = await reserve(config, id, carol, { now: t0 + 2000 });
  assert.equal(other.ok, false);
  assert.equal(other.holder, bob);
  assert.deepEqual(Object.keys(await reservations(config, [id], { now: t0 + 3000 })), [id]);
  assert.equal((await reserve(config, id, carol, { now: t0 + 91_000 })).ok, true);
  assert.deepEqual(await reservations(config, [id], { now: t0 + 200_000 }), {});
});

test("reservations use Upstash REST when configured", async () => {
  const calls = [];
  const store = new Map();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const command = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.authorization, command });
    let result = null;
    if (command[0] === "SET") {
      if (!store.has(command[1])) {
        store.set(command[1], command[2]);
        result = "OK";
      }
    } else if (command[0] === "GET") result = store.get(command[1]) ?? null;
    else if (command[0] === "MGET") result = command.slice(1).map((k) => store.get(k) ?? null);
    return new Response(JSON.stringify({ result }), { status: 200 });
  };
  try {
    const config = loadConfig({ UPSTASH_REDIS_REST_URL: "https://r.upstash.io", UPSTASH_REDIS_REST_TOKEN: "tok" });
    const id = "0x" + "88".repeat(32);
    assert.equal((await reserve(config, id, bob, { now: 5 })).ok, true);
    assert.equal((await reserve(config, id, carol, { now: 6 })).ok, false);
    assert.deepEqual(calls[0].command.slice(3), ["NX", "EX", "90"]);
    assert.equal(calls[0].auth, "Bearer tok");
    assert.equal(calls[0].url, "https://r.upstash.io");
    const held = await reservations(config, [id, "0x" + "99".repeat(32)], { now: 7 });
    assert.deepEqual(Object.keys(held), [id]);
  } finally {
    globalThis.fetch = original;
  }
});

function listen(handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const json = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    try {
      const result = await handler(json.method, json.params || []);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: json.id, result }));
    } catch (error) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: json.id, error: { code: -32000, message: error.message } }));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

test("the scanner indexes list, buy and a delayed cancel end to end", async () => {
  const oneZro = "0xde0b6b3a7640000";
  const listA = buildListTransaction({ amt: "1000", price: "1", from: alice });
  const listB = buildListTransaction({ amt: "1000", price: "2", from: bob });
  const idA = "0x" + "a1".repeat(32);
  const idB = "0x" + "b2".repeat(32);
  const plan = [
    { from: alice, to: alice, value: "0x0", input: inscriptionCalldata(deployOp({ tick: "zins", max: "2000", lim: "1000", dec: "18" })) },
    { from: alice, to: treasury, value: oneZro, input: inscriptionCalldata(mintOp("zins", "1000")) },
    { from: bob, to: treasury, value: oneZro, input: inscriptionCalldata(mintOp("zins", "1000")) },
    { from: alice, to: listA.to, value: "0x0", input: listA.data, hash: idA },
    { from: bob, to: listB.to, value: "0x0", input: listB.data, hash: idB },
    { from: alice, to: alice, value: "0x0", input: buildCancelTransaction({ id: idA, from: alice }).data },
    { from: carol, to: bob, value: "0x1bc16d674ec80000", input: buildBuyTransaction({ id: idB, seller: bob, priceWei: "2000000000000000000" }).data },
  ];
  const head = 12;
  const blocks = [];
  for (let n = 0; n <= head; n++) {
    const tx = plan[n];
    blocks.push(
      tx
        ? [{ hash: tx.hash || "0x" + (n + 1).toString(16).padStart(64, "0"), blockNumber: "0x" + n.toString(16), transactionIndex: "0x0", ...tx }]
        : [],
    );
  }
  const rpc = await listen(async (method, params) => {
    if (method === "eth_chainId") return "0x80ea";
    if (method === "eth_blockNumber") return "0x" + head.toString(16);
    if (method === "eth_getCode") return "0x";
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(params[0]));
      return { number: params[0], transactions: blocks[n] };
    }
    if (method === "eth_getBlockReceipts") {
      const n = Number(BigInt(params[0]));
      return blocks[n].map((tx) => ({ transactionHash: tx.hash, status: "0x1" }));
    }
    throw new Error(`unexpected ${method}`);
  });
  try {
    const config = loadConfig({
      ZERO_RPC_URL: rpc.url,
      TREASURY_ADDRESS: "0x2222222222222222222222222222222222222222",
      START_BLOCK: "0",
      INDEX_BATCH: "4",
      CANCEL_DELAY_BLOCKS: "3",
    });
    const summary = await scanToHead(config);
    assert.equal(summary.indexing.done, true);
    const payload = await loadMarket(config, alice);
    assert.equal(payload.mode, "live");
    assert.equal(payload.synced, true);
    assert.equal(payload.market.open, true);
    assert.equal(payload.market.listings.length, 0);
    assert.equal(payload.market.saleCount, 1);
    assert.equal(payload.market.sales[0].buyer, carol);
    assert.equal(payload.market.sales[0].price, "2");
    const mine = payload.market.mine;
    assert.equal(mine.length, 1);
    assert.equal(mine[0].status, "cancelled");
    assert.equal(mine[0].closedBlock, 8);
    assert.equal(payload.account.available, "1,000");
    assert.equal(payload.account.locked, "0");
  } finally {
    rpc.server.close();
  }
});
