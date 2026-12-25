import * as React from "react";
import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "surface-well flex h-10 w-full rounded-xl px-3.5 py-2 text-xs text-[#494949] placeholder:text-[#494949]/40 transition-all focus-visible:outline-none focus-visible:border-[#494949]/35 focus-visible:bg-[#FFFDF6] focus-visible:ring-2 focus-visible:ring-[#494949]/12 disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        ref={ref}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export { Input };
