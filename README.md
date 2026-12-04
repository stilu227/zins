# zins

Mint and explore **zins**, the first ticker of LZ-20. LZ-20 is a BRC-20-style inscription protocol on Zero (EVM chain id 33002, LayerZero endpoint id 33002). Gas is ZRO. zins has a max of 21,000,000, a limit of 1,000 per mint, and 18 decimals.

Balances come from the indexer in this repo. zins is not an on-chain token and not an OFT.

The rules live in [PROTOCOL.md](PROTOCOL.md) and `lib/protocol.mjs`. The site imports that module for the mint and transfer calldata, and the tests check the bytes against it.

## v0.2 — paid mint

A mint is a transaction that pays exactly `MINT_PRICE_WEI` (default 1 ZRO, `1000000000000000000` wei) **to `TREASURY_ADDRESS`**, with the mint inscription in calldata.

Deploy and transfer stay 0-value transactions to the sender. v0.1 free self-mints are no longer valid.

The default treasury is `0x51cBfeFf1290026425d001EFB339e0aC95F949e2`. It has to be an EIP-55 checksummed address. The site does not display that address or the price. This site never asks for a private key. The wallet signs.

## Run locally

```bash
npm install
npm test
npm run dev
```

The dev server listens on [http://127.0.0.1:3456](http://127.0.0.1:3456). Mint is `/`. The explorer is `/explorer`.

With `ZERO_RPC_URL` unset, the mint page says **Mint opens when Zero's public RPC goes live** and the button stays off. The explorer says **Syncing** and does not invent balances. Set `ZINS_DEMO=1` only on a local machine when you want the old simulated history, labeled **DEMO DATA**. That flag is off by default and must stay off in production.

The mint turns on only after `eth_chainId` is `0x80ea` and a block read succeeds. A 429 or a dead endpoint shows **Zero RPC is busy / not live yet** and pauses further reads for about a minute. If the checkpoint or a saved cursor already has inscriptions, those real rows stay on screen. Otherwise the explorer stays on **Syncing**.

To index a live or local chain:

```bash
export ZERO_RPC_URL=http://127.0.0.1:8545
export START_BLOCK=0
export TREASURY_ADDRESS=0x51cBfeFf1290026425d001EFB339e0aC95F949e2
export MINT_PRICE_WEI=1000000000000000000
export EXPLORER_BASE_URL=https://your-explorer.example
npm run dev
```

`npm run index` prints a JSON summary. With `ZERO_RPC_URL` empty it reports syncing, unless `ZINS_DEMO=1`. Otherwise it scans from the checkpoint or `START_BLOCK`.

`npm test` checks the reference calldata, the paid-mint rules, the demo balances, and a scan against a mock JSON-RPC.

## Environment

| Variable | Role |
| --- | --- |
| `ZERO_RPC_URL` | Optional. Leave empty and the mint stays closed. The explorer says Syncing. Set a Zero JSON-RPC to turn mint and live indexing on. Server-only. |
| `START_BLOCK` | First block to scan. Use `31402`, the zins deploy block. The committed checkpoint covers that block through the verified mint at `31686`, plus later mints verified individually. Scanning resumes at `31687`. |
| `ZINS_DEMO` | Dev only. Off by default. Set to `1` to serve simulated explorer history. Production must leave this unset. |
| `EXPLORER_BASE_URL` | Optional. Transaction links are `{EXPLORER_BASE_URL}/tx/{hash}`. |
| `TREASURY_ADDRESS` | Account that must receive a valid mint. Default `0x51cBfeFf1290026425d001EFB339e0aC95F949e2`. Must be EIP-55 checksummed. The zero address is rejected. |
| `MINT_PRICE_WEI` | Exact wei of a valid mint. Default `1000000000000000000` (1 ZRO). |
| `MINT_PRICE` | Alias of `MINT_PRICE_WEI` when the wei variable is unset. |
| `INDEX_BATCH` | Blocks pulled per scan. Default `24`. |
| `KV_REST_API_URL` | Upstash Redis REST URL from the Vercel “Upstash for Redis” integration. `UPSTASH_REDIS_REST_URL` is accepted when the KV name is unset. |
| `KV_REST_API_TOKEN` | Token for that database. `UPSTASH_REDIS_REST_TOKEN` is the alternate name. |
| `CRON_SECRET` | If set, Vercel’s schedule must send `Authorization: Bearer <CRON_SECRET>` to `GET` or `POST /api/index`. Explorer and address reads never require it. |
| `INDEX_CRON_SECRET` | Optional. An external pinger may call `/api/index?key=<INDEX_CRON_SECRET>` or send header `x-index-key`. That is the keepalive when the site is idle. It does not apply to `/api/explorer` or `/api/address`. |

`ZERO_RPC_URL` stays on the server. Wallets add Zero through this site's `/api/rpc` proxy, which caches reads and stops calling the upstream while it is in backoff. Do not put a secret in the URL.

Copy `.env.example` to `.env.local` for `next dev`. The indexer reads the variables at request time.

## What the two pages do

**Mint.** The home page is the mint. Connect an injected EIP-1193 wallet, add or switch to chain 33002, and send `Mint 1,000 zins`. The button builds the calldata with `buildMintTransaction` in `lib/protocol.mjs`. Until `ZERO_RPC_URL` is set, the page shows `Mint opens when Zero's public RPC goes live` and does not submit a mint. If the endpoint is busy, rate limited, or not chain id 33002, the page shows `Zero RPC is busy / not live yet` and the button stays off. Minted, holders, mints remaining, and the live mint list come from the indexer. They say **Syncing** until real rows exist. Sample balances are never shown.

**Explorer.** Progress against 21,000,000, holder count, mint count, a holder table, a recent inscription feed (valid and invalid), and an address lookup. Live mode resumes from the saved snapshot, or from the checkpoint at block 31686 when Redis is empty, and applies `lib/protocol.mjs`. The snapshot is one Redis value. A caught-up snapshot younger than two minutes is served as-is: those reads do not take the lock or scan. When it is older than that, or the cursor is still behind the head, one read scans under the lock and writes the snapshot back. A pruned or “historical routing busy” response skips ahead to the first retained block and records a gap. A busy `-32603` is retried and does not skip a block. While the cursor is behind the head, the page says **Catching up** and treats the counts as partial. `/api/index` advances the same cursor on a schedule. If Redis errors or is over its plan limit, the process keeps serving the last snapshot it saved, or the checkpoint when it has never read one.

A mint sent from this site posts its transaction hash to `/api/tx` after the wallet returns a receipt. The server reads that hash with `eth_getTransactionByHash` and `eth_getTransactionReceipt` and keeps the mint when the rules pass. That still has to happen while the public RPC remembers the transaction: once a block is pruned, both calls return null. The send itself is not repeated after a hash comes back.

Outbound `lzsend` is an EndpointV2 `send` whose message bytes are an LZ-20 inscription. The indexer debits the sender. A destination credit waits for DVN verification. This MVP does not scan other chains for inbound messages. The demo set includes one verified inbound credit.

## Deploy on Vercel

The app is a Next.js project. `vercel.json` selects the Next.js framework. `/api/explorer` and `/api/address` are cached at the CDN for 60 seconds (`stale-while-revalidate` 180). `/api/index`, `/api/tx`, `/api/rpc`, and `/api/status` stay `no-store`. Explorer, address, and `/api/rpc` routes allow up to 30 seconds.

1. In Vercel, choose **Add New… → Project** and import this Git repository (the Origin repo Vercel is connected to). Framework preset: **Next.js**. Root directory: the repo root. Install command: `npm install`. Build command: `npm run build`. Leave the output directory on the Next.js default.
2. Set `ZERO_RPC_URL` to the Zero JSON-RPC and `START_BLOCK` to `31402`. Do not set `ZINS_DEMO`. Treasury and mint price already default to `0x51cBfeFf1290026425d001EFB339e0aC95F949e2` and `1000000000000000000`.
3. In the Vercel project, open **Storage → Create → Upstash for Redis** (Marketplace). Connect the database to this project so Production receives `KV_REST_API_URL` and `KV_REST_API_TOKEN`. Optionally set `CRON_SECRET` to a long random string; scheduled calls to `/api/index` then must send `Authorization: Bearer <CRON_SECRET>`.
4. Deploy, then redeploy once after the Redis variables exist so the new deployment can read them. A healthy chain id `0x80ea` enables mint. The explorer starts from `lib/checkpoint.json` (deploy `0xf711d638…` at block 31402 and mint `0x2eb5dc17…` at block 31686) and continues from the first block the RPC still has. Visitors' wallets use `https://<your-domain>/api/rpc`, not the upstream URL.

The public Zero RPC only keeps about the last 256 blocks, roughly 10 minutes. `vercel.json` registers a Vercel Schedule that `GET`s `/api/index` every 15 minutes. That is the shortest interval Hobby allows. On Pro the same entry can be `* * * * *`. The committed schedule stays at every 15 minutes so a Hobby deploy keeps the job. A 15 minute cron is longer than the prune window. An open page advances a stale snapshot, at most about once every two minutes per server instance. To cover an idle site, set `INDEX_CRON_SECRET` and point a free pinger such as [cron-job.org](https://cron-job.org) at `https://<your-domain>/api/index?key=<INDEX_CRON_SECRET>` every two minutes (or send that secret in the `x-index-key` header). Do not link that URL from the site, and do not point the pinger at `/api/explorer`. `/api/explorer` and `/api/address` stay open. Each `/api/index` call scans until the head or its time budget, whichever comes first.

Optional variables, all with defaults in the code or unused when empty:

| Variable | When to set it |
| --- | --- |
| `START_BLOCK` | Set to `31402` in production so the checkpoint applies. |
| `EXPLORER_BASE_URL` | Makes transaction hashes link to `{EXPLORER_BASE_URL}/tx/{hash}`. |
| `TREASURY_ADDRESS` | Only to replace the default. Must be EIP-55 checksummed. |
| `MINT_PRICE_WEI` | Only to replace 1 ZRO (`1000000000000000000`). |
| `INDEX_BATCH` | Blocks per scan. Default `24`. |

Local production check:

```bash
npm test
npm run build
npm start
```

`npm start` listens on port 3456.

## Disclaimer

Community experiment. Not a LayerZero product. Not an on-chain OFT. DYOR.
