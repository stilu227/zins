import { connection } from "next/server";
import type { NextRequest } from "next/server";
import { loadConfig } from "@/lib/config.mjs";
import { ingestTransactionHash } from "@/lib/indexer.mjs";

export const maxDuration = 30;

export async function POST(request: NextRequest) {
  await connection();
  let hash = "";
  try {
    const body = (await request.json()) as { hash?: unknown };
    hash = typeof body?.hash === "string" ? body.hash : "";
  } catch {
    hash = "";
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    return Response.json({ ok: false, error: "bad hash" }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  try {
    const result = await ingestTransactionHash(loadConfig(), hash);
    const status = result.ok ? 200 : result.error === "busy" ? 503 : 422;
    return Response.json(result, { status, headers: { "cache-control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Zero RPC is busy / not live yet";
    return Response.json({ ok: false, error: message }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
