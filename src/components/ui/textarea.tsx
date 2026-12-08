import * as React from "react";
import { cn } from "@/lib/utils";

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      "flex min-h-[82px] w-full rounded-xl border border-input bg-white/90 px-3.5 py-2.5 text-sm text-foreground shadow-2xs transition-all duration-150 placeholder:text-muted-foreground/65 hover:border-[#0b1933]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933]/25 focus-visible:border-[#0b1933] disabled:cursor-not-allowed disabled:opacity-45 resize-y dark:bg-[#060e1d]/90 dark:shadow-[inset_0_1px_2px_rgba(2,6,15,0.55)] dark:hover:border-[#e8eef8]/35 dark:focus-visible:ring-[#f1f4f9]/30 dark:focus-visible:border-[#f1f4f9]",
      className,
    )}
    {...props}
  />
));
Textarea.displayName = "Textarea";
