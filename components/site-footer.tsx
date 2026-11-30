import { AddZeroButton } from "@/components/add-zero-button";

export function SiteFooter() {
  return (
    <footer className="relative z-10 mx-auto w-full max-w-5xl px-5 pb-8 md:px-8">
      <div className="mb-4">
        <AddZeroButton variant="ghost" />
      </div>
      <p className="mx-auto max-w-5xl border-t border-white/15 pt-5 text-[13px] leading-6 text-white/50">
        Community experiment. Not a LayerZero product. Not an on-chain OFT. DYOR.
      </p>
    </footer>
  );
}
