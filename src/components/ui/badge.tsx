import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-[0.01em] transition-colors whitespace-nowrap",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground font-semibold",
        mint:
          "border-[#0b1933]/30 bg-[#0b1933]/10 text-[#0b1933] dark:border-[#f1f4f9]/35 dark:bg-[#f1f4f9]/14 dark:text-[#f4f6fb]",
        gold:
          "border-[#0b1933]/30 bg-[#0b1933]/10 text-[#0b1933] dark:border-[#f1f4f9]/35 dark:bg-[#f1f4f9]/14 dark:text-[#f4f6fb]",
        secondary:
          "border-border/70 bg-secondary text-secondary-foreground",
        outline:
          "border-border bg-white/75 text-foreground/85 dark:border-white/[0.13] dark:bg-white/[0.04] dark:text-[#d6e0f0]",
        success:
          "border-emerald-600/30 bg-emerald-500/12 text-emerald-800 dark:border-emerald-400/35 dark:bg-emerald-400/14 dark:text-emerald-200",
        info:
          "border-slate-500/35 bg-[#1b3563]/10 text-[#0f2447] dark:border-[#b8cbe8]/35 dark:bg-[#5e80b4]/18 dark:text-[#e6eefb]",
        warning:
          "border-amber-600/35 bg-amber-500/14 text-amber-900 dark:border-amber-300/35 dark:bg-amber-400/14 dark:text-amber-200",
        danger:
          "border-rose-600/30 bg-rose-500/12 text-rose-800 dark:border-rose-400/35 dark:bg-rose-400/14 dark:text-rose-200",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
