"use client";

import { FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  buildMintTransaction,
  buildTransferTransaction,
  CHAIN_ID,
  CHAIN_ID_HEX,
  encodeInscription,
  ENDPOINT_V2,
  formatDecimal,
  formatZro,
  mintOp,
  normalizeAddress,
  toHexQuantity,
  ZINS,
} from "@/lib/protocol.mjs";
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

interface EthereumProvider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, handler: (...args: unknown[]) => void) => void;
}

interface TxState {
  kind: "mint" | "transfer";
  hash: string;
  state: "submitted" | "confirmed" | "reverted" | "pending";
}

function ethereum(): EthereumProvider | null {
  if (typeof window === "undefined") return null;
  const provider = (window as Window & { ethereum?: EthereumProvider }).ethereum;
  return provider ?? null;
}

function walletMessage(error: unknown) {
  const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
  if (code === 4001) return "Signature declined.";
  if (code === 4902) return "Zero is not in this wallet yet.";
  if (error instanceof Error && error.message) return error.message;
  return "The wallet could not send the transaction.";
}

export function MintPanel() {
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [tx, setTx] = useState<TxState | null>(null);
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [indexedBalance, setIndexedBalance] = useState<string | null>(null);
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
            demo: true,
          });
        }
      });
    return () => {
      ignore = true;
    };
  }, []);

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

  useEffect(() => {
    if (!account) return;
    let ignore = false;
    fetch(`/api/address?address=${account}`)
      .then((response) => response.json())
      .then((body) => {
        if (ignore) return;
        setBalanceFor(account);
        setIndexedBalance(body.lookup?.ok ? body.lookup.balance : null);
      })
      .catch(() => {
        if (ignore) return;
        setBalanceFor(account);
        setIndexedBalance(null);
      });
    return () => {
      ignore = true;
    };
  }, [account, tx?.state]);

  const shownBalance = account && balanceFor === account ? indexedBalance : null;

  const onZero = chainId === CHAIN_ID_HEX;
  const priceLabel = status ? formatZro(status.mintPriceWei) : "1 ZRO";
  const mintLabel = `Mint ${formatDecimal(status?.mintAmount || ZINS.lim)} zins for ${priceLabel}`;
  const inscription = encodeInscription(mintOp(ZINS.tick, status?.mintAmount || ZINS.lim));
  const walletRpc =
    status?.walletRpcPath && typeof window !== "undefined" ? `${window.location.origin}${status.walletRpcPath}` : "";
  const canMint = Boolean(status?.reachable && status.chainIdOk && status.treasuryConfigured && account && onZero && !busy);
  const canTransfer = Boolean(status?.reachable && status.chainIdOk && account && onZero && !busy);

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
      const id = (await provider.request({ method: "eth_chainId" })) as string;
      setChainId(id.toLowerCase());
    } catch (error) {
      setNote(walletMessage(error));
    }
  }

  async function switchChain() {
    const provider = ethereum();
    if (!provider || !walletRpc) {
      setNote(status?.message || "Mint opens when Zero's public RPC goes live");
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      try {
        await provider.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: CHAIN_ID_HEX }],
        });
      } catch (error) {
        const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
        if (code !== 4902) throw error;
        await provider.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: CHAIN_ID_HEX,
              chainName: "Zero Interop Zone",
              nativeCurrency: { name: "ZRO", symbol: "ZRO", decimals: 18 },
              rpcUrls: [walletRpc],
              blockExplorerUrls: status?.explorerBaseUrl ? [status.explorerBaseUrl] : undefined,
            },
          ],
        });
      }
      const id = (await provider.request({ method: "eth_chainId" })) as string;
      setChainId(id.toLowerCase());
    } catch (error) {
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function watch(hash: string, kind: TxState["kind"]) {
    const provider = ethereum();
    setTx({ kind, hash, state: "submitted" });
    if (!provider) return;
    for (let attempt = 0; attempt < 45; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const receipt = (await provider.request({
        method: "eth_getTransactionReceipt",
        params: [hash],
      })) as { status?: string } | null;
      if (!receipt) continue;
      const ok = receipt.status === "0x1" || receipt.status === "1";
      setTx({ kind, hash, state: ok ? "confirmed" : "reverted" });
      return;
    }
    setTx({ kind, hash, state: "pending" });
  }

  async function mint() {
    const provider = ethereum();
    if (!provider || !account || !status?.treasury) return;
    setBusy(true);
    setNote(null);
    try {
      const built = buildMintTransaction({
        tick: ZINS.tick,
        amt: status.mintAmount,
        treasury: status.treasury,
        mintPriceWei: status.mintPriceWei,
      });
      const hash = (await provider.request({
        method: "eth_sendTransaction",
        params: [
          {
            from: account,
            to: built.to,
            value: toHexQuantity(built.value),
            data: built.data,
          },
        ],
      })) as string;
      await watch(hash, "mint");
    } catch (error) {
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function transfer(event: FormEvent) {
    event.preventDefault();
    const provider = ethereum();
    if (!provider || !account) return;
    const to = normalizeAddress(recipient);
    if (!to) {
      setNote("Enter a recipient address, 0x and 40 hex characters.");
      return;
    }
    if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(amount) || Number(amount) <= 0) {
      setNote("Enter an amount greater than zero.");
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const built = buildTransferTransaction({ tick: ZINS.tick, amt: amount, from: account, to });
      const hash = (await provider.request({
        method: "eth_sendTransaction",
        params: [
          {
            from: account,
            to: built.to,
            value: "0x0",
            data: built.data,
          },
        ],
      })) as string;
      await watch(hash, "transfer");
    } catch (error) {
      setNote(walletMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const link = tx && status ? txUrl(status.explorerBaseUrl, tx.hash) : "";

  return (
    <div>
      <div className="grid items-start gap-14 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section>
          <p className="text-[11px] uppercase tracking-[0.2em] text-white/45">LZ-20 on Zero</p>
          <h1 className="mt-4 text-5xl font-medium tracking-[-0.045em] md:text-6xl">Mint</h1>
          <p className="mt-6 max-w-xl text-lg leading-8 text-white/60">
            The first ticker on LZ-20. A mint inscribes 1,000 zins and pays the treasury in ZRO. Balances live in the
            indexer, on chain id {CHAIN_ID}.
          </p>

          <dl className="mt-10 grid max-w-xl grid-cols-2 gap-8 border-t border-white/15 pt-8">
            <div>
              <dt className="text-[11px] uppercase tracking-[0.18em] text-white/45">You receive</dt>
              <dd className="mt-2 text-3xl tracking-[-0.04em]">1,000 zins</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-[0.18em] text-white/45">You send</dt>
              <dd className="mt-2 text-3xl tracking-[-0.04em]">{priceLabel}</dd>
            </div>
          </dl>

          {!status ? <p className="mt-8 text-sm text-white/50">Checking Zero…</p> : null}
          {status?.message ? (
            <div className="mt-8 max-w-xl border border-white/20 px-5 py-4">
              {status.phase === "soon" ? (
                <p className="text-[11px] uppercase tracking-[0.18em] text-white/45">Coming soon</p>
              ) : null}
              <p className={`${status.phase === "soon" ? "mt-2" : ""} text-base text-white`}>{status.message}</p>
              {status.detail ? <p className="mt-2 text-sm leading-6 text-white/50">{status.detail}</p> : null}
            </div>
          ) : null}

          <div className="mt-8 flex max-w-xl flex-col gap-3">
            {account ? (
              <p className="font-mono text-sm text-white/70">{account}</p>
            ) : (
              <Button type="button" size="lg" onClick={connect} disabled={busy}>
                Connect wallet
              </Button>
            )}
            {account && !onZero ? (
              <Button type="button" size="lg" variant="outline" onClick={switchChain} disabled={busy || !walletRpc}>
                Add Zero
              </Button>
            ) : null}
            <Button type="button" size="lg" onClick={mint} disabled={!canMint}>
              {mintLabel}
            </Button>
            {account && onZero ? (
              <p className="text-sm text-white/45">Wallet is on Zero · {CHAIN_ID}</p>
            ) : null}
            {!status?.treasuryConfigured ? (
              <p className="text-sm text-white/50">Set TREASURY_ADDRESS before minting. The price stays visible either way.</p>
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
        </section>

        <aside className="border border-white/15 p-6 md:p-7">
          <h2 className="text-[11px] uppercase tracking-[0.18em] text-white/45">Before you sign</h2>
          <p className="mt-4 text-sm leading-6 text-white/70">
            Signing sends exactly {priceLabel} to the treasury and writes this inscription. Gas is extra. The key stays
            in the wallet.
          </p>
          <dl className="mt-6 space-y-5 text-sm">
            <div>
              <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Price</dt>
              <dd className="mt-1">{priceLabel}</dd>
              <dd className="mt-1 break-all font-mono text-xs text-white/45">{status?.mintPriceWei || "1000000000000000000"} wei</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Treasury</dt>
              <dd className="mt-1 break-all font-mono text-sm leading-5 text-white">
                {status?.treasury || "Not set"}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Inscription</dt>
              <dd className="mt-1 break-all font-mono text-xs leading-5 text-white/80">{inscription}</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-[0.16em] text-white/40">Network</dt>
              <dd className="mt-1 text-white/70">
                Zero · chain {CHAIN_ID} · endpoint {shortAddr(ENDPOINT_V2)}
              </dd>
            </div>
          </dl>
        </aside>
      </div>

      <section className="mt-20 max-w-xl border-t border-white/15 pt-12">
        <h2 className="text-3xl font-medium tracking-[-0.04em]">Transfer</h2>
        <p className="mt-4 text-sm leading-6 text-white/55">
          A transfer is a 0 ZRO transaction back to your own address. The recipient and the amount sit in the
          inscription. Deploy uses the same shape.
        </p>
        {account && shownBalance != null ? (
          <p className="mt-4 text-sm text-white/70">
            Indexed balance{status?.demo ? " in the demo dataset" : ""}: {shownBalance} zins
          </p>
        ) : null}
        <form onSubmit={transfer} className="mt-6 space-y-4">
          <label className="block text-sm">
            <span className="mb-2 block text-[11px] uppercase tracking-[0.16em] text-white/45">Recipient</span>
            <Input value={recipient} onChange={(event) => setRecipient(event.target.value)} placeholder="0x" spellCheck={false} />
          </label>
          <label className="block text-sm">
            <span className="mb-2 block text-[11px] uppercase tracking-[0.16em] text-white/45">Amount</span>
            <Input value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="100" inputMode="decimal" />
          </label>
          <Button type="submit" variant="outline" disabled={!canTransfer}>
            Transfer
          </Button>
        </form>
      </section>
    </div>
  );
}
