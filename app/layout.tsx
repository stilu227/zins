import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import { Arcs } from "@/components/arcs";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "zins — LZ-20 on Zero",
  description:
    "The first memecoin on Zero. LZ-20 inscriptions on Zero Interop Zone (chain 33002). Fair mint. Fixed supply. No token contract.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full bg-background text-foreground">
        <div className="relative flex min-h-full flex-col overflow-hidden">
          <Arcs />
          <SiteHeader />
          <main className="relative z-10 mx-auto w-full max-w-5xl flex-1 px-5 pb-20 pt-6 md:px-8 md:pt-10">
            {children}
          </main>
          <SiteFooter />
        </div>
      </body>
    </html>
  );
}
