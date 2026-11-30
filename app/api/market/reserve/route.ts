import { connection } from "next/server";
import type { NextRequest } from "next/server";
import { loadConfig } from "@/lib/config.mjs";
import { readListing } from "@/lib/indexer.mjs";
import { buildBuyTransaction, normalizeAddress, ZINS } from "@/lib/protocol.mjs";
import { reserve, RESERVATION_SECONDS } from "@/lib/reserve.mjs";

export const maxDuration = 30;

// A cancelling listing still fills before cancelAt, but a buy needs a few blocks to land.
const MIN_BLOCKS_LEFT = 4;

function refuse(status: number, error: string) {
  return Response.json({ ok: false, error }, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(request: NextRequest) {
  await connection();
  let input: { id?: unknown; buyer?: unknown } = {};
  try {
    input = await request.json();
  } catch {
    return refuse(400, "Bad request.");
  }
  const id = typeof input.id === "string" ? input.id.trim().toLowerCase() : "";
  const buyer = normalizeAddress(typeof input.buyer === "string" ? input.buyer : "");
  if (!/^0x[0-9a-f]{64}$/.test(id) || !buyer) return refuse(400, "Bad listing or address.");

  const config = loadConfig();
  const { payload, listing } = await readListing(config, id);
  if (payload.mode !== "live") return refuse(409, "The market is not live.");
  if (!payload.market.open) return refuse(409, "Trading opens after mint-out.");
  if (!payload.synced) return refuse(409, "The indexer is catching up. Try again in a moment.");
  if (!listing) return refuse(404, "Listing not found.");
  if (listing.status === "sold") return refuse(409, "This listing is already sold.");
  if (listing.status !== "active" && listing.status !== "cancelling") return refuse(409, "This listing was cancelled.");
  const head = payload.market.head;
  if (listing.status === "cancelling" && (head == null || listing.cancelAt - head < MIN_BLOCKS_LEFT)) {
    return refuse(409, "The seller is cancelling this listing.");
  }
  if (listing.seller === buyer) return refuse(400, "You cannot buy your own listing.");

  const held = await reserve(config, id, buyer).catch(() => null);
  if (!held) return refuse(503, "Could not reserve the listing. Try again.");
  if (!held.ok) return refuse(409, "Another buyer is paying for this listing. Try again in a minute.");

  const tx = buildBuyTransaction({ tick: ZINS.tick, id, seller: listing.seller, priceWei: listing.priceWei });
  return Response.json(
    {
      ok: true,
      until: held.until,
      seconds: RESERVATION_SECONDS,
      tx: { to: tx.to, value: tx.value, data: tx.data, text: tx.text },
      listing: { id, seller: listing.seller, amount: listing.amt, price: listing.price, priceWei: listing.priceWei },
    },
    { headers: { "cache-control": "no-store" } },
  );
}
