import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function shortAddr(value: string) {
  if (!value || value.length < 12) return value || "—";
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

export function txUrl(base: string, hash: string) {
  if (!base || !hash) return "";
  return `${base.replace(/\/$/, "")}/tx/${hash}`;
}
