# zins marketplace — design (v0.3)

Status: **Design B approved and implemented** on branch `feat/marketplace` (PR to `main`, not merged). Final owner decisions (2026-11-30): **no fee**, **no listing expiry** (delayed cancel kept), trading opens **strictly at mint-out** with no fallback date. No on-chain transactions were sent. Sections 1–3 are the original analysis. Sections 4 onward describe what was built.
Scope: a contractless market for `zins` (LZ-20) on Zero Interop Zone (chain 33002, gas ZRO), shown on https://zins-nine.vercel.app, opening only after mint-out.

---

## 1. Constraints and what we start from

**Chain.** Zero mainnet has permissioned contract deployment. So no escrow contract, no settlement contract and no ERC-20 wrapper. Everything is either:
- an EOA transaction whose calldata is a `data:application/json,{...}` inscription, plus
- deterministic indexer rules (`lib/protocol.mjs → applyTransaction`).

**What exists today (v0.2)** (from `PROTOCOL.md` and `lib/protocol.mjs`):

| op | tx shape | rule |
|---|---|---|
| deploy | 0 value, `to == from` | first valid deploy of a tick wins |
| mint | `to == TREASURY`, `value == MINT_PRICE_WEI` (1 ZRO) | `amt <= lim`, `minted + amt <= max`, no partial fill |
| transfer | 0 value, `to == from` | balance covers `amt`, recipient ≠ sender, ≠ 0x0 |
| lzsend | call to EndpointV2 `send` | debit on Zero, credit on destination after DVN |

Useful properties for us:
- `applyOp` already rejects contract senders ("not an eoa") and records unknown ops as invalid events that **move no balances**. Adding ops therefore cannot change any historical balance.
- The scanner (`lib/indexer.mjs → isInteresting`) picks up **any** tx whose input starts with the `data:application/json,` prefix, whatever its `to`. A buy tx sent to the seller with value is indexed with no scanner change.
- Mint already uses the "value to a third party + inscription calldata" pattern (pay treasury + `mint`). MetaMask already signs this shape on the live site, so a buy that pays the seller is the same UX.
- There is no burn, so `minted == max` stays true once it is reached. This makes a clean, monotonic trading gate.

**The core problem of contractless EVM trading.** A single EOA tx moves ZRO to exactly one address (`to`, `value`). The chain will not revert it if the indexer later considers the op invalid. So:
1. The ZRO payment and the token move must be in the **same tx** (atomic by indexer rule). Otherwise one leg can happen without the other.
2. Every case where the buyer's ZRO arrives but the indexer refuses to deliver is a **buyer loss**. The design has to make those cases impossible for a malicious seller and rare for honest races.
3. A fee can't be split in ZRO in the same tx (one recipient). So a fee is either taken **in zins** by indexer rule, or it isn't enforceable.

## 2. How other contractless markets do it (research summary)

- **BRC-20 (Bitcoin) — PSBT atomic swap.** The seller inscribes a `transfer` inscription (locking `amt` in a specific UTXO), then signs a PSBT input with `SIGHASH_SINGLE|ANYONECANPAY`: "spend my inscription UTXO if output N pays me X sats". The buyer completes it and broadcasts. Atomicity comes from Bitcoin's UTXO model: payment and inscription move in one tx or not at all. **Takeaway:** lock the sold amount first (the "transfer inscription" step), then sell the locked lot in one tx. EVM has no SIGHASH, so the buyer's tx has to carry the "pay seller" leg itself.
- **Ethscriptions ESIP-1 / ESIP-2.** These are marketplaces that *are* contracts. The seller deposits the ethscription into a market contract. The contract emits `ethscriptions_protocol_TransferEthscriptionForPreviousOwner(previousOwner, recipient, id)`, which indexers honour only if the contract currently owns the item and `previousOwner` is the last depositor. This solves "who deposited?" for contract escrow. **Not usable on Zero** (no contracts), but it confirms the pattern: escrow + indexer-validated conditional release.
- **ierc-20 / evm.ink-style EVM inscriptions.** The seller signs an off-chain approval (`tick, amt, value, nonce, platform`). The buyer sends ETH to the **platform address** with a `freeze_sell` inscription carrying that signature. The platform (a centralized operator) then posts `proxy_transfer` to deliver tokens and forward ETH, and shows "Pending" to stop double buys. Atomicity and refunds rely on **trusting the platform operator** (custodial payment). asc-20 / avascriptions-style markets work the same way (operator or contract).
- **Common lessons.** (a) Lock or escrow the sold amount so the seller can't spend it between listing and sale. (b) Make cancellation unable to front-run a pending buy. (c) Show "pending" in the UI to avoid honest double buys. (d) Without a contract, refunds need either a trusted operator or a design where failed buys are near-impossible.

## 3. Three designs for Zero

All three share:
- **Trading gate:** `list`/`buy` are valid only when `token.minted == token.maxBase` at that tx's position (block, txIndex). Before that: invalid, reason `trading not open`.
- **Fee (optional):** taken in zins from the lot (§5). ZRO goes 100% to the seller.
- **Price unit:** `price` = total ZRO for the whole lot, a decimal string with ≤ 18 decimals, parsed to wei with the existing `parseAmount(price, 18)`. The UI derives the unit price.

### Design A — signed off-chain listing, indexer-enforced atomic buy (no on-chain list)

**Flow.**
1. The seller signs EIP-712 `Listing{tick, amt, price, nonce, expiry, chainId=33002, verifyingContract=0x0, name="lz-20 market"}`. No tx. The site stores it in Redis.
2. The buyer sends one tx: `to = seller`, `value = price`, calldata `{"p":"lz-20","op":"buy","tick":"zins","amt":"…","price":"…","nonce":"…","exp":"…","sig":"0x…"}`.
3. The indexer recovers the signer (`viem.recoverTypedDataAddress`). It checks `signer == tx.to`, `value == price`, `block <= exp`, nonce unused, and seller balance ≥ amt. Then it moves the tokens and marks the nonce used.
4. Cancel: an on-chain `{"op":"cancel","nonce":"…"}` self-tx (or `cancelAll` raising a min-nonce).

**Trust.** No operator. Signature validity can be checked by anyone replaying the chain.

**Races / attacks.**
- ❌ **Seller rug by front-running.** The indexer doesn't know about the listing until the buy lands, so the seller's tokens are free. A seller who sees a buy in the mempool can `transfer` the zins away, or `cancel`, with a higher tip. The buyer's ZRO arrives, the buy is invalid, and the buyer loses the payment. This is unavoidable in A without adding an on-chain lock, which is B.
- Two buyers on the same listing: the second loses ZRO (same as B).
- Signature replay is prevented by nonce + chainId + tick.

**Pros:** listing is gasless and price changes are free. **Cons:** unsafe for buyers against malicious sellers, larger calldata (~65-byte sig + fields), and wallet signing UX. Zero gas is ~0.000006 ZRO per tx, so "gasless listing" is worth almost nothing here.

**Effort:** ~3 dev-days, but it is the riskiest design.

### Design B — on-chain `list` lock + paid `buy` referencing the listing (recommended)

The BRC-20 "inscribe-transfer then sell the lot" model, adapted to the account model.

**Ops (all EOA, JSON keys in this order, lowercase hex):**

```text
list    to = self,    value = 0
data:application/json,{"p":"lz-20","op":"list","tick":"zins","amt":"5000","price":"12.5"}

buy     to = seller,  value = price in wei (exact)
data:application/json,{"p":"lz-20","op":"buy","tick":"zins","id":"0x<list tx hash>"}

cancel  to = self,    value = 0
data:application/json,{"p":"lz-20","op":"cancel","tick":"zins","id":"0x<list tx hash>"}
```

**Rules.**
- **list:** valid if the gate is open, value 0, `to == from`, `amt >= MIN_LOT`, `price > 0`, and available balance ≥ amt. Effect: `balances[seller] -= amt`, `locked[seller] += amt`, and `listings[id] = {seller, amt, priceWei, status:"active"}` where `id = list tx hash`. Listings never expire.
- **buy:** valid if the gate is open, `listings[id]` exists and is `active` (or `cancelling` with `block < cancelAt`), `tx.to == listing.seller`, `value == priceWei` (exact, so a wrong amount fails rather than overpaying), and buyer ≠ seller. Effect: `locked[seller] -= amt`, `balances[buyer] += amt`, and `status = "sold"` with `buyer`, `saleTx`. No fee. Whole-lot only (no partial fills).
- **cancel:** valid if `from == listing.seller` and the listing is active. Effect: `cancelAt = block + CANCEL_DELAY`. At the first processed block ≥ `cancelAt` the listing becomes `cancelled` and the lot returns to `balances[seller]`. Buys landing before `cancelAt` still fill.
- **cancel release:** before applying the txs of block `b`, return the lot of every listing whose `cancelAt <= b` to the seller (`status = "cancelled"`). This is deterministic (block order), and the order inside a block doesn't matter because the release happens at the block boundary. (The expiry sweep from the draft was dropped with expiry.)
- **transfer / lzsend** keep using `balances` (= available). Locked zins can't be transferred, which is the point of the lock. No code change in those handlers.
- Holder views and `supply` must count `balances + locked` (otherwise supply would look like it dropped).

**Trust.** None beyond the indexer rules, which are public and replayable. The site's Redis is only a cache. Anyone can rebuild listings from chain data.

**Races / attacks.**
- **Seller rug:** impossible. The lot is locked at `list`, `transfer` and `lzsend` can't touch it, and `cancel` can't front-run because buys in the next `CANCEL_DELAY` blocks still fill.
- **Buy to the wrong address / spoofed listing:** `tx.to` must equal the listing's seller and `value` must match exactly. A buy for an unknown or filled id is invalid, and the UI never builds such a tx.
- **Two buyers on one lot (honest race):** the first in (block, txIndex) wins. The second's ZRO still reaches the seller and the buy is invalid ("already filled"). This is the only remaining loss case. Mitigations:
  1. **Soft reservation** (as on ierc-20's "Pending"): `POST /api/market/reserve` does `SET zins:mkt:resv:<id> <buyer> NX EX 90`. Other site users see "Pending" and can't build a buy for ~90 s. This covers almost all real traffic, since everyone uses this site.
  2. **Pre-send check:** right before `eth_sendTransaction` the UI re-reads the listing state and the reservation.
  3. **Public record:** a failed buy shows on the explorer as `paid seller X ZRO, unfilled`, so an honest seller can refund it by hand.
  4. *(Rejected)* An "overfill" rule that force-sells more of the seller's balance at the same price. The seller never signed for that, and it would allow griefing.
- **Reorgs:** same exposure as mint/transfer today. The UI should show a trade as final after N confirmations (config).
- **Contract senders / EIP-7702-delegated EOAs:** the existing `not an eoa` check applies to list/buy/cancel unchanged.

**Pros:** no signatures, no new crypto in the indexer, tiny calldata, the same tx shapes the site already uses, and fully trustless for buyers against sellers. **Cons:** listing costs one tx (≈0.000006 ZRO), and changing a price = cancel (with delay) + relist.

**Effort:** ~3.5–4.5 dev-days total (§9).

### Design C — operator / relay settlement (ierc-20 style), custodial

**Flow.** The buyer sends ZRO to a **market operator EOA** with a `buy` inscription. A server-side bot watches the chain and then:
1. if the lot is still available, sends `settle` (an operator-signed inscription moving the locked lot to the buyer) and forwards ZRO minus fee to the seller;
2. otherwise it refunds the buyer.

The indexer honours `settle` only from `MARKET_OPERATOR`.

**Trust.** The operator holds buyers' ZRO between payment and settlement and must be online. The hot key can be stolen. The indexer must trust one address (a protocol-level privileged key, which is a red flag for an inscription community). The bot needs a funded hot wallet and an always-on worker (Vercel cron at 1-minute granularity is marginal).

**Races.** Double buys get refunded (the only advantage over B). Front-running is handled by the operator. Fees can be in ZRO.

**Effort:** ~6–8 dev-days plus ongoing ops and key custody. Not recommended for launch. It could be added later as an optional "protected buy" path on top of B if double-buy losses ever matter.

### Comparison

| | A signed listing | **B on-chain lock** | C operator |
|---|---|---|---|
| Contracts needed | no | no | no |
| Buyer safe vs malicious seller | ❌ (front-run transfer/cancel) | ✅ (lock + cancel delay) | ✅ (if operator honest) |
| Honest double-buy loss | possible | possible, mitigated by reservation | refunded |
| Trusted party | none | none | operator key + uptime |
| Listing cost | free (sig) | 1 tx ≈ 0.000006 ZRO | 1 tx |
| Fee | in zins | in zins | in ZRO or zins |
| Indexer complexity | sig verify + nonces | escrow map + expiry sweep | B + operator settle + refunds |
| Effort | ~3 d | **~3.5–4.5 d** | ~6–8 d + ops |

## 4. Decision: Design B (approved)

B is the only design that is trustless **and** safe for buyers without a contract. The lot is locked by indexer rule at listing time (BRC-20's transfer-inscription idea), payment and delivery happen in one tx (atomic by rule), and the cancel delay closes the front-run hole. The remaining honest race is handled the way ierc-20 does it, with a site-level 90 s "Pending" reservation.

## 5. Final parameters

| name | value | note |
|---|---|---|
| fee | **none** | Owner decision. The buyer's ZRO goes to the seller in full. No fee recipient. |
| listing expiry | **none** | Owner decision. Listings stay open until sold or cancelled. |
| trading gate | **strict mint-out** | Owner decision. `minted == max`, no fallback date or block. |
| `CANCEL_DELAY_BLOCKS` | **24** | ≈ 60 s. See the measurement below. |
| `MIN_LOT` | **1** zins | Doc default. |
| reservation | **90 s** | Off-chain only (`SET NX EX 90`), not consensus. |
| activation block | not used | The strict mint-out gate already keeps every market op invalid before trading opens, and no market op exists on chain yet, so v0.2 history replays identically without it. |

**Zero block time (measured 2026-11-30, about 18:35 Europe/Bucharest (UTC+2), public RPC `https://public.evm.zero.layerzero.network`):** 240 consecutive blocks (31735–31975) spanned 608 s, a mean of **2.53 s per block**. Median gap 2 s, minimum 1 s, maximum 11 s, and 177 of 240 gaps were exactly 2 s. A first sample of block heads gave 2.2–2.6 s. So 24 blocks ≈ 61 s at the mean, ≈ 48 s at the median, and never less than 24 s.

`CANCEL_DELAY_BLOCKS` and `MIN_LOT` are consensus. They are configurable through the environment for tests, but production must keep the defaults.

## 6. What changed in the code

**`lib/protocol.mjs`**
- `OPS` gains `list`, `buy`, `cancel`. The deploy/mint/transfer/lzsend code paths are unchanged.
- New handlers `applyList`, `applyBuy`, `applyCancel`, plus `releaseDue(state, block)`. `applyTransaction` calls `releaseDue` for the tx's block first, so due cancels return at the block boundary.
- State gains `token.locked` (bigint per address, same shape as `balances`), `state.listings` (id → listing, numeric fields as decimal strings so it is JSON-safe), `state.cancelling` (ids waiting for `cancelAt`), and `token.saleCount` / `token.volumeWei`. Older state objects without these fields are upgraded lazily.
- Holder views and `supply` count `balances + locked`. `lookupAddress` adds `available` and `locked`.
- Builders `buildListTransaction`, `buildBuyTransaction` (to = seller, value = price) and `buildCancelTransaction`. `projectMarket` / `listingsFor` produce the market view (sorted by ZRO per 1,000 zins).

**`lib/indexer.mjs`**
- `ctx` carries `cancelDelay` and `minLot`, and `sessionKey` includes them.
- After each batch, `releaseDue(state, lastBlock + 1)` so reads between batches match the next block's state.
- `loadMarket(config, account)` and `readListing(config, id)`. `isInteresting` needed no change, because a buy sent to the seller still starts with the inscription prefix.

**`lib/config.mjs`**: `CANCEL_DELAY_BLOCKS`, `MIN_LOT`, `UPSTASH_REDIS_REST_URL`/`TOKEN` (or `KV_REST_API_URL`/`TOKEN`).

**`lib/reserve.mjs`**: the 90 s reservation. Upstash REST (`SET NX EX 90`, `GET`, `MGET`) when configured, with no new npm dependency. Otherwise an in-memory map per server instance.

**API**
- `GET /api/market?account=0x…` returns the market view, the account's available/locked balance and its listings, and a `pending` flag per listing.
- `POST /api/market/reserve {id, buyer}` re-checks the listing against the indexer and refuses if the market isn't open, the indexer isn't synced, the listing is sold/cancelled, a cancel is due within 4 blocks, or the buyer is the seller. Otherwise it reserves the listing for 90 s and returns the exact buy tx.

**UI**: `/market` (header link "Market").
- **Before mint-out:** "Not open yet · Trading opens after mint-out" with minted progress, and nothing else.
- **After mint-out:** floor per 1,000 zins, listed amount, sales and volume; the listings table (Buy / Pending / Cancelling / Yours); a confirm step ("You pay X ZRO to the seller and receive Y zins", with the no-refund warning); the Sell form (amount + total price, live per-1,000 preview); your listings with Cancel and the delay notice; and recent sales.

**Docs**: `PROTOCOL.md` "v0.3 — market", plus README and `.env.example`.

**Tests**: `test/market.test.mjs` covers encoding; the mint-out gate (closed before, opens in the same block as the last mint); list locking (no transfer of locked zins, holders and supply unchanged); min lot; buy (exact price, wrong `to`, self-buy, unknown id, reverted tx); **double buy** (first wins, second invalid with the "payment reached the seller" note); delayed cancel (a buy before `cancelAt` fills even after the cancel in the same block); release at `cancelAt`; `releaseDue` idempotence; old-snapshot/v0.2 compatibility; market sorting; config; reservations (memory and Upstash REST mock); and an end-to-end scan against a mock JSON-RPC.

## 7. Storage

- The chain is the source of truth. The persistence PR (Upstash snapshot of indexer state) must include the new state fields: `state.listings`, `state.cancelling`, and per-token `locked`, `saleCount`, `volumeWei`. `locked` has the same bigint-map shape as `balances`, so serialize it the same way. Listing numerics are already strings. Snapshots taken before this change load fine, because the fields are created lazily.
- Reservation keys: `zins:mkt:resv:<listing id>` = `<buyer>|<expiry ms>`, `EX 90`.
- Rough size: ~350 bytes per listing. If the listings map grows large, move it into a Redis hash in the persistence layer.

## 8. Owner actions

1. Review and merge the PR (not merged by the agent).
2. Optional but recommended once the Upstash integration from the persistence PR exists: confirm `KV_REST_API_URL` / `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_*`) are set in Vercel, so the 90 s hold is shared across serverless instances.
3. Do not set `CANCEL_DELAY_BLOCKS` or `MIN_LOT` in Vercel. The defaults are the published rules.
4. The two-wallet end-to-end test on Zero (list → buy → cancel with real ZRO) needs separate approval. Nothing was sent.

## 9. Open risks / notes

- **Honest double-buy loss** can't be fully removed without a contract or operator (C). The reservation makes it rare. It is stated in the UI confirm step and in PROTOCOL.md.
- **Reorgs:** same exposure as mint/transfer today.
- Indexer rules are consensus. Any other indexer must implement v0.3 identically. The unit tests double as test vectors.
- The mint page's "Indexed balance" (transfer form) shows the total balance including locked zins. Before mint-out locked is always 0, so this is cosmetic. Switch it to `lookup.available` when the UI cleanup PR lands.
