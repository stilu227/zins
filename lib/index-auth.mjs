// /api/index is the scan keepalive. Explorer and address reads do not use this.
// Vercel sends Authorization: Bearer CRON_SECRET. An external pinger can send
// INDEX_CRON_SECRET as ?key= or the x-index-key header. With neither secret set,
// the keepalive stays open for local runs.

export function indexKeepaliveAuthorized({ authorization = "", key = "" } = {}, env = process.env) {
  const cronSecret = String(env.CRON_SECRET || "").trim();
  const indexSecret = String(env.INDEX_CRON_SECRET || "").trim();
  if (!cronSecret && !indexSecret) return true;
  if (cronSecret && authorization === `Bearer ${cronSecret}`) return true;
  const provided = String(key || "").trim();
  if (indexSecret && provided === indexSecret) return true;
  return false;
}
