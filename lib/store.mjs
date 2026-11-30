import { Redis } from "@upstash/redis";

const clients = new Map();

export function indexStateKey(config) {
  const treasury = String(config.treasury || "").toLowerCase();
  return `zins:v1:${config.startBlock}:${treasury}:${config.mintPriceWei}`;
}

export function indexLockKey(config) {
  return `${indexStateKey(config)}:lock`;
}

export function redisClient(config) {
  if (config.store) return config.store;
  const url = String(config.redisUrl || "");
  const token = String(config.redisToken || "");
  if (!url || !token) return null;
  const existing = clients.get(url);
  if (existing) return existing;
  const client = new Redis({ url, token });
  clients.set(url, client);
  return client;
}

export function createMemoryStore() {
  const data = new Map();
  return {
    async get(key) {
      if (!data.has(key)) return null;
      const value = data.get(key);
      if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "__lock")) {
        if (value.__lockExp <= Date.now()) {
          data.delete(key);
          return null;
        }
        return value.__lock;
      }
      return JSON.parse(JSON.stringify(value));
    },
    async set(key, value, opts) {
      if (opts?.nx) {
        const current = data.get(key);
        if (current && current.__lockExp > Date.now()) return null;
        data.set(key, { __lock: value, __lockExp: Date.now() + (opts.ex ?? 30) * 1000 });
        return "OK";
      }
      data.set(key, JSON.parse(JSON.stringify(value)));
      return "OK";
    },
    async del(key) {
      data.delete(key);
      return 1;
    },
  };
}
