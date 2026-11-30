import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "FAQ — zins",
  description: "Common questions about zins on Zero.",
};

const items = [
  {
    q: "What is zins?",
    a: "The first memecoin on Zero. It is an LZ-20 inscription, not a token contract and not an OFT.",
  },
  {
    q: "How does a mint work?",
    a: "Connect a wallet on Zero (chain 33002) and send the mint inscription. A valid mint records 1,000 zins to the sender. Supply stops at 21,000,000.",
  },
  {
    q: "Where is my balance?",
    a: "In this indexer. A wallet will not list zins the way it lists an ERC-20. The explorer shows holders and recent mints after they are indexed.",
  },
  {
    q: "What if the page says Syncing?",
    a: "The indexer does not have a confirmed read yet. It does not fill in sample balances. Numbers appear when the checkpoint or a live scan is available.",
  },
  {
    q: "Who receives the supply?",
    a: "Minters. Team allocation is 0%.",
  },
];

export default function FaqPage() {
  return (
    <article className="mx-auto max-w-2xl">
      <p className="text-sm text-white/45">FAQ</p>
      <h1 className="mt-3 text-4xl font-medium tracking-[-0.04em]">Questions</h1>
      <dl className="mt-10 divide-y divide-white/10 border-y border-white/10">
        {items.map((item) => (
          <div key={item.q} className="py-6">
            <dt className="text-base text-white">{item.q}</dt>
            <dd className="mt-2 text-sm leading-7 text-white/60">{item.a}</dd>
          </div>
        ))}
      </dl>
    </article>
  );
}
