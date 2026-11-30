import { connection } from "next/server";
import { loadConfig } from "@/lib/config.mjs";
import { loadStatus } from "@/lib/indexer.mjs";

export async function GET() {
  await connection();
  const body = await loadStatus(loadConfig());
  return Response.json(body, {
    headers: { "cache-control": "no-store, max-age=0", "cdn-cache-control": "no-store" },
  });
}
