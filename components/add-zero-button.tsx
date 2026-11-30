"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { WalletPicker } from "@/components/wallet-picker";
import {
  addZeroChain,
  availableWallet,
  chooseWallet,
  discoverWallets,
  NO_WALLET,
  walletMessage,
  type AnnouncedWallet,
  type EthereumProvider,
} from "@/lib/zero-network.mjs";

export function AddZeroButton({
  className,
  variant = "outline",
}: {
  className?: string;
  variant?: "outline" | "ghost" | "default";
}) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<AnnouncedWallet[] | null>(null);

  async function add(selected?: AnnouncedWallet) {
    setNote(null);
    let current: EthereumProvider | null = null;
    if (selected) {
      setChoices(null);
      current = chooseWallet(selected);
    } else {
      const wallets = await discoverWallets();
      const chosen = availableWallet(wallets);
      if (!chosen && wallets.length > 1) {
        setChoices(wallets);
        return;
      }
      if (!chosen) {
        setChoices(null);
        setNote(NO_WALLET);
        return;
      }
      setChoices(null);
      current = chooseWallet(chosen);
    }
    if (!current) {
      setNote(NO_WALLET);
      return;
    }
    setBusy(true);
    try {
      await addZeroChain(current);
    } catch (error) {
      console.error("zins add Zero failed", error);
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className={className?.includes("w-full") ? "flex w-full flex-col" : "inline-flex flex-col"}>
      <Button type="button" variant={variant} className={className} onClick={() => void add()} disabled={busy}>
        Add Zero network
      </Button>
      {choices ? <WalletPicker wallets={choices} onChoose={(wallet) => void add(wallet)} /> : null}
      {note ? <span className="mt-2 text-sm text-white/70">{note}</span> : null}
    </span>
  );
}
