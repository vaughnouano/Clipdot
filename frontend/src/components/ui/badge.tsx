import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium tracking-tight transition-colors",
  {
    variants: {
      variant: {
        default: "bg-[#494949] text-[#FFFDF6] border border-[#3d3d3d]",
        secondary: "micro-pill text-[#494949]/85",
        outline: "border border-[#494949]/15 bg-[#FFFDF6]/70 text-[#494949]/80",
        glass: "glass-media-pill text-[#494949]",
      },
    },
    defaultVariants: {
      variant: "secondary",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
