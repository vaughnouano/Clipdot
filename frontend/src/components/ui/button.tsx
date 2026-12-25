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
          "bg-[#494949] text-[#FFFDF6] border border-[#3d3d3d] shadow-[inset_0_1px_0_rgba(255,253,246,0.16),0_1px_2px_rgba(45,42,35,0.18),0_6px_14px_-6px_rgba(45,42,35,0.28)] hover:bg-[#3c3c3c]",
        secondary:
          "bg-[#ECE8D9]/85 text-[#494949] border border-[#494949]/12 shadow-[inset_0_1px_0_rgba(255,253,246,0.75),0_1px_2px_rgba(73,68,56,0.06)] hover:bg-[#ECE8D9]",
        outline:
          "bg-[#FFFDF6]/75 text-[#494949] border border-[#494949]/14 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_1px_2px_rgba(73,68,56,0.05)] hover:bg-[#FFFDF6] hover:border-[#494949]/24",
        ghost: "text-[#494949]/75 hover:text-[#494949] hover:bg-[#ECE8D9]/70",
        destructive:
          "bg-[#9F3A38] text-[#FFFDF6] border border-[#8A302E] shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_1px_2px_rgba(120,30,30,0.2)] hover:bg-[#8A302E]",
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
