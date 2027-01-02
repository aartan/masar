"use client";

import * as React from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Shared right-side panel shell for Notes and Whiteboard spaces. One active
 * panel (outline | comments | none) renders in this single fixed slot, so
 * panels can never overlap or fight over z-index. The shell follows the
 * Notes outline panel's visual language — positioning, width, header
 * proportions, typography and the close button.
 *
 * Escape closes the panel when focus sits inside it (buttons, heading
 * links); composers keep their own Escape behaviour for cancelling replies
 * and edits. Editor-level Escape handling (BlockNote, Excalidraw) lives
 * outside the shell and is unaffected.
 */
export function SpaceSidePanel({
  title,
  icon,
  ariaLabel,
  closeLabel,
  open,
  onClose,
  onEscape,
  leading = null,
  trailing = null,
  children,
  className,
}: {
  /** Header title, also used for accessible naming unless overridden. */
  title: string;
  icon: React.ReactNode;
  /** Accessible name for the panel container. */
  ariaLabel: string;
  /** Accessible name for the close button. */
  closeLabel: string;
  open: boolean;
  onClose: () => void;
  /** Escape handler; defaults to closing the panel. */
  onEscape?: () => void;
  /** Optional header control rendered before the icon (e.g. Back in a thread). */
  leading?: React.ReactNode;
  /** Trailing header element, e.g. the comment count. */
  trailing?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  if (!open) return null;

  return (
    <div
      className={cn(
        "space-side-panel absolute inset-y-3 right-3 z-20 flex w-72 max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-2xl border border-border/70 bg-background/95 shadow-float backdrop-blur",
        className,
      )}
      role="complementary"
      aria-label={ariaLabel}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        const target = event.target as HTMLElement | null;
        if (target?.matches?.("textarea, input")) return;
        (onEscape ?? onClose)();
      }}
    >
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        {leading}
        <span className="shrink-0 text-muted-foreground [&>svg]:size-3.5">{icon}</span>
        <span className="min-w-0 truncate text-xs font-medium">{title}</span>
        {trailing}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto size-6"
          aria-label={closeLabel}
          onClick={onClose}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      {children}
    </div>
  );
}
