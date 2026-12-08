import type { ReactNode } from "react";

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0 space-y-1.5">
        {eyebrow && (
          <p className="inline-flex items-center gap-2 rounded-full border border-[#0b1933]/20 bg-[#0b1933]/[0.06] dark:border-[#f1f4f9]/25 dark:bg-[#f1f4f9]/[0.075] px-3 py-1 text-[10px] font-medium uppercase tracking-[0.16em] text-[#0b1933] dark:text-[#eef2f8]">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-[#0b1933] dark:bg-[#f4f6fb] dark:shadow-[0_0_8px_rgba(244,246,251,0.9)]"
            />
            {eyebrow}
          </p>
        )}
        <h1 className="font-display text-[1.9rem] md:text-[2.25rem] font-medium leading-[1.08] tracking-[-0.032em] text-foreground">
          {title}
        </h1>
        {description && (
          <p className="text-[13px] text-muted-foreground leading-relaxed max-w-2xl">
            {description}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0 lg:pb-0.5">
          {actions}
        </div>
      )}
    </div>
  );
}
