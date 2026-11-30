import * as React from "react";
import { cn } from "@/lib/utils";

export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      className={cn(
        "flex h-11 w-full border border-white/20 bg-transparent px-3 text-sm text-white outline-none placeholder:text-white/30 focus-visible:border-white/70 disabled:opacity-40",
        className,
      )}
      {...props}
    />
  );
}
