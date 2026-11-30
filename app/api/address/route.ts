import { connection } from "next/server";
import type { NextRequest } from "next/server";
import { loadConfig } from "@/lib/config.mjs";
import { loadAddress } from "@/lib/indexer.mjs";

export const maxDuration = 30;

export async function GET(request: NextRequest) {
  await connection();
  const address = request.nextUrl.searchParams.get("address") || "";
  const body = await loadAddress(loadConfig(), address);
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}
