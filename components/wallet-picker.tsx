"use client";

import { useState } from "react";
import type { AnnouncedWallet } from "@/lib/zero-network.mjs";

function iconSrc(icon: string) {
  if (icon.startsWith("data:image/")) return icon;
  if (/^https?:\/\//i.test(icon)) return icon;
  return "";
}

function WalletIcon({ icon }: { icon: string }) {
  const [failed, setFailed] = useState(false);
  const src = iconSrc(icon);
  if (!src || failed) {
    return <span className="h-5 w-5 shrink-0 border border-white/20" aria-hidden="true" />;
  }
  return (
    // Wallet icons are data URIs or extension URLs, which next/image cannot optimize.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={20}
      height={20}
      className="h-5 w-5 shrink-0 object-contain"
      onError={() => setFailed(true)}
    />
  );
}

export function WalletPicker({
  wallets,
  onChoose,
}: {
  wallets: AnnouncedWallet[];
  onChoose: (wallet: AnnouncedWallet) => void;
}) {
  return (
    <div className="mt-3 w-full max-w-xs border border-white/15 bg-background">
      <p className="border-b border-white/10 px-3 py-2 text-[11px] uppercase tracking-[0.16em] text-white/40">
        Choose a wallet
      </p>
      <ul className="max-h-64 overflow-auto">
        {wallets.map((wallet, index) => (
          <li key={`${wallet.rdns}:${index}`} className="border-b border-white/10 last:border-b-0">
            <button
              type="button"
              className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm text-white/80 hover:bg-white/5 hover:text-white focus-visible:bg-white/5 focus-visible:outline-none"
              onClick={() => onChoose(wallet)}
            >
              <WalletIcon icon={wallet.icon} />
              <span className="truncate">{wallet.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
