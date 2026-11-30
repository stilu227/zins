"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";

const links: { href: string; label: string; external?: boolean }[] = [
  { href: "/info", label: "Info" },
  { href: "/faq", label: "FAQ" },
  { href: "/explorer", label: "Explorer" },
  { href: "https://x.com/zinsprotocol", label: "X", external: true },
];

export function SiteHeader() {
  const path = usePathname();
  return (
    <header className="relative z-10 mx-auto flex w-full max-w-5xl items-center justify-between px-5 py-6 md:px-8">
      <Link href="/" className="flex items-center gap-2.5">
        <Logo className="h-8 w-8" />
        <span className="text-[15px] font-semibold tracking-[-0.04em]">zins</span>
      </Link>
      <nav className="flex items-center gap-6 text-sm text-white/55">
        {links.map((link) => {
          if (link.external) {
            return (
              <a key={link.href} href={link.href} className="hover:text-white" target="_blank" rel="noreferrer">
                {link.label}
              </a>
            );
          }
          const active = path === link.href || path.startsWith(`${link.href}/`);
          return (
            <Link key={link.href} href={link.href} className={cn(active ? "text-white" : "hover:text-white")}>
              {link.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
