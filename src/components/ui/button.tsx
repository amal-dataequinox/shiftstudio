import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-medium tracking-[-0.01em] transition-all duration-150 disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b1933]/60 dark:focus-visible:ring-[#f1f4f9]/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-[0.985]",
  {
    variants: {
      variant: {
        default: "btn-mint font-semibold",
        mint: "btn-mint font-semibold",
        gold: "btn-mint font-semibold",
        chip: "btn-chip-dark font-medium",
        destructive:
          "bg-destructive text-destructive-foreground shadow-sm hover:brightness-110",
        outline:
          "border border-border bg-white/80 text-foreground shadow-xs hover:border-[#0b1933]/45 hover:bg-white dark:border-white/[0.14] dark:bg-white/[0.045] dark:text-[#eff3fa] dark:backdrop-blur-md dark:hover:border-[#f1f4f9]/45 dark:hover:bg-[#f1f4f9]/[0.1]",
        secondary:
          "border border-border/70 bg-secondary text-secondary-foreground hover:bg-accent dark:border-[#dce4f2]/20",
        ghost:
          "text-foreground/80 hover:bg-accent hover:text-foreground",
        link: "text-[#0b1933] dark:text-[#f1f4f9] underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9.5 px-5 py-2",
        sm: "h-8.5 px-4 text-xs",
        lg: "h-11 px-6 text-sm",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, type = "button", ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : type}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";
