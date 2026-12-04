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

function blankCommands() {
  return { get: 0, set: 0, del: 0, eval: 0, nx: 0, total: 0 };
}

// One Redis command per method call. `nx` counts SET NX attempts and is included in `set` and `total`.
export function createMemoryStore() {
  const data = new Map();
  const commands = blankCommands();
  const bump = (op) => {
    commands[op] += 1;
    commands.total += 1;
  };
  const heldLock = (record) => {
    if (!record || typeof record !== "object" || !Object.prototype.hasOwnProperty.call(record, "__lock")) return null;
    if (record.__lockExp <= Date.now()) return null;
    return record.__lock;
  };
  return {
    commands,
    resetCommands() {
      const next = blankCommands();
      for (const key of Object.keys(commands)) commands[key] = next[key];
    },
    async get(key) {
      bump("get");
      if (!data.has(key)) return null;
      const value = data.get(key);
      const token = heldLock(value);
      if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "__lock")) {
        if (!token) {
          data.delete(key);
          return null;
        }
        return token;
      }
      return JSON.parse(JSON.stringify(value));
    },
    async set(key, value, opts) {
      bump("set");
      if (opts?.nx) {
        commands.nx += 1;
        const token = heldLock(data.get(key));
        if (token) return null;
        data.set(key, { __lock: value, __lockExp: Date.now() + (opts.ex ?? 30) * 1000 });
        return "OK";
      }
      data.set(key, JSON.parse(JSON.stringify(value)));
      return "OK";
    },
    async del(key) {
      bump("del");
      data.delete(key);
      return 1;
    },
    // Mirrors Upstash EVAL: one command. Used to write the snapshot and drop the lock together.
    async eval(script, keys, args) {
      bump("eval");
      const src = String(script);
      const lockKey = keys[0];
      const token = args?.[0];
      if (heldLock(data.get(lockKey)) !== token) return 0;
      if (src.includes("-- zins-save")) {
        const raw = args[1];
        const value = typeof raw === "string" ? JSON.parse(raw) : JSON.parse(JSON.stringify(raw));
        data.set(keys[1], value);
      } else if (!src.includes("-- zins-unlock")) {
        throw new Error("unsupported eval");
      }
      data.delete(lockKey);
      return 1;
    },
  };
}
