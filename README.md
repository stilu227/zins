# zins

Mint and explore **zins**, the first ticker of LZ-20. LZ-20 is a BRC-20-style inscription protocol on Zero (EVM chain id 33002, LayerZero endpoint id 33002). Gas is ZRO. zins has a max of 21,000,000, a limit of 1,000 per mint, and 18 decimals.

Balances come from the indexer in this repo. zins is not an on-chain token and not an OFT.

The rules live in [PROTOCOL.md](PROTOCOL.md) and `lib/protocol.mjs`. The site imports that module for the mint and transfer calldata, and the tests check the bytes against it.

## v0.2 — paid mint

A mint is a transaction that pays exactly `MINT_PRICE_WEI` (default 1 ZRO, `1000000000000000000` wei) **to `TREASURY_ADDRESS`**, with the mint inscription in calldata.

Deploy and transfer stay 0-value transactions to the sender. v0.1 free self-mints are no longer valid.

The default treasury is `0x51cBfeFf1290026425d001EFB339e0aC95F949e2`. It has to be an EIP-55 checksummed address. The price and that address are shown before any signature. This site never asks for a private key. The wallet signs.

## v0.3 — market

`/market` trades zins for ZRO with no contract and no fee. A seller locks a lot with a `list` self-transaction. A buyer sends one transaction that pays the seller the exact price and carries a `buy` op, and the indexer moves the lot in that same transaction. `cancel` takes effect 24 blocks (about a minute) later, so it cannot front-run a buy. The page stays closed and shows **Trading opens after mint-out** until `minted == max`. Rules are in [PROTOCOL.md](PROTOCOL.md#v03--market).

## Run locally

```bash
npm install
npm test
npm run dev
```

The dev server listens on [http://127.0.0.1:3456](http://127.0.0.1:3456). Mint is `/`. The explorer is `/explorer`.

With `ZERO_RPC_URL` unset, the mint page says **Mint opens when Zero's public RPC goes live** and the button stays off. The explorer serves a simulated history and labels it **DEMO DATA**. Set `ZERO_RPC_URL` later and redeploy; no code change is required. The mint turns on only after `eth_chainId` is `0x80ea` and a block read succeeds. A 429 or a dead endpoint shows **Zero RPC is busy / not live yet**, pauses further reads for about a minute, and leaves the explorer on demo data until a scan succeeds.

To index a live or local chain:

```bash
export ZERO_RPC_URL=http://127.0.0.1:8545
export START_BLOCK=0
export TREASURY_ADDRESS=0x51cBfeFf1290026425d001EFB339e0aC95F949e2
export MINT_PRICE_WEI=1000000000000000000
export EXPLORER_BASE_URL=https://your-explorer.example
npm run dev
```

`npm run index` prints a JSON summary. It uses the same demo history when `ZERO_RPC_URL` is empty, and otherwise scans from `START_BLOCK`.

`npm test` checks the reference calldata, the paid-mint rules, the demo balances, and a scan against a mock JSON-RPC.

## Environment

| Variable | Role |
| --- | --- |
| `ZERO_RPC_URL` | Optional. Leave empty to ship coming-soon mint and DEMO DATA. Set a Zero JSON-RPC later to turn mint and live indexing on. Server-only. |
| `START_BLOCK` | First block to scan. Default `0`. Set this near the deploy block on a long chain. |
| `EXPLORER_BASE_URL` | Optional. Transaction links are `{EXPLORER_BASE_URL}/tx/{hash}`. |
| `TREASURY_ADDRESS` | Account that must receive a valid mint. Default `0x51cBfeFf1290026425d001EFB339e0aC95F949e2`. Must be EIP-55 checksummed. The zero address is rejected. |
| `MINT_PRICE_WEI` | Exact wei of a valid mint. Default `1000000000000000000` (1 ZRO). |
| `MINT_PRICE` | Alias of `MINT_PRICE_WEI` when the wei variable is unset. |
| `INDEX_BATCH` | Blocks pulled per explorer request. Default `24`. |
| `CANCEL_DELAY_BLOCKS` | Market rule. Blocks between a cancel and the lot returning. Default `24`. Consensus: leave it alone. |
| `MIN_LOT` | Market rule. Smallest listable amount in zins. Default `1`. Consensus: leave it alone. |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Optional. Holds the 90 s buy reservation. `KV_REST_API_URL` / `KV_REST_API_TOKEN` (Vercel's Upstash integration) also work. Without them the hold is per server instance. |

`ZERO_RPC_URL` stays on the server. Wallets add Zero through this site's `/api/rpc` proxy, which caches reads and stops calling the upstream while it is in backoff. Do not put a secret in the URL.

Copy `.env.example` to `.env.local` for `next dev`. The indexer reads the variables at request time.

## What the two pages do

**Mint.** Connect an injected EIP-1193 wallet, add or switch to chain 33002, and send `Mint 1,000 zins for 1 ZRO`. The button builds the calldata with `buildMintTransaction` in `lib/protocol.mjs`. A transfer form sends a 0-value self-transaction. Until `ZERO_RPC_URL` is set, the page shows `Mint opens when Zero's public RPC goes live` and does not submit a mint. If the endpoint is busy, rate limited, or not chain id 33002, the page shows `Zero RPC is busy / not live yet` and the button stays off.

**Explorer.** Progress against 21,000,000, holder count, mint count, a holder table, a recent inscription feed (valid and invalid), and an address lookup. Live mode walks blocks from `START_BLOCK` and applies `lib/protocol.mjs`. The first request indexes one batch and the page keeps polling until it catches the head.

Outbound `lzsend` is an EndpointV2 `send` whose message bytes are an LZ-20 inscription. The indexer debits the sender. A destination credit waits for DVN verification. This MVP does not scan other chains for inbound messages. The demo set includes one verified inbound credit.

## Deploy on Vercel

The app is a Next.js project. `vercel.json` selects the Next.js framework and tells API routes not to be cached by the CDN. Explorer, address, and `/api/rpc` routes allow up to 30 seconds.

1. In Vercel, choose **Add New… → Project** and import this Git repository (the Origin repo Vercel is connected to). Framework preset: **Next.js**. Root directory: the repo root. Install command: `npm install`. Build command: `npm run build`. Leave the output directory on the Next.js default.
2. Do not set `ZERO_RPC_URL` for the first production deploy. Treasury and mint price already default to `0x51cBfeFf1290026425d001EFB339e0aC95F949e2` and `1000000000000000000`.
3. Deploy. The live site shows the coming-soon mint and the **DEMO DATA** explorer.
4. When a Zero RPC is ready, open **Project → Settings → Environment Variables**, add `ZERO_RPC_URL` for Production (and Preview, if you want it there), then **Redeploy**. That is an environment change, not a code change. After the new deployment is up, a healthy chain id `0x80ea` enables mint. Visitors' wallets use `https://<your-domain>/api/rpc`, not the upstream URL.

Optional variables, all with defaults in the code or unused when empty:

| Variable | When to set it |
| --- | --- |
| `START_BLOCK` | First block to scan. Default `0`. Set this near the zins deploy block so the indexer does not walk empty history. |
| `EXPLORER_BASE_URL` | Makes transaction hashes link to `{EXPLORER_BASE_URL}/tx/{hash}`. |
| `TREASURY_ADDRESS` | Only to replace the default. Must be EIP-55 checksummed. |
| `MINT_PRICE_WEI` | Only to replace 1 ZRO (`1000000000000000000`). |
| `INDEX_BATCH` | Blocks per explorer request. Default `24`. |

Local production check:

```bash
npm test
npm run build
npm start
```

`npm start` listens on port 3456.

## Disclaimer

Community experiment. Not a LayerZero product. Not an on-chain OFT. DYOR.
