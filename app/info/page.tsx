import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Info — zins",
  description: "What zins is: LZ-20 inscriptions on Zero. No token contract.",
};

export default function InfoPage() {
  return (
    <article className="mx-auto max-w-2xl">
      <p className="text-sm text-white/45">Info</p>
      <h1 className="mt-3 text-4xl font-medium tracking-[-0.04em]">zins</h1>
      <p className="mt-6 text-lg leading-8 text-white/70">
        The first memecoin on Zero. LZ-20 inscriptions on Zero Interop Zone (chain 33002). Fair mint. Fixed supply. No
        token contract.
      </p>
      <div className="mt-10 space-y-4 text-sm leading-7 text-white/60">
        <p>
          A mint writes an inscription in the transaction calldata. Balances are not stored in a token contract. The
          indexer on this site applies the LZ-20 rules and is the record of who holds zins.
        </p>
        <p>Supply is fixed at 21,000,000. Each mint is 1,000 zins. Team allocation is 0%.</p>
        <p>
          <Link href="/explorer" className="text-white underline-offset-2 hover:underline">
            Explorer
          </Link>
        </p>
      </div>
    </article>
  );
}
