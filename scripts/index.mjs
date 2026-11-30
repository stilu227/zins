import { loadConfig } from "../lib/config.mjs";
import { scanToHead } from "../lib/indexer.mjs";

const config = loadConfig(process.env);

try {
  const summary = await scanToHead(config);
  console.log(JSON.stringify(summary, null, 2));
} catch (error) {
  const message = error instanceof Error ? error.message : "Zero RPC is busy / not live yet";
  console.error(message);
  if (error && typeof error === "object" && "detail" in error && error.detail) {
    console.error(String(error.detail));
  }
  process.exitCode = 1;
}
