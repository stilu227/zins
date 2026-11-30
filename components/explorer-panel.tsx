"use client";

import { FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ExplorerPayload, FeedRow, HolderRow } from "@/lib/types";
import { formatDecimal } from "@/lib/protocol.mjs";
import { shortAddr, txUrl } from "@/lib/utils";

function HashLink({ base, hash }: { base: string; hash: string }) {
  const href = txUrl(base, hash);
  const label = shortAddr(hash);
  if (!href) return <span className="font-mono text-xs text-white/70">{label}</span>;
  return (
    <a href={href} className="font-mono text-xs text-white/80 underline-offset-2 hover:underline" target="_blank" rel="noreferrer">
      {label}
    </a>
  );
}

function FeedTable({ rows, base, treasury }: { rows: FeedRow[]; base: string; treasury?: string | null }) {
  const hiddenRecipient = (treasury || "").toLowerCase();
  if (rows.length === 0) {
    return <p className="text-sm text-white/50">No inscriptions in this view.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="text-[11px] uppercase tracking-[0.16em] text-white/40">
          <tr>
            <th className="pb-3 pr-4 font-normal">Op</th>
            <th className="pb-3 pr-4 font-normal">From</th>
            <th className="pb-3 pr-4 text-right font-normal">Amount</th>
            <th className="pb-3 pr-4 font-normal">Tx</th>
            <th className="pb-3 font-normal">Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.hash + row.op + row.direction} className="border-t border-white/10 align-top">
              <td className="py-3 pr-4">
                <div>{row.direction ? `${row.op} ${row.direction}` : row.op}</div>
                {row.recipient && row.recipient.toLowerCase() !== hiddenRecipient ? (
                  <div className="mt-1 font-mono text-[11px] text-white/40">to {shortAddr(row.recipient)}</div>
                ) : null}
              </td>
              <td className="py-3 pr-4 font-mono text-xs" title={row.from}>
                {shortAddr(row.from)}
              </td>
              <td className="py-3 pr-4 text-right tabular-nums">{row.amount ? formatDecimal(row.amount) : "—"}</td>
              <td className="py-3 pr-4">
                <HashLink base={base} hash={row.hash} />
              </td>
              <td className="py-3">
                <div className={row.valid ? "text-white" : "text-white/45"}>{row.valid ? "Valid" : "Invalid"}</div>
                {row.reason || row.note ? (
                  <div className="mt-1 text-[11px] leading-4 text-white/40">{row.reason || row.note}</div>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ExplorerPanel() {
  const [payload, setPayload] = useState<ExplorerPayload | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [lookup, setLookup] = useState<ExplorerPayload["lookup"] | undefined>(undefined);
  const [looking, setLooking] = useState(false);

  useEffect(() => {
    let stop = false;
    let timer = 0;
    async function tick() {
      try {
        const response = await fetch("/api/explorer", { cache: "no-store" });
        const body = (await response.json()) as ExplorerPayload;
        if (stop) return;
        setPayload(body);
        setFailed(false);
        const wait = body.mode === "live" ? (body.indexing && !body.indexing.done ? 4000 : 10000) : body.message ? 8000 : 0;
        if (wait) timer = window.setTimeout(tick, wait);
      } catch {
        if (stop) return;
        setFailed(true);
        timer = window.setTimeout(tick, 8000);
      }
    }
    tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, []);

  async function onLookup(event: FormEvent) {
    event.preventDefault();
    const address = query.trim();
    if (!address) return;
    setLooking(true);
    try {
      const response = await fetch(`/api/address?address=${encodeURIComponent(address)}`, { cache: "no-store" });
      const body = (await response.json()) as ExplorerPayload;
      setLookup(body.lookup ?? { ok: false, error: "bad address" });
    } catch {
      setLookup({ ok: false, error: "Lookup failed." });
    } finally {
      setLooking(false);
    }
  }

  async function openHolder(row: HolderRow) {
    setQuery(row.address);
    setLooking(true);
    try {
      const response = await fetch(`/api/address?address=${encodeURIComponent(row.address)}`, { cache: "no-store" });
      const body = (await response.json()) as ExplorerPayload;
      setLookup(body.lookup ?? { ok: false, error: "Lookup failed." });
    } catch {
      setLookup({ ok: false, error: "Lookup failed." });
    } finally {
      setLooking(false);
    }
  }

  if (!payload && !failed) {
    return <p className="text-sm text-white/50">Reading inscriptions…</p>;
  }

  if (failed && !payload) {
    return (
      <div className="border border-white/20 px-5 py-4">
        <p className="text-base">Zero RPC is busy / not live yet</p>
      </div>
    );
  }

  if (!payload) return null;

  if (payload.mode === "syncing") {
    return (
      <div>
        <PageTitle demo={false} />
        <div className="mt-10 max-w-xl border border-white/20 px-5 py-4">
          <p className="text-[11px] uppercase tracking-[0.18em] text-white/45">Syncing</p>
          <p className="mt-2 text-base">{payload.message || "Syncing"}</p>
          {payload.detail ? <p className="mt-2 text-sm leading-6 text-white/50">{payload.detail}</p> : null}
        </div>
      </div>
    );
  }

  if (payload.mode === "error" || !payload.data) {
    return (
      <div>
        <PageTitle demo={false} />
        <div className="mt-10 max-w-xl border border-white/20 px-5 py-4">
          <p className="text-base">{payload.message || "Zero RPC is busy / not live yet"}</p>
          {payload.detail ? <p className="mt-2 text-sm leading-6 text-white/50">{payload.detail}</p> : null}
        </div>
      </div>
    );
  }

  const data = payload.data;
  const width = Math.max(0, Math.min(100, data.progress));

  return (
    <div>
      <PageTitle demo={payload.demo} />
      {payload.message ? <p className="mt-4 max-w-xl text-sm text-white/80">{payload.message}</p> : null}
      {payload.detail ? (
        <p className={`${payload.message ? "mt-2" : "mt-4"} max-w-xl text-sm leading-6 text-white/50`}>{payload.detail}</p>
      ) : null}
      {payload.indexing && !payload.indexing.done ? (
        <div className="mt-6 max-w-xl border border-white/20 px-5 py-4">
          <p className="text-[11px] uppercase tracking-[0.18em] text-white/45">Catching up</p>
          <p className="mt-2 text-base">The counts below are only what has been indexed so far. They are not final.</p>
          {payload.indexing.head != null ? (
            <p className="mt-2 text-sm leading-6 text-white/50">
              Indexed through block {(payload.indexing.scannedThrough ?? payload.indexing.startBlock).toLocaleString("en-US")} of{" "}
              {payload.indexing.head.toLocaleString("en-US")}.
            </p>
          ) : null}
        </div>
      ) : null}
      {payload.indexing?.note ? <p className="mt-2 max-w-xl text-sm leading-6 text-white/50">{payload.indexing.note}</p> : null}
      {payload.indexing?.gapWarning ? (
        <p className="mt-2 max-w-xl text-sm leading-6 text-white/50">
          {payload.indexing.gapWarning} Totals can be missing mints from that range.
        </p>
      ) : null}

      <div className="mt-12">
        <p className="text-[11px] uppercase tracking-[0.18em] text-white/40">Minted</p>
        <p className="mt-2 text-5xl font-medium tracking-[-0.045em] tabular-nums md:text-6xl">{data.minted}</p>
        <p className="mt-3 text-sm text-white/50">
          {payload.indexing && !payload.indexing.done
            ? `indexed so far · of ${data.maxDisplay} zins`
            : `of ${data.maxDisplay} zins · ${data.progress.toFixed(2)}%`}
        </p>
        <div
          className="mt-5 h-[2px] w-full bg-white/15"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={Number(data.max)}
          aria-valuenow={Number(data.mintedRaw)}
          aria-label="Minted zins"
        >
          <div className="h-[2px] bg-white" style={{ width: `${width}%` }} />
        </div>
      </div>

      <dl className="mt-10 grid grid-cols-3 gap-6 border-t border-white/15 pt-8">
        <div>
          <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Holders</dt>
          <dd className="mt-2 text-2xl tabular-nums">{data.holderCount.toLocaleString("en-US")}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Mints</dt>
          <dd className="mt-2 text-2xl tabular-nums">{data.mintCount.toLocaleString("en-US")}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Per mint</dt>
          <dd className="mt-2 text-2xl tabular-nums">{data.limDisplay}</dd>
        </div>
      </dl>

      <form onSubmit={onLookup} className="mt-12 flex max-w-xl gap-3">
        <label className="sr-only" htmlFor="address">
          Address
        </label>
        <Input
          id="address"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Look up an address"
          spellCheck={false}
        />
        <Button type="submit" variant="outline" disabled={looking}>
          {looking ? "Looking" : "Look up"}
        </Button>
      </form>

      {lookup ? (
        <div className="mt-6 border border-white/15 p-5">
          {lookup.ok ? (
            <>
              <p className="font-mono text-xs text-white/60">{lookup.address}</p>
              <p className="mt-3 text-2xl tabular-nums">
                {lookup.balance} zins <span className="text-base text-white/45">{lookup.pct}%</span>
              </p>
              <div className="mt-6">
                <FeedTable rows={lookup.events || []} base={payload.explorerBaseUrl} treasury={payload.treasury} />
              </div>
            </>
          ) : (
            <p className="text-sm text-white/60">
              {lookup.error === "bad address" ? "Enter a full address, 0x and 40 hex characters." : lookup.error}
            </p>
          )}
        </div>
      ) : null}

      {!data.deployed && data.feed.length === 0 ? (
        <p className="mt-16 text-sm text-white/50">No zins inscriptions in the indexed range.</p>
      ) : (
        <div className="mt-16 grid gap-16 lg:grid-cols-2">
          <section>
            <h2 className="text-[11px] uppercase tracking-[0.18em] text-white/40">Holders</h2>
            <p className="mt-2 text-xs text-white/40">Share of indexed supply on Zero.</p>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-[11px] uppercase tracking-[0.16em] text-white/40">
                  <tr>
                    <th className="pb-3 pr-4 font-normal">Address</th>
                    <th className="pb-3 pr-4 text-right font-normal">Balance</th>
                    <th className="pb-3 text-right font-normal">%</th>
                  </tr>
                </thead>
                <tbody>
                  {data.holders.map((row) => (
                    <tr key={row.address} className="border-t border-white/10">
                      <td className="py-3 pr-4">
                        <button type="button" className="font-mono text-xs hover:text-white/70" onClick={() => openHolder(row)} title={row.address}>
                          {shortAddr(row.address)}
                        </button>
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums">{row.balance}</td>
                      <td className="py-3 text-right tabular-nums text-white/70">{row.pct}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.holderCount > data.holders.length ? (
              <p className="mt-3 text-xs text-white/40">Showing the top {data.holders.length} of {data.holderCount}.</p>
            ) : null}
          </section>
          <section>
            <h2 className="text-[11px] uppercase tracking-[0.18em] text-white/40">Recent inscriptions</h2>
            <div className="mt-4">
              <FeedTable rows={data.feed} base={payload.explorerBaseUrl} treasury={payload.treasury} />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function PageTitle({ demo }: { demo: boolean }) {
  return (
    <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <p className="text-[11px] uppercase tracking-[0.2em] text-white/45">LZ-20 on Zero</p>
        <h1 className="mt-4 text-5xl font-medium tracking-[-0.045em] md:text-6xl">Explorer</h1>
      </div>
      {demo ? (
        <p className="border border-white px-3 py-1 text-[11px] uppercase tracking-[0.18em]">DEMO DATA</p>
      ) : null}
    </div>
  );
}
