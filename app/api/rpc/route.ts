import { connection } from "next/server";
import type { NextRequest } from "next/server";
import { loadConfig } from "@/lib/config.mjs";
import { proxyRpc } from "@/lib/rpc.mjs";

export const maxDuration = 30;

export async function POST(request: NextRequest) {
  await connection();
  const config = loadConfig();
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const result = await proxyRpc(config.rpcUrl, body);
  return Response.json(result.body, {
    status: result.status,
    headers: { "cache-control": "no-store" },
  });
}
