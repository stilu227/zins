"use client";

import { useEffect, useRef, useState } from "react";
import { AddZeroButton } from "@/components/add-zero-button";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { WalletPicker } from "@/components/wallet-picker";
import type { ExplorerPayload, FeedRow } from "@/lib/types";
import {
  buildMintTransaction,
  CHAIN_ID,
  CHAIN_ID_HEX,
  formatDecimal,
  ZINS,
} from "@/lib/protocol.mjs";
import {
  availableWallet,
  buildWalletMintTx,
  chooseWallet,
  clearChosenWallet,
  discoverWallets,
  ensureZero,
  NO_WALLET,
  rememberedWalletRdns,
  RPC_BUSY_RETRY,
  sendMintTransaction,
  walletMessage,
  withRpcRetry,
  type AnnouncedWallet,
  type EthereumProvider,
} from "@/lib/zero-network.mjs";
import { shortAddr, txUrl } from "@/lib/utils";

interface StatusPayload {
  phase?: "soon" | "busy" | "live";
  reachable: boolean;
  chainIdOk: boolean;
  message: string | null;
  detail: string | null;
  rpcUrl: string;
  walletRpcPath?: string;
  rpcConfigured: boolean;
  treasury: string | null;
  treasuryConfigured: boolean;
  mintPriceWei: string;
  mintPriceLabel: string;
  mintAmount: string;
  explorerBaseUrl: string;
  demo: boolean;
}

interface LookupBody extends ExplorerPayload {
  lookup?: {
    ok: boolean;
    balance?: string;
    events?: FeedRow[];
  } | null;
}

interface TxState {
  hash: string;
  state: "submitted" | "confirmed" | "reverted" | "pending";
}

const TAGLINE =
  "The first memecoin on Zero. LZ-20 inscriptions on Zero Interop Zone (chain 33002). Fair mint. Fixed supply. No token contract.";

function realIndex(payload: ExplorerPayload | null) {
  if (!payload || payload.demo || payload.mode !== "live" || !payload.data?.deployed) return null;
  return payload.data;
}

export function MintPanel() {
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [explorer, setExplorer] = useState<ExplorerPayload | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<string | null>(null);
  const [provider, setProvider] = useState<EthereumProvider | null>(null);
  const [choices, setChoices] = useState<AnnouncedWallet[] | null>(null);
  const [busy, setBusy] = useState(false);
  const session = useRef(0);
  const [note, setNote] = useState<string | null>(null);
  const [tx, setTx] = useState<TxState | null>(null);
  const [balance, setBalance] = useState<string | null>(null);
  const [mintCount, setMintCount] = useState<number | null>(null);
  const [balanceFor, setBalanceFor] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    fetch("/api/status")
      .then((response) => response.json())
      .then((body: StatusPayload) => {
        if (!ignore) setStatus(body);
      })
      .catch(() => {
        if (!ignore) {
          setStatus({
            reachable: false,
            chainIdOk: false,
            phase: "soon",
            message: "Mint opens when Zero's public RPC goes live",
            detail: "The site could not read chain status.",
            rpcUrl: "",
            walletRpcPath: "",
            rpcConfigured: false,
            treasury: null,
            treasuryConfigured: false,
            mintPriceWei: "1000000000000000000",
            mintPriceLabel: "1 ZRO",
            mintAmount: "1000",
            explorerBaseUrl: "",
            demo: false,
          });
        }
      });
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    let stop = false;
    let timer = 0;
    async function tick() {
      try {
        const response = await fetch("/api/explorer", { cache: "no-store" });
        const body = (await response.json()) as ExplorerPayload;
        if (stop) return;
        setExplorer(body);
        const wait = body.mode === "live" ? (body.indexing && !body.indexing.done ? 4000 : 10000) : 8000;
        timer = window.setTimeout(tick, wait);
      } catch {
        if (stop) return;
        timer = window.setTimeout(tick, 8000);
      }
    }
    tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!provider?.on) return;
    const onAccounts = (accounts: unknown) => {
      const next = Array.isArray(accounts) ? String(accounts[0] || "") : "";
      setAccount(next || null);
    };
    const onChain = (next: unknown) => setChainId(String(next).toLowerCase());
    provider.on("accountsChanged", onAccounts);
    provider.on("chainChanged", onChain);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts);
      provider.removeListener?.("chainChanged", onChain);
    };
  }, [provider]);

  useEffect(() => {
    let stop = false;
    const gen = session.current;
    (async () => {
      const wallets = await discoverWallets();
      if (stop || gen !== session.current) return;
      const remembered = rememberedWalletRdns();
      const match = remembered ? wallets.find((wallet) => wallet.rdns === remembered) : undefined;
      if (match) {
        const current = chooseWallet(match);
        if (stop || gen !== session.current || !current) return;
        setProvider(current);
        try {
          const accounts = (await current.request({ method: "eth_accounts" })) as unknown;
          if (stop || gen !== session.current) return;
          const list = Array.isArray(accounts) ? accounts : [];
          const next = list[0] ? String(list[0]) : "";
          if (!next) return;
          setAccount(next);
          const id = await current.request({ method: "eth_chainId" });
          if (stop || gen !== session.current || id == null) return;
          setChainId(String(id).toLowerCase());
        } catch {
          // Locked or not permitted yet. Connect will prompt.
        }
        return;
      }
      if (wallets.length === 1) setProvider(wallets[0].provider);
    })();
    return () => {
      stop = true;
    };
  }, []);

  useEffect(() => {
    if (!account) return;
    let ignore = false;
    fetch(`/api/address?address=${account}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((body: LookupBody) => {
        if (ignore) return;
        setBalanceFor(account);
        if (body.demo || body.mode === "syncing" || !body.lookup?.ok) {
          setBalance(null);
          setMintCount(null);
          return;
        }
        const events = body.lookup.events || [];
        const who = account.toLowerCase();
        setBalance(body.lookup.balance ?? "0");
        setMintCount(events.filter((event) => event.op === "mint" && event.valid && event.from === who).length);
      })
      .catch(() => {
        if (ignore) return;
        setBalanceFor(account);
        setBalance(null);
        setMintCount(null);
      });
    return () => {
      ignore = true;
    };
  }, [account, tx?.state, explorer?.indexing?.scannedThrough]);

  const onZero = chainId === CHAIN_ID_HEX;
  const mintAmountLabel = formatDecimal(status?.mintAmount || ZINS.lim);
  const canMint = Boolean(status?.reachable && status.chainIdOk && status.treasuryConfigured && account && !busy);
  const indexed = realIndex(explorer);
  const catchingUp = Boolean(indexed && explorer?.indexing && !explorer.indexing.done);
  const liveMints = (indexed?.feed || []).filter((row) => row.op === "mint" && row.valid);
  const accountReady = account && balanceFor === account;
  const shownBalance = accountReady ? balance : null;
  const shownMints = accountReady ? mintCount : null;

  async function openWallet(wallet: AnnouncedWallet) {
    const gen = session.current;
    setChoices(null);
    const current = chooseWallet(wallet);
    if (!current) {
      setNote(NO_WALLET);
      return;
    }
    setProvider(current);
    setNote(null);
    try {
      const accounts = (await current.request({ method: "eth_requestAccounts" })) as string[];
      if (gen !== session.current) return;
      setAccount(accounts?.[0] ? String(accounts[0]) : null);
    } catch (error) {
      if (gen !== session.current) return;
      console.error("zins connect failed", error);
      setNote(walletMessage(error));
      return;
    }
    // One switch/add per explicit Connect. A reject or failure stays quiet:
    // the wallet stays connected and Add Zero remains in the hero.
    try {
      const id = await ensureZero(current);
      if (gen !== session.current) return;
      setChainId(id);
    } catch (error) {
      if (gen !== session.current) return;
      console.error("zins switch to Zero failed", error);
    }
  }

  async function connect() {
    const wallets = await discoverWallets();
    const chosen = availableWallet(wallets);
    if (chosen) {
      await openWallet(chosen);
      return;
    }
    if (wallets.length > 1) {
      setNote(null);
      setChoices(wallets);
      return;
    }
    setChoices(null);
    setNote(NO_WALLET);
  }

  async function disconnect() {
    const current = provider;
    session.current += 1;
    clearChosenWallet();
    setProvider(null);
    setChoices(null);
    setAccount(null);
    setBalance(null);
    setMintCount(null);
    setBalanceFor(null);
    try {
      await current?.request({
        method: "wallet_revokePermissions",
        params: [{ eth_accounts: {} }],
      });
    } catch {
      // Clearing the session is enough when the wallet keeps the connection.
    }
  }

  async function watch(hash: string, current: EthereumProvider) {
    setTx({ hash, state: "submitted" });
    for (let attempt = 0; attempt < 45; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      let receipt: { status?: string } | null = null;
      try {
        receipt = (await current.request({
          method: "eth_getTransactionReceipt",
          params: [hash],
        })) as { status?: string } | null;
      } catch {
        continue;
      }
      if (!receipt) continue;
      const ok = receipt.status === "0x1" || receipt.status === "1";
      setTx({ hash, state: ok ? "confirmed" : "reverted" });
      if (ok) {
        try {
          await fetch("/api/tx", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ hash }),
          });
        } catch {
          // The block scanner can still pick the mint up while the block is retained.
        }
      }
      return;
    }
    setTx({ hash, state: "pending" });
  }

  async function mint() {
    const current = provider;
    if (!current) {
      setNote(NO_WALLET);
      return;
    }
    if (!status?.treasury) return;
    setBusy(true);
    setNote(null);
    const retry = { onRetry: () => setNote(RPC_BUSY_RETRY) };
    try {
      await ensureZero(current, retry);
      const id = String(
        await withRpcRetry(() => current.request({ method: "eth_chainId" }), retry),
      ).toLowerCase();
      setChainId(id);
      const accounts = (await withRpcRetry(
        () => current.request({ method: "eth_requestAccounts" }),
        retry,
      )) as string[];
      const from = accounts[0] ? String(accounts[0]) : "";
      if (!from) throw Object.assign(new Error("The wallet did not return an account."), { code: 4100 });
      setAccount(from);
      const built = buildMintTransaction({
        tick: ZINS.tick,
        amt: status.mintAmount,
        treasury: status.treasury,
        mintPriceWei: status.mintPriceWei,
      });
      const txParams = await buildWalletMintTx({
        provider: current,
        from,
        to: built.to,
        valueWei: built.value,
        data: built.data,
        ...retry,
      });
      console.info("zins mint tx", txParams);
      const hash = await sendMintTransaction({ provider: current, tx: txParams, ...retry });
      setNote(null);
      await watch(hash, current);
    } catch (error) {
      console.error("zins mint failed", error);
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const link = tx && status ? txUrl(status.explorerBaseUrl, tx.hash) : "";
  const mintedNumber = indexed ? Number(indexed.mintedRaw) : NaN;
  const maxNumber = indexed ? Number(indexed.max) : NaN;
  const limNumber = indexed ? Number(indexed.lim) : Number(ZINS.lim);
  const remaining =
    indexed && Number.isFinite(mintedNumber) && Number.isFinite(maxNumber) && limNumber > 0
      ? Math.max(0, Math.floor((maxNumber - mintedNumber) / limNumber))
      : null;
  const pct = indexed && maxNumber > 0 && Number.isFinite(mintedNumber) ? (mintedNumber / maxNumber) * 100 : null;
  const pctLabel = catchingUp
    ? "Catching up"
    : pct == null
      ? "Syncing"
      : pct > 0 && pct < 0.1
        ? "<0.1%"
        : `${pct.toFixed(pct >= 10 ? 1 : 2)}%`;
  const bar = pct == null ? 0 : Math.min(100, pct > 0 ? Math.max(pct, 0.6) : 0);

  return (
    <div>
      <section className="grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-16">
        <div>
          <div className="flex items-center gap-4">
            <Logo className="h-16 w-16 md:h-20 md:w-20" />
            <h1 className="text-5xl font-semibold tracking-[-0.045em] md:text-6xl">zins</h1>
          </div>
          <p className="mt-6 max-w-xl text-[15px] leading-7 text-white/60">{TAGLINE}</p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            {account ? (
              <>
                <p className="border border-white/20 px-4 py-2 font-mono text-sm text-white/80">{shortAddr(account)}</p>
                <AddZeroButton />
                <Button type="button" variant="outline" onClick={disconnect}>
                  Disconnect
                </Button>
              </>
            ) : (
              <>
                <Button type="button" onClick={() => void connect()} disabled={busy}>
                  Connect wallet
                </Button>
                <AddZeroButton />
              </>
            )}
          </div>
          {choices && !account ? (
            <WalletPicker wallets={choices} onChoose={(wallet) => void openWallet(wallet)} />
          ) : null}
          {account && onZero ? <p className="mt-3 text-sm text-white/40">Wallet is on Zero · {CHAIN_ID}</p> : null}
          {status?.message ? <p className="mt-4 max-w-xl text-sm text-white/50">{status.message}</p> : null}
          {note ? <p className="mt-3 max-w-xl text-sm text-white/70">{note}</p> : null}
        </div>

        <aside className="border border-white/15 bg-background p-6 md:p-7">
          <p className="text-center text-3xl font-medium tracking-[-0.04em]">{mintAmountLabel} zins</p>
          <Button type="button" size="lg" className="mt-6 w-full" onClick={mint} disabled={!canMint}>
            Mint {mintAmountLabel} zins
          </Button>
          {account ? (
            <div className="mt-5 space-y-1 text-center text-sm text-white/55">
              <p>Your balance: {shownBalance == null ? "Syncing" : `${shownBalance} zins`}</p>
              <p>Your mints: {shownMints == null ? "Syncing" : shownMints.toLocaleString("en-US")}</p>
            </div>
          ) : null}
          {tx ? (
            <div className="mt-4 text-center text-xs text-white/50">
              <p className="uppercase tracking-[0.14em]">Mint · {tx.state}</p>
              {link ? (
                <a href={link} className="mt-1 block break-all font-mono text-white/70 hover:underline" target="_blank" rel="noreferrer">
                  {shortAddr(tx.hash)}
                </a>
              ) : (
                <p className="mt-1 break-all font-mono">{shortAddr(tx.hash)}</p>
              )}
            </div>
          ) : null}
        </aside>
      </section>

      <section className="mt-16 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Per mint" value="1K" />
        <Stat label="Minted" value={catchingUp ? "Catching up" : indexed ? indexed.minted : "Syncing"} />
        <Stat label="Holders" value={indexed ? indexed.holderCount.toLocaleString("en-US") : "Syncing"} />
        <Stat label="Mints remaining" value={catchingUp ? "Catching up" : remaining == null ? "Syncing" : remaining.toLocaleString("en-US")} />
      </section>
      {catchingUp && indexed ? (
        <p className="mt-3 text-sm text-white/50">
          Catching up. {indexed.minted} zins indexed so far
          {explorer?.indexing?.head != null
            ? ` · through block ${(explorer.indexing.scannedThrough ?? explorer.indexing.startBlock).toLocaleString("en-US")} of ${explorer.indexing.head.toLocaleString("en-US")}`
            : ""}
          . This total is not final.
        </p>
      ) : null}

      <div className="mt-8">
        <div className="h-[3px] w-full bg-white/15" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? 0} aria-label="Minted">
          <div className="h-[3px] bg-white" style={{ width: `${bar}%` }} />
        </div>
        <div className="mt-2 flex items-center justify-between text-xs text-white/45">
          <span>{catchingUp ? "Catching up" : remaining == null ? "Syncing" : `${remaining.toLocaleString("en-US")} mints remaining`}</span>
          <span>{pctLabel}</span>
        </div>
      </div>

      <dl className="mt-10 grid gap-x-16 sm:grid-cols-2">
        <Detail label="Name" value="zins" />
        <Detail label="Standard" value="LZ-20" />
        <Detail label="Max supply" value="21,000,000" />
        <Detail label="Chain" value={`Zero ${CHAIN_ID}`} />
        <Detail label="Team allocation" value="0%" />
      </dl>

      <section className="mt-12">
        <h2 className="flex items-center gap-2 text-sm text-white/80">
          <span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden="true" />
          Live mints
        </h2>
        <div className="mt-4 max-h-64 overflow-auto border border-white/15 bg-background">
          {!indexed ? (
            <p className="px-4 py-4 text-sm text-white/50">Syncing</p>
          ) : liveMints.length === 0 ? (
            <p className="px-4 py-4 text-sm text-white/50">No mints in the indexed range.</p>
          ) : (
            <ul>
              {liveMints.map((row) => {
                const href = txUrl(explorer?.explorerBaseUrl || "", row.hash);
                return (
                  <li key={row.hash} className="grid grid-cols-[1fr_auto_auto] items-center gap-4 border-b border-white/10 px-4 py-3 text-sm last:border-b-0">
                    {href ? (
                      <a href={href} className="font-mono text-white/80 hover:underline" target="_blank" rel="noreferrer">
                        {shortAddr(row.from)}
                      </a>
                    ) : (
                      <span className="font-mono text-white/80">{shortAddr(row.from)}</span>
                    )}
                    <span className="tabular-nums text-white">+{formatDecimal(row.amount)} zins</span>
                    <span className="text-xs text-white/40">block {row.blockNumber.toLocaleString("en-US")}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-white/15 bg-background px-3 py-6 text-center">
      <p className="text-[11px] uppercase tracking-[0.16em] text-white/40">{label}</p>
      <p className="mt-3 text-2xl font-medium tracking-[-0.03em] tabular-nums">{value}</p>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-6 border-b border-white/10 py-3 text-sm">
      <dt className="text-white/45">{label}</dt>
      <dd className="text-right text-white">{value}</dd>
    </div>
  );
}
