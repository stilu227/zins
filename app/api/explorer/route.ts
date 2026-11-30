import { connection } from "next/server";
import { loadConfig } from "@/lib/config.mjs";
import { loadExplorer } from "@/lib/indexer.mjs";

export const maxDuration = 30;

export async function GET() {
  await connection();
  const body = await loadExplorer(loadConfig());
  return Response.json(body, {
    headers: { "cache-control": "no-store, max-age=0", "cdn-cache-control": "no-store" },
  });
}
