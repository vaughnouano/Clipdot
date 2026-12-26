import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-xs font-medium tracking-tight transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none active:translate-y-[0.5px]",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground border border-primary/80 shadow-[inset_0_1px_0_rgba(255,253,246,0.16),0_1px_2px_rgba(45,42,35,0.18),0_6px_14px_-6px_rgba(45,42,35,0.28)] hover:opacity-92",
        secondary:
          "bg-secondary/90 text-secondary-foreground border border-border shadow-[0_1px_2px_rgba(0,0,0,0.06)] hover:bg-secondary",
        outline:
          "bg-card/75 text-foreground border border-border backdrop-blur-md shadow-[0_1px_2px_rgba(0,0,0,0.05)] hover:bg-card hover:border-foreground/25",
        ghost: "text-foreground/72 hover:text-foreground hover:bg-secondary/75",
        destructive:
          "bg-destructive text-destructive-foreground border border-destructive/80 shadow-[0_1px_2px_rgba(120,30,30,0.2)] hover:opacity-90",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 rounded-lg px-3 text-[11px]",
        lg: "h-11 rounded-xl px-5 text-xs font-semibold",
        icon: "h-8 w-8 rounded-lg",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
