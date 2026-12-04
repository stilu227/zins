import { connection } from "next/server";
import { loadConfig } from "@/lib/config.mjs";
import { loadExplorer } from "@/lib/indexer.mjs";
import { readCacheHeaders } from "@/lib/read-cache.mjs";

export const maxDuration = 30;

export async function GET() {
  await connection();
  const body = await loadExplorer(loadConfig());
  return Response.json(body, { headers: readCacheHeaders() });
}
