import * as React from "react";
import { cn } from "@/lib/utils";

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, type = "text", ...props }, ref) => (
  <input
    ref={ref}
    type={type}
    className={cn(
      "flex h-9.5 w-full rounded-xl border border-input bg-white/90 px-3.5 py-1.5 text-sm text-foreground shadow-2xs transition-all duration-150 placeholder:text-muted-foreground/65 hover:border-[#0b1933]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933]/25 focus-visible:border-[#0b1933] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-[#060e1d]/90 dark:shadow-[inset_0_1px_2px_rgba(2,6,15,0.55)] dark:hover:border-[#e8eef8]/35 dark:focus-visible:ring-[#f1f4f9]/30 dark:focus-visible:border-[#f1f4f9]",
      className,
    )}
    {...props}
  />
));
Input.displayName = "Input";
