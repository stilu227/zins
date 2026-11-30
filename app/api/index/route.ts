import { connection } from "next/server";
import type { NextRequest } from "next/server";
import { loadConfig } from "@/lib/config.mjs";
import { indexKeepaliveAuthorized } from "@/lib/index-auth.mjs";
import { scanToHead } from "@/lib/indexer.mjs";

export const maxDuration = 30;

function authorized(request: NextRequest) {
  return indexKeepaliveAuthorized({
    authorization: request.headers.get("authorization") || "",
    key: request.nextUrl.searchParams.get("key") || request.headers.get("x-index-key") || "",
  });
}

async function run(request: NextRequest) {
  await connection();
  if (!authorized(request)) {
    return Response.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "cache-control": "no-store, max-age=0", "cdn-cache-control": "no-store" } },
    );
  }
  try {
    const summary = await scanToHead(loadConfig(), { maxBlocks: 500, budgetMs: 20000 });
    return Response.json(
      { ok: true, ...summary },
      { headers: { "cache-control": "no-store, max-age=0", "cdn-cache-control": "no-store" } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Zero RPC is busy / not live yet";
    const detail = error && typeof error === "object" && "detail" in error ? String(error.detail || "") : "";
    return Response.json(
      { ok: false, error: message, detail },
      { status: 503, headers: { "cache-control": "no-store, max-age=0", "cdn-cache-control": "no-store" } },
    );
  }
}

export function GET(request: NextRequest) {
  return run(request);
}

export function POST(request: NextRequest) {
  return run(request);
}
