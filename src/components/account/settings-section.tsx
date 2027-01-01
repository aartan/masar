import * as React from "react";

import { cn } from "@/lib/utils";

interface SettingsSectionProps extends Omit<React.ComponentProps<"section">, "title"> {
  title: string;
  description?: string;
  surfaceClassName?: string;
  children: React.ReactNode;
}

/**
 * Shared page rhythm for account settings: headings sit outside a single flat
 * surface, so related settings read as one section rather than nested cards.
 */
export function SettingsSection({
  title,
  description,
  surfaceClassName,
  children,
  className,
  ...props
}: SettingsSectionProps) {
  const titleId = React.useId();

  return (
    <section aria-labelledby={titleId} className={cn("scroll-mt-8", className)} {...props}>
      <div className="mb-3">
        <h2
          id={titleId}
          className="text-base leading-snug font-semibold tracking-[-0.02em] text-foreground"
        >
          {title}
        </h2>
        {description && (
          <p className="mt-1 max-w-2xl text-body leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <div
        className={cn(
          "overflow-hidden rounded-xl border border-border/80 bg-card shadow-soft",
          surfaceClassName,
        )}
      >
        {children}
      </div>
    </section>
  );
}
