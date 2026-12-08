"use client";

import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { Check } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

export const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      "peer h-4 w-4 shrink-0 rounded-[5px] border border-input bg-white/85 dark:bg-[#071124] shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933] dark:focus-visible:ring-[#f1f4f9] disabled:cursor-not-allowed disabled:opacity-45 data-[state=checked]:border-[#0b1933] data-[state=checked]:bg-[#0b1933] data-[state=checked]:text-[#f6f8fc] dark:data-[state=checked]:border-[#f1f4f9] dark:data-[state=checked]:bg-[#f1f4f9] dark:data-[state=checked]:text-[#071124] cursor-pointer",
      className,
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator className="flex items-center justify-center text-current">
      <Check className="h-3 w-3 stroke-[3]" />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
));
Checkbox.displayName = "Checkbox";
