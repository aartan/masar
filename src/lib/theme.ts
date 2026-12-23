import type { ThemePreference } from "@/lib/desktop-bridge";

export type Theme = ThemePreference;

/** Resolves a stored theme preference against the system setting. */
export function resolveTheme(theme: Theme, systemDark: boolean): "light" | "dark" {
  return theme === "system" ? (systemDark ? "dark" : "light") : theme;
}
