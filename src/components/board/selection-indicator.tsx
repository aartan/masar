"use client";

import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

/** Non-interactive checkbox visual; the enclosing card/row owns the checkbox semantics. */
export function SelectionIndicator({
  checked,
  className,
}: {
  checked: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-[5px] border transition-colors",
        checked
          ? "border-primary bg-primary text-primary-foreground"
          : "border-input bg-card text-transparent",
        className,
      )}
    >
      <Check className="size-3" strokeWidth={2.6} />
    </span>
  );
}
