import { ArrowUpRight, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export function StatCard({
  label,
  value,
  icon: Icon,
  hint,
  tone = "default",
  href,
}: {
  label: string;
  value: string | number;
  icon: LucideIcon;
  hint?: string;
  tone?: "default" | "success" | "warning" | "danger" | "info" | "gold" | "mint";
  href?: string;
}) {
  const isMint = tone === "mint" || tone === "gold";

  const glow: Record<string, string> = {
    default: "from-white/10 via-transparent to-transparent",
    mint: "from-[#dce6f7]/45 via-[#365a96]/15 to-transparent",
    gold: "from-[#dce6f7]/45 via-[#365a96]/15 to-transparent",
    success: "from-emerald-400/30 via-emerald-500/10 to-transparent",
    warning: "from-amber-400/30 via-amber-500/10 to-transparent",
    danger: "from-rose-400/30 via-rose-500/10 to-transparent",
    info: "from-[#9fb6da]/35 via-[#2c4e8a]/12 to-transparent",
  };

  const iconStyle: Record<string, string> = {
    default: "bg-[#08142b]/92 text-[#dce4f2] ring-white/16",
    mint: "bg-[#08142b]/95 text-[#f4f6fb] ring-[#f1f4f9]/40",
    gold: "bg-[#08142b]/95 text-[#f4f6fb] ring-[#f1f4f9]/40",
    success: "bg-[#08142b]/95 text-emerald-300 ring-emerald-400/35",
    warning: "bg-[#08142b]/95 text-amber-300 ring-amber-400/35",
    danger: "bg-[#08142b]/95 text-rose-300 ring-rose-400/35",
    info: "bg-[#08142b]/95 text-[#c7d6ee] ring-[#b8cbe8]/35",
  };

  const inner = (
    <div
      className={cn(
        "bento-hover group relative overflow-hidden rounded-[24px] p-5",
        isMint ? "bento-aurora-soft" : "bento-glass",
      )}
    >
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-gradient-to-br blur-2xl opacity-85 transition-opacity group-hover:opacity-100",
          glow[tone],
        )}
      />

      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-2">
          <p className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground">
            {label}
          </p>
          <p className="font-display text-[2rem] md:text-[2.2rem] font-medium leading-none tracking-[-0.035em] tabular-nums text-foreground">
            {value}
          </p>
        </div>
        <div
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-full ring-1 shadow-md transition-transform duration-200 group-hover:scale-105",
            iconStyle[tone],
          )}
        >
          <Icon className="h-[17px] w-[17px]" />
        </div>
      </div>

      {(hint || href) && (
        <div className="relative mt-4 flex items-center justify-between gap-2 border-t border-border/60 pt-3">
          <p className="truncate text-[11.5px] text-muted-foreground">
            {hint ?? "View details"}
          </p>
          {href && (
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/75 transition-all duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#0b1933] dark:group-hover:text-[#f4f6fb]" />
          )}
        </div>
      )}
    </div>
  );

  if (href) {
    return (
      <Link
        href={href}
        className="block rounded-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933] dark:focus-visible:ring-[#f1f4f9] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {inner}
      </Link>
    );
  }
  return inner;
}
