// Soft "Pending" reservation for a listing, so two buyers on this site do not pay for the same lot.
// It is not part of the protocol: the indexer still fills only the first valid buy on chain.
// Uses Upstash Redis over REST when credentials are set, otherwise an in-memory map
// (fine for one dev server; on Vercel set UPSTASH_REDIS_REST_URL / KV_REST_API_URL).

export const RESERVATION_SECONDS = 90;

const memory = globalThis.__zinsReservations || new Map();
globalThis.__zinsReservations = memory;

function key(id) {
  return `zins:mkt:resv:${String(id).toLowerCase()}`;
}

async function redis(config, command) {
  const response = await fetch(config.redisUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${config.redisToken}`, "content-type": "application/json" },
    body: JSON.stringify(command),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`redis ${response.status}`);
  const body = await response.json();
  if (body && body.error) throw new Error(String(body.error));
  return body ? body.result : null;
}

function hasRedis(config) {
  return Boolean(config.redisUrl && config.redisToken);
}

function memoryGet(id, now) {
  const entry = memory.get(key(id));
  if (!entry) return null;
  if (entry.until <= now) {
    memory.delete(key(id));
    return null;
  }
  return entry;
}

// Returns { ok: true, until } when `buyer` holds the reservation, { ok: false, holder } otherwise.
export async function reserve(config, id, buyer, { now = Date.now() } = {}) {
  const who = String(buyer).toLowerCase();
  const until = now + RESERVATION_SECONDS * 1000;
  if (hasRedis(config)) {
    const value = `${who}|${until}`;
    const set = await redis(config, ["SET", key(id), value, "NX", "EX", String(RESERVATION_SECONDS)]);
    if (set === "OK") return { ok: true, until };
    const current = String((await redis(config, ["GET", key(id)])) || "");
    const [holder, holderUntil] = current.split("|");
    if (holder === who) return { ok: true, until: Number(holderUntil) || until };
    return { ok: false, holder: holder || "", until: Number(holderUntil) || 0 };
  }
  const entry = memoryGet(id, now);
  if (entry && entry.buyer !== who) return { ok: false, holder: entry.buyer, until: entry.until };
  if (entry) return { ok: true, until: entry.until };
  memory.set(key(id), { buyer: who, until });
  return { ok: true, until };
}

// Map of listing id -> reservation expiry (ms) for the ids that are currently reserved.
export async function reservations(config, ids, { now = Date.now() } = {}) {
  /** @type {Record<string, number>} */
  const out = {};
  if (!ids.length) return out;
  if (hasRedis(config)) {
    try {
      const values = await redis(config, ["MGET", ...ids.map(key)]);
      ids.forEach((id, i) => {
        const raw = Array.isArray(values) ? values[i] : null;
        if (!raw) return;
        const until = Number(String(raw).split("|")[1]) || 0;
        if (until > now) out[id] = until;
      });
    } catch {
      return out;
    }
    return out;
  }
  for (const id of ids) {
    const entry = memoryGet(id, now);
    if (entry) out[id] = entry.until;
  }
  return out;
}
