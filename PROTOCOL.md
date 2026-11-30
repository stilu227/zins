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

`TREASURY_ADDRESS` and `MINT_PRICE_WEI` are indexer configuration. `MINT_PRICE` is accepted as an alias for the wei price. The default treasury is `0x51cBfeFf1290026425d001EFB339e0aC95F949e2`. It must be a checksummed (EIP-55) address; a lowercase or mis-cased address is rejected, and so is the zero address. The site does not display that address.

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

A checkpoint row stays after it has been verified. A later `eth_getTransactionByHash` that returns null, because the public RPC pruned the block, does not remove it.

The scanner prefers a receipt. When the receipt is gone but the transaction is still in a canonical block body, a value transfer to the treasury EOA is accepted if `gas` is at least the intrinsic gas: 21000 plus the calldata cost (4 per zero byte, 16 per other byte). A block will not include a transaction under that floor. An EOA runs no code, so the transfer cannot run out of gas once the floor is met. Any other missing receipt still stops that block.
