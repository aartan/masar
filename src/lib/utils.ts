import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      // Custom type-scale tokens (globals.css `@theme`): without this,
      // tailwind-merge mistakes `text-body`/`text-2xs` for text colours and
      // drops `text-<colour>` classes like `text-primary-foreground`
      // (primary buttons rendered dark-on-green at 1.8:1).
      "font-size": [{ text: ["2xs", "body"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function initials(name: string | null): string {
  if (!name?.trim()) return "?";
  const parts = name.trim().split(/\s+/);
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase() || "?";
}
