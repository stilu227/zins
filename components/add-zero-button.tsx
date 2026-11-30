"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { addZeroChain, discoverEthereum, walletMessage } from "@/lib/zero-network.mjs";

export function AddZeroButton({
  className,
  variant = "outline",
}: {
  className?: string;
  variant?: "outline" | "ghost" | "default";
}) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function add() {
    setNote(null);
    const provider = await discoverEthereum();
    if (!provider) {
      setNote("No wallet installed. Install MetaMask, then try again.");
      return;
    }
    setBusy(true);
    try {
      await addZeroChain(provider);
    } catch (error) {
      console.error("zins add Zero failed", error);
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className={className?.includes("w-full") ? "flex w-full flex-col" : "inline-flex flex-col"}>
      <Button type="button" variant={variant} className={className} onClick={add} disabled={busy}>
        Add Zero network
      </Button>
      {note ? <span className="mt-2 text-sm text-white/70">{note}</span> : null}
    </span>
  );
}
