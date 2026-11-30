"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  buildCancelTransaction,
  buildListTransaction,
  CHAIN_ID_HEX,
  formatAmount,
  parseAmount,
  toHexQuantity,
  ZINS,
} from "@/lib/protocol.mjs";
import type { MarketListing, MarketPayload } from "@/lib/types";
import { shortAddr, txUrl } from "@/lib/utils";
import { ethereum, switchToZero, waitForReceipt, walletMessage } from "@/lib/wallet";

const AMOUNT_RE = /^(0|[1-9]\d*)(\.\d+)?$/;

interface TxState {
  kind: "list" | "buy" | "cancel";
  hash: string;
  state: "submitted" | "confirmed" | "reverted" | "pending";
}

function Label({ children }: { children: React.ReactNode }) {
  return <p className="text-[11px] uppercase tracking-[0.18em] text-white/40">{children}</p>;
}

function Title() {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-[0.2em] text-white/45">LZ-20 on Zero</p>
      <h1 className="mt-4 text-5xl font-medium tracking-[-0.045em] md:text-6xl">Market</h1>
    </div>
  );
}

function unitPreview(amount: string, price: string) {
  if (!AMOUNT_RE.test(amount) || !AMOUNT_RE.test(price)) return null;
  const amt = parseAmount(amount, 18);
  const wei = parseAmount(price, 18);
  if (amt == null || wei == null || amt === BigInt(0) || wei === BigInt(0)) return null;
  const unit = (wei * BigInt(1000) * BigInt(10) ** BigInt(18)) / amt;
  return formatAmount(unit, 18);
}

export function MarketPanel() {
  const [payload, setPayload] = useState<MarketPayload | null>(null);
  const [failed, setFailed] = useState(false);
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [tx, setTx] = useState<TxState | null>(null);
  const [selected, setSelected] = useState<MarketListing | null>(null);
  const [amount, setAmount] = useState("");
  const [price, setPrice] = useState("");

  const refresh = useCallback(async () => {
    try {
      const query = account ? `?account=${account}` : "";
      const response = await fetch(`/api/market${query}`, { cache: "no-store" });
      setPayload((await response.json()) as MarketPayload);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [account]);

  useEffect(() => {
    // Initial load and a light poll so the order book follows the chain.
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, 15000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    const provider = ethereum();
    if (!provider?.on) return;
    const onAccounts = (accounts: unknown) => {
      const next = Array.isArray(accounts) ? String(accounts[0] || "") : "";
      setAccount(next ? next.toLowerCase() : null);
    };
    const onChain = (next: unknown) => setChainId(String(next).toLowerCase());
    provider.on("accountsChanged", onAccounts);
    provider.on("chainChanged", onChain);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts);
      provider.removeListener?.("chainChanged", onChain);
    };
  }, []);

  if (!payload) {
    return (
      <div>
        <Title />
        <p className="mt-8 text-sm text-white/50">{failed ? "The market could not be read. Refresh to try again." : "Checking Zero…"}</p>
      </div>
    );
  }

  const market = payload.market;

  if (!market.open) {
    const width = Math.max(0, Math.min(100, market.progress));
    return (
      <div>
        <Title />
        <div className="mt-12 max-w-xl border border-white/20 px-5 py-4">
          <p className="text-[11px] uppercase tracking-[0.18em] text-white/45">Not open yet</p>
          <p className="mt-2 text-base text-white">Trading opens after mint-out.</p>
          <p className="mt-2 text-sm leading-6 text-white/50">
            The market switches on by itself once all {market.max} zins are minted.
          </p>
        </div>
        <div className="mt-12 max-w-xl">
          <Label>Minted</Label>
          <p className="mt-2 text-4xl font-medium tracking-[-0.045em] tabular-nums">{market.minted}</p>
          <p className="mt-3 text-sm text-white/50">
            of {market.max} zins · {market.progress.toFixed(2)}%
          </p>
          <div className="mt-5 h-[2px] w-full bg-white/15" role="progressbar" aria-label="Minted zins" aria-valuenow={market.progress}>
            <div className="h-[2px] bg-white" style={{ width: `${width}%` }} />
          </div>
        </div>
      </div>
    );
  }

  const onZero = chainId === CHAIN_ID_HEX;
  const walletRpc = payload.walletRpcPath && typeof window !== "undefined" ? `${window.location.origin}${payload.walletRpcPath}` : "";
  const ready = Boolean(account && onZero && !busy && payload.mode === "live");
  const preview = unitPreview(amount, price);
  const link = tx ? txUrl(payload.explorerBaseUrl, tx.hash) : "";

  async function connect() {
    const provider = ethereum();
    if (!provider) {
      setNote("No injected wallet was found. Install MetaMask, or another EIP-1193 wallet, then refresh.");
      return;
    }
    setNote(null);
    try {
      const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
      setAccount(accounts[0] ? accounts[0].toLowerCase() : null);
      setChainId(String(await provider.request({ method: "eth_chainId" })).toLowerCase());
    } catch (error) {
      setNote(walletMessage(error));
    }
  }

  async function addZero() {
    const provider = ethereum();
    if (!provider || !payload) return;
    setBusy(true);
    setNote(null);
    try {
      setChainId(await switchToZero(provider, walletRpc, payload.explorerBaseUrl));
    } catch (error) {
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function send(kind: TxState["kind"], params: { to: string; value: string; data: string }) {
    const provider = ethereum();
    if (!provider || !account) return;
    const hash = (await provider.request({
      method: "eth_sendTransaction",
      params: [{ from: account, to: params.to, value: toHexQuantity(params.value), data: params.data }],
    })) as string;
    setTx({ kind, hash, state: "submitted" });
    const state = await waitForReceipt(provider, hash);
    setTx({ kind, hash, state });
    await refresh();
  }

  async function list(event: FormEvent) {
    event.preventDefault();
    if (!account) return;
    if (!AMOUNT_RE.test(amount) || !AMOUNT_RE.test(price) || !preview) {
      setNote("Enter an amount and a total price greater than zero.");
      return;
    }
    const available = payload?.account?.availableRaw;
    const amt = parseAmount(amount, 18);
    const have = available ? parseAmount(available, 18) : null;
    if (amt != null && have != null && amt > have) {
      setNote("That is more than your available balance.");
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      await send("list", buildListTransaction({ tick: ZINS.tick, amt: amount, price, from: account }));
      setAmount("");
      setPrice("");
    } catch (error) {
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function buy(listing: MarketListing) {
    if (!account) return;
    setBusy(true);
    setNote(null);
    try {
      const response = await fetch("/api/market/reserve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: listing.id, buyer: account }),
      });
      const body = await response.json();
      if (!body.ok) {
        setNote(body.error || "This listing cannot be bought right now.");
        await refresh();
        return;
      }
      // The server re-checked the listing and holds it for this wallet; the tx pays the seller directly.
      if (body.tx.to !== listing.seller || body.tx.value !== listing.priceWei) {
        setNote("The listing changed. Refresh and check it again.");
        return;
      }
      await send("buy", body.tx);
      setSelected(null);
    } catch (error) {
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function cancel(listing: MarketListing) {
    if (!account) return;
    setBusy(true);
    setNote(null);
    try {
      await send("cancel", buildCancelTransaction({ tick: ZINS.tick, id: listing.id, from: account }));
    } catch (error) {
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
        <Title />
        {payload.demo ? (
          <p className="border border-white px-3 py-1 text-[11px] uppercase tracking-[0.18em]">DEMO DATA</p>
        ) : null}
      </div>
      {payload.indexing && !payload.indexing.done ? (
        <p className="mt-4 text-sm text-white/50">
          Indexed through block {payload.indexing.scannedThrough ?? payload.indexing.startBlock} of {payload.indexing.head}. Buying
          waits until the indexer catches up.
        </p>
      ) : null}

      <dl className="mt-12 grid grid-cols-2 gap-6 border-t border-white/15 pt-8 md:grid-cols-4">
        <div>
          <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Floor · 1,000 zins</dt>
          <dd className="mt-2 text-2xl tabular-nums">{market.floor ? `${market.floor} ZRO` : "—"}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Listed</dt>
          <dd className="mt-2 text-2xl tabular-nums">{market.listedAmount}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Sales</dt>
          <dd className="mt-2 text-2xl tabular-nums">{market.saleCount.toLocaleString("en-US")}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Volume</dt>
          <dd className="mt-2 text-2xl tabular-nums">{market.volume} ZRO</dd>
        </div>
      </dl>

      <div className="mt-10 flex max-w-xl flex-col gap-3">
        {account ? (
          <p className="font-mono text-sm text-white/70">
            {account}
            {payload.account ? (
              <span className="ml-3 font-sans text-white/45">
                {payload.account.available} available · {payload.account.locked} listed
              </span>
            ) : null}
          </p>
        ) : (
          <Button type="button" size="lg" onClick={connect} disabled={busy}>
            Connect wallet
          </Button>
        )}
        {account && !onZero ? (
          <Button type="button" size="lg" variant="outline" onClick={addZero} disabled={busy || !walletRpc}>
            Add Zero
          </Button>
        ) : null}
      </div>

      {note ? <p className="mt-4 max-w-xl text-sm text-white/70">{note}</p> : null}
      {tx ? (
        <div className="mt-6 max-w-xl border border-white/15 p-4">
          <p className="text-[11px] uppercase tracking-[0.18em] text-white/45">
            {tx.kind} · {tx.state}
          </p>
          {link ? (
            <a href={link} className="mt-2 block break-all font-mono text-sm text-white hover:underline" target="_blank" rel="noreferrer">
              {tx.hash}
            </a>
          ) : (
            <p className="mt-2 break-all font-mono text-sm">{tx.hash}</p>
          )}
        </div>
      ) : null}

      <div className="mt-16 grid items-start gap-16 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section>
          <h2 className="text-[11px] uppercase tracking-[0.18em] text-white/40">Listings</h2>
          {market.listings.length === 0 ? (
            <p className="mt-4 text-sm text-white/50">No open listings.</p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-[11px] uppercase tracking-[0.16em] text-white/40">
                  <tr>
                    <th className="pb-3 pr-4 font-normal">Amount</th>
                    <th className="pb-3 pr-4 text-right font-normal">Price</th>
                    <th className="pb-3 pr-4 text-right font-normal">Per 1,000</th>
                    <th className="pb-3 pr-4 font-normal">Seller</th>
                    <th className="pb-3 font-normal" />
                  </tr>
                </thead>
                <tbody>
                  {market.listings.map((listing) => {
                    const pending = Boolean(listing.pending);
                    const own = account === listing.seller;
                    return (
                      <tr key={listing.id} className="border-t border-white/10">
                        <td className="py-3 pr-4 tabular-nums">{listing.amount}</td>
                        <td className="py-3 pr-4 text-right tabular-nums">{listing.price} ZRO</td>
                        <td className="py-3 pr-4 text-right tabular-nums text-white/70">{listing.unitPrice}</td>
                        <td className="py-3 pr-4 font-mono text-xs text-white/70" title={listing.seller}>
                          {shortAddr(listing.seller)}
                        </td>
                        <td className="py-3 text-right">
                          {listing.status === "cancelling" ? (
                            <span className="text-[11px] uppercase tracking-[0.16em] text-white/40">Cancelling</span>
                          ) : own ? (
                            <span className="text-[11px] uppercase tracking-[0.16em] text-white/40">Yours</span>
                          ) : pending ? (
                            <span className="text-[11px] uppercase tracking-[0.16em] text-white/40">Pending</span>
                          ) : (
                            <Button type="button" size="sm" variant="outline" disabled={!ready} onClick={() => setSelected(listing)}>
                              Buy
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {selected ? (
            <div className="mt-6 max-w-xl border border-white/20 p-5">
              <Label>Confirm</Label>
              <p className="mt-3 text-base">
                You pay {selected.price} ZRO to the seller and receive {selected.amount} zins.
              </p>
              <p className="mt-2 break-all font-mono text-xs text-white/50">Seller {selected.seller}</p>
              <p className="mt-3 text-sm leading-6 text-white/50">
                The payment goes straight to the seller. If someone else&apos;s buy lands first, the ZRO is not returned, so the
                listing is held for you for 90 seconds while you sign.
              </p>
              <div className="mt-5 flex gap-3">
                <Button type="button" onClick={() => buy(selected)} disabled={!ready}>
                  Pay {selected.price} ZRO
                </Button>
                <Button type="button" variant="ghost" onClick={() => setSelected(null)} disabled={busy}>
                  Back
                </Button>
              </div>
            </div>
          ) : null}

          {market.sales.length ? (
            <div className="mt-16">
              <h2 className="text-[11px] uppercase tracking-[0.18em] text-white/40">Recent sales</h2>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <tbody>
                    {market.sales.slice(0, 15).map((sale) => {
                      const href = txUrl(payload.explorerBaseUrl, sale.saleTx);
                      return (
                        <tr key={sale.id} className="border-t border-white/10">
                          <td className="py-3 pr-4 tabular-nums">{sale.amount}</td>
                          <td className="py-3 pr-4 text-right tabular-nums">{sale.price} ZRO</td>
                          <td className="py-3 pr-4 font-mono text-xs text-white/60">
                            {shortAddr(sale.seller)} → {shortAddr(sale.buyer)}
                          </td>
                          <td className="py-3 text-right font-mono text-xs text-white/45">
                            {href ? (
                              <a href={href} target="_blank" rel="noreferrer" className="hover:text-white">
                                #{sale.closedBlock}
                              </a>
                            ) : (
                              `#${sale.closedBlock}`
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </section>

        <aside className="border border-white/15 p-6 md:p-7">
          <h2 className="text-[11px] uppercase tracking-[0.18em] text-white/45">Sell</h2>
          <p className="mt-4 text-sm leading-6 text-white/70">
            Listing locks the zins until they sell or you cancel. It is a 0 ZRO transaction to your own address.
          </p>
          <form onSubmit={list} className="mt-6 space-y-4">
            <label className="block text-sm">
              <span className="mb-2 block text-[11px] uppercase tracking-[0.16em] text-white/45">Amount (zins)</span>
              <Input value={amount} onChange={(event) => setAmount(event.target.value.trim())} placeholder="1000" inputMode="decimal" />
            </label>
            <label className="block text-sm">
              <span className="mb-2 block text-[11px] uppercase tracking-[0.16em] text-white/45">Total price (ZRO)</span>
              <Input value={price} onChange={(event) => setPrice(event.target.value.trim())} placeholder="1.5" inputMode="decimal" />
            </label>
            <p className="text-xs text-white/45">{preview ? `${preview} ZRO per 1,000 zins` : "\u00a0"}</p>
            <Button type="submit" variant="outline" disabled={!ready} className="w-full">
              List
            </Button>
          </form>

          {market.mine && market.mine.some((row) => row.status === "active" || row.status === "cancelling") ? (
            <div className="mt-8 border-t border-white/15 pt-6">
              <h3 className="text-[11px] uppercase tracking-[0.18em] text-white/45">Your listings</h3>
              <ul className="mt-4 space-y-4 text-sm">
                {market.mine
                  .filter((row) => row.status === "active" || row.status === "cancelling")
                  .map((row) => (
                    <li key={row.id} className="flex items-center justify-between gap-3">
                      <span className="tabular-nums">
                        {row.amount} · {row.price} ZRO
                      </span>
                      {row.status === "cancelling" ? (
                        <span className="text-xs text-white/45">
                          Cancelling{row.blocksLeft != null ? ` · ${row.blocksLeft} blocks` : ""}
                        </span>
                      ) : (
                        <Button type="button" size="sm" variant="ghost" disabled={!ready} onClick={() => cancel(row)}>
                          Cancel
                        </Button>
                      )}
                    </li>
                  ))}
              </ul>
              <p className="mt-4 text-xs leading-5 text-white/40">
                A cancel takes effect {market.cancelDelay} blocks (about a minute) after it lands. A buy in that window still
                completes.
              </p>
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
