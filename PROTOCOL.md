# LZ-20

LZ-20 is a BRC-20-style inscription protocol for the Zero Interop Zone.

| | |
| --- | --- |
| Chain | Zero Interop Zone |
| EVM chain id | 33002 (`0x80ea`) |
| LayerZero endpoint id | 33002 |
| EndpointV2 | `0xc8cb2dfb4e970e66cc1566703cdcd25a3e7cb9c0` |
| Gas token | ZRO, 18 decimals |
| Reference code | `lib/protocol.mjs` |

There is no token contract. A wallet will not list zins as an ERC-20 or OFT. Balances exist only after an indexer applies the rules below, in block order and then transaction index. Reverted transactions are ignored. Invalid operations are recorded and do not move balances.

zins is the first ticker.

| Field | Value |
| --- | --- |
| tick | `zins` |
| max | `21000000` |
| lim | `1000` |
| dec | `18` |

## Calldata

An inscription is UTF-8 calldata:

```text
data:application/json,<json>
```

The reference encoder emits compact JSON, with the key order in the examples, and lowercases `tick` and addresses. Parsers accept whitespace. `p` must be `lz-20`. `tick` is four characters from `a-z` and `0-9`, compared case-insensitively. Amounts are decimal strings in whole tokens, with at most `dec` fractional digits. No exponents, no leading zeros.

Every operation must be sent by an EOA.

## v0.2 — paid mint

v0.1 treated mint like deploy and transfer: a 0-value transaction to self.

v0.2 changes mint only. A mint is valid only when both of these hold:

- `to` equals `TREASURY_ADDRESS`
- `value` equals `MINT_PRICE_WEI` (default `1000000000000000000`, which is 1 ZRO)

Any other destination or value is an invalid mint. The sender is the account that receives the zins. Deploy and transfer stay 0-value transactions to self.

`TREASURY_ADDRESS` and `MINT_PRICE_WEI` are indexer configuration. `MINT_PRICE` is accepted as an alias for the wei price. The default treasury is `0x51cBfeFf1290026425d001EFB339e0aC95F949e2`. It must be a checksummed (EIP-55) address; a lowercase or mis-cased address is rejected, and so is the zero address. The site shows the price and the treasury before the wallet signs.

## deploy

```json
{"p":"lz-20","op":"deploy","tick":"zins","max":"21000000","lim":"1000","dec":"18"}
```

Valid when value is 0, `to` equals `from`, the tick is free, `max` and `lim` are positive, `lim` is at most `max`, and `dec` is an integer from 0 to 18 (`18` when omitted). The first valid deploy of a tick wins.

## mint

```json
{"p":"lz-20","op":"mint","tick":"zins","amt":"1000"}
```

Valid when the tick is deployed, the paid-mint rule above holds, `amt` is positive, `amt` is at most `lim`, and `minted + amt` is at most `max`. The whole mint is rejected when it would pass the cap. There is no partial fill.

## transfer

```json
{"p":"lz-20","op":"transfer","tick":"zins","amt":"100","to":"0xrecipient"}
```

Valid when value is 0, the transaction `to` equals `from`, the tick is deployed, the JSON `to` is an address other than the sender or the zero address, and the sender's balance covers `amt`.

## lzsend

lzsend is not a self-inscription. The wallet calls EndpointV2 `send`. The LayerZero `message` bytes are the UTF-8 inscription:

```json
{"p":"lz-20","op":"lzsend","tick":"zins","amt":"100","to":"0xrecipient"}
```

`dstEid` comes from the `send` parameters. A valid source send debits the sender immediately, including when the call carries a messaging fee. The destination indexer credits JSON `to` only after DVN verification. `dstEid` must not be 33002. An lzsend placed in ordinary self-calldata is invalid.

The scanner in this repo debits outbound sends it can see on Zero. It applies an inbound credit when a verified message body is supplied to the same rules. Reading other chains for cross-chain inbound messages is outside this MVP. Demo data includes one verified inbound credit so the rule is visible.

## Indexer order

Sort by block number, then transaction index. The first valid deploy wins. Mints that arrive after `max` is reached are invalid. A balance is the sum of valid mints, transfers, outbound lzsend debits, and verified inbound credits for that address.

## v0.3 — market

v0.3 adds three operations so zins can be traded for ZRO without a contract. Zero does not allow arbitrary contract deployment, so the market is calldata plus the indexer rules below. deploy, mint, transfer and lzsend are unchanged. Before v0.3, `list`, `buy` and `cancel` were unknown ops and moved nothing. They still move nothing until trading opens, so every v0.2 balance replays identically.

There is no marketplace fee. The buyer pays the seller directly, in full.

### Trading gate

`list` and `buy` are valid only after **mint-out**: `minted` equals `max` for the tick at that transaction's position (block, then transaction index). There is no burn, so the gate never closes again. There is no fallback date. Before mint-out both ops are invalid with reason `trading not open`.

### list

```json
{"p":"lz-20","op":"list","tick":"zins","amt":"5000","price":"12.5"}
```

A 0-value transaction to self. `amt` is in zins (same rules as transfer). `price` is the **total** price of the lot in ZRO, a decimal string with at most 18 fractional digits, and must be positive. `amt` must be at least `MIN_LOT` (default `1`) and at most the sender's available balance.

A valid list moves `amt` from the seller's available balance to a locked balance and opens a listing whose **id is the list transaction hash**. Locked zins cannot be transferred, bridged or listed again. They still belong to the seller and count in holder balances and supply. Listings do not expire.

### buy

```json
{"p":"lz-20","op":"buy","tick":"zins","id":"0x<list tx hash>"}
```

The buyer sends **one** transaction **to the seller** with `value` equal to the listing price in wei, exactly. The payment and the delivery are the same transaction. A buy is valid when the gate is open, the listing exists for this tick, it is active (or its cancel is not yet due, see below), the transaction `to` is the seller, `value` equals the price, and the buyer is not the seller.

A valid buy moves the whole lot from the seller's locked balance to the buyer's available balance and marks the listing `sold`. There are no partial fills.

Lots fill first come, first served, in (block, transaction index) order. **A later buy of the same listing is invalid (`listing already sold`), and its ZRO has already reached the seller.** Without a contract the chain cannot refund it. The site holds a listing for one buyer for 90 seconds while they sign, so this only happens when two people pay outside that hold. A wrong price or a wrong `to` is also invalid and also not refunded by the protocol. Use the builders in `lib/protocol.mjs`.

### cancel

```json
{"p":"lz-20","op":"cancel","tick":"zins","id":"0x<list tx hash>"}
```

A 0-value transaction to self, from the seller, for an active listing. A cancel does not take effect at once. It sets `cancelAt = block + CANCEL_DELAY_BLOCKS` (default `24`). A buy that lands in any block **before** `cancelAt` still fills, even in the same block as the cancel or after it in that block. Before the first transaction of block `cancelAt` is applied, the lot returns to the seller's available balance and the listing becomes `cancelled`. The delay stops a seller from cancelling ahead of a buy that is already on its way.

`CANCEL_DELAY_BLOCKS = 24` is about one minute. Zero averaged 2.53 s per block over 240 blocks on the public RPC on 2026-11-30 (median gap 2 s).

### Market parameters

| Parameter | Default | Note |
| --- | --- | --- |
| `CANCEL_DELAY_BLOCKS` | `24` | About 60 s at 2.5 s per block. |
| `MIN_LOT` | `1` | Smallest listable amount, in zins. |
| fee | none | The buyer's ZRO goes to the seller in full. |
| expiry | none | Listings stay open until sold or cancelled. |

These are consensus rules. Every indexer must use the same values. Changing one changes how history replays.

### Indexer order (v0.3)

Sort by block number, then transaction index. Before applying the transactions of a block, return the lots of every listing whose `cancelAt` is at or before that block. A holder's balance is available plus locked. Invalid market ops are recorded and move nothing.
