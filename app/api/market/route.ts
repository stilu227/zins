import { connection } from "next/server";
import type { NextRequest } from "next/server";
import { loadConfig } from "@/lib/config.mjs";
import { loadMarket } from "@/lib/indexer.mjs";
import { normalizeAddress } from "@/lib/protocol.mjs";
import { reservations } from "@/lib/reserve.mjs";
import type { MarketPayload } from "@/lib/types";

export const maxDuration = 30;

export async function GET(request: NextRequest) {
  await connection();
  const config = loadConfig();
  const account = normalizeAddress(request.nextUrl.searchParams.get("account") || "") || "";
  const body = (await loadMarket(config, account)) as MarketPayload;
  if (body.market.open && body.market.listings.length) {
    const pending = await reservations(
      config,
      body.market.listings.map((listing) => listing.id),
    );
    for (const listing of body.market.listings) {
      listing.pending = pending[listing.id] != null;
    }
  }
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}
