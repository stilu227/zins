import type { ZinsConfig } from "./config.mjs";

export const RESERVATION_SECONDS: number;
export function reserve(
  config: ZinsConfig,
  id: string,
  buyer: string,
  options?: { now?: number },
): Promise<{ ok: boolean; until: number; holder?: string }>;
export function reservations(config: ZinsConfig, ids: string[], options?: { now?: number }): Promise<Record<string, number>>;
