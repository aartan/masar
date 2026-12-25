import * as React from "react";

import { TASK_SORTS, type TaskSort } from "@/lib/constants";
import type { BoardSortPreference } from "@/lib/desktop-bridge";
import { DEFAULT_SORT_DIRECTION } from "@/lib/task-utils";

/**
 * Per-board task sort preference (option + direction), persisted across app
 * restarts. On desktop the preference lives in Electron's userData through the
 * preload bridge because the app launches on a random port and localStorage
 * does not survive a restart; the web app falls back to localStorage. Only the
 * sort selection is a preference — the other board filters stay ephemeral.
 */

const STORAGE_KEY = "masar:board-sorts";

const DEFAULT_PREFERENCE: BoardSortPreference = { sort: "manual", sortDirection: "asc" };

function parsePreference(value: unknown): BoardSortPreference | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.sort !== "string" || !TASK_SORTS.includes(record.sort as TaskSort)) {
    return null;
  }
  const sort = record.sort as TaskSort;
  const sortDirection =
    record.sortDirection === "asc" || record.sortDirection === "desc"
      ? record.sortDirection
      : DEFAULT_SORT_DIRECTION[sort];
  return { sort, sortDirection };
}

function readStoredMap(): Record<string, unknown> | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readPreference(boardId: string): BoardSortPreference {
  if (typeof window === "undefined") return DEFAULT_PREFERENCE;
  try {
    const bridge = window.masarDesktop;
    if (bridge) {
      return parsePreference(bridge.initialBoardSorts?.[boardId]) ?? DEFAULT_PREFERENCE;
    }
    const map = readStoredMap();
    return (map ? parsePreference(map[boardId]) : null) ?? DEFAULT_PREFERENCE;
  } catch {
    return DEFAULT_PREFERENCE;
  }
}

function writePreference(boardId: string, preference: BoardSortPreference) {
  try {
    const next = readStoredMap() ?? {};
    next[boardId] = preference;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* localStorage can be unavailable in restricted contexts. */
  }
  const bridge = window.masarDesktop;
  if (bridge) {
    void bridge.setBoardSort(boardId, preference).catch(() => undefined);
  }
}

/**
 * Per-board sort preference with a setter. Updates are persisted
 * synchronously, so a fast reload or app quit can never lose the latest
 * change; the initial value is read once from the bridge or localStorage.
 */
export function useBoardSortPreference(boardId: string) {
  const [preference, setPreferenceState] = React.useState<BoardSortPreference>(() =>
    readPreference(boardId),
  );

  const setPreference = React.useCallback(
    (next: BoardSortPreference) => {
      writePreference(boardId, next);
      setPreferenceState(next);
    },
    [boardId],
  );

  return [preference, setPreference] as const;
}
