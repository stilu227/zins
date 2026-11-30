"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";

const links = [
  { href: "/", label: "Mint" },
  { href: "/market", label: "Market" },
  { href: "/explorer", label: "Explorer" },
];

export function SiteHeader() {
  const path = usePathname();
  return (
    <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-6 md:px-8">
      <Link href="/" className="flex items-center gap-3">
        <Logo className="h-9 w-9" />
        <span className="text-[15px] font-medium tracking-[-0.04em]">zins</span>
      </Link>
      <nav className="flex items-center gap-6 text-[11px] uppercase tracking-[0.18em]">
        {links.map((link) => {
          const active = link.href === "/" ? path === "/" : path.startsWith(link.href);
          return (
            <Link
              key={link.href}
              href={link.href}
              className={cn(active ? "text-white" : "text-white/45 hover:text-white")}
            >
              {link.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
