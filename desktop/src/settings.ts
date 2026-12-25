import { app } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { BoardSortPreference, SidebarState } from "../../src/lib/desktop-bridge";
import { DEFAULT_API_URL, selectApiUrl } from "./api-config";

export type ThemePreference = "light" | "dark" | "system";
const THEMES = new Set<ThemePreference>(["light", "dark", "system"]);

const BOARD_SORTS = new Set(["manual", "due", "priority", "newest", "effort"]);
const SORT_DIRECTIONS = new Set(["asc", "desc"]);

interface RuntimeConfig {
  apiUrl?: unknown;
}

function preferencesFile(): string {
  return path.join(app.getPath("userData"), "masar-desktop.json");
}

function readRawPreferences(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(preferencesFile(), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** UI preferences live in Electron's userData, not the SPA origin's storage. */
export function readThemePreference(): ThemePreference {
  const theme = readRawPreferences().theme;
  return typeof theme === "string" && THEMES.has(theme as ThemePreference)
    ? (theme as ThemePreference)
    : "light";
}

export function writeThemePreference(theme: ThemePreference): void {
  if (!THEMES.has(theme)) throw new Error("Invalid theme preference.");
  const next = { ...readRawPreferences(), theme };
  writeFileSync(preferencesFile(), JSON.stringify(next, null, 2), {
    mode: 0o600,
  });
}

function parseStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

function parseSidebarState(value: unknown): SidebarState {
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    collapsedProjects: parseStringArray(record.collapsedProjects),
    collapsedFolders: parseStringArray(record.collapsedFolders),
    railCollapsed: record.railCollapsed === true,
  };
}

export function readSidebarState(): SidebarState {
  return parseSidebarState(readRawPreferences().sidebar);
}

/**
 * Merge a partial update into the stored sidebar state. Each present field is
 * validated and replaced; absent fields keep their current value. A malformed
 * field is ignored rather than clearing the stored state.
 */
export function writeSidebarState(patch: unknown): void {
  const current = readSidebarState();
  const record =
    patch && typeof patch === "object" && !Array.isArray(patch)
      ? (patch as Record<string, unknown>)
      : {};
  const next: SidebarState = {
    collapsedProjects: Array.isArray(record.collapsedProjects)
      ? parseStringArray(record.collapsedProjects)
      : current.collapsedProjects,
    collapsedFolders: Array.isArray(record.collapsedFolders)
      ? parseStringArray(record.collapsedFolders)
      : current.collapsedFolders,
    railCollapsed:
      typeof record.railCollapsed === "boolean" ? record.railCollapsed : current.railCollapsed,
  };
  const preferences = { ...readRawPreferences(), sidebar: next };
  writeFileSync(preferencesFile(), JSON.stringify(preferences, null, 2), {
    mode: 0o600,
  });
}

function parseBoardSortPreference(value: unknown): BoardSortPreference | null {
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  if (!record) return null;
  if (typeof record.sort !== "string" || !BOARD_SORTS.has(record.sort)) return null;
  if (typeof record.sortDirection !== "string" || !SORT_DIRECTIONS.has(record.sortDirection)) {
    return null;
  }
  return {
    sort: record.sort as BoardSortPreference["sort"],
    sortDirection: record.sortDirection as BoardSortPreference["sortDirection"],
  };
}

/** Per-board sort preferences; malformed entries are dropped, never returned. */
export function readBoardSorts(): Record<string, BoardSortPreference> {
  const value = readRawPreferences().boardSorts;
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const result: Record<string, BoardSortPreference> = {};
  for (const [boardId, entry] of Object.entries(record)) {
    const parsed = parseBoardSortPreference(entry);
    if (parsed) result[boardId] = parsed;
  }
  return result;
}

/**
 * Store one board's sort preference, merging it into the stored map. Invalid
 * board ids or preference values are rejected rather than corrupting it.
 */
export function writeBoardSort(boardId: unknown, preference: unknown): void {
  if (typeof boardId !== "string" || boardId.length === 0 || boardId.length > 120) {
    throw new Error("Invalid board id.");
  }
  const parsed = parseBoardSortPreference(preference);
  if (!parsed) throw new Error("Invalid board sort preference.");
  const boardSorts = { ...readBoardSorts(), [boardId]: parsed };
  const preferences = { ...readRawPreferences(), boardSorts };
  writeFileSync(preferencesFile(), JSON.stringify(preferences, null, 2), {
    mode: 0o600,
  });
}

/**
 * The Premium Sync API address is fixed at build time. Packaged builds ignore
 * MASAR_API_URL so users cannot redirect premium accounts to another server.
 * Development builds may set it to point at a local API.
 */
export function resolveApiUrl(): string {
  let configuredApiUrl: string | null = null;
  if (app.isPackaged) {
    try {
      // The address is packaged inside the app archive by `desktop:prepare`.
      const file = path.join(app.getAppPath(), "desktop", "dist", "api-config.json");
      if (existsSync(file)) {
        const config = JSON.parse(readFileSync(file, "utf8")) as RuntimeConfig;
        if (typeof config.apiUrl === "string" && config.apiUrl.trim()) {
          configuredApiUrl = config.apiUrl;
        }
      }
    } catch {
      /* fall back to the build default */
    }
  }

  return selectApiUrl({
    packaged: app.isPackaged,
    environmentUrl: process.env.MASAR_API_URL,
    configuredUrl: configuredApiUrl,
    defaultUrl: DEFAULT_API_URL,
  });
}
