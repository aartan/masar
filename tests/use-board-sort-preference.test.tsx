// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MasarDesktopBridge } from "@/lib/desktop-bridge";
import { useBoardSortPreference } from "@/lib/use-board-sort-preference";

const STORAGE_KEY = "masar:board-sorts";
const BOARD_ID = "board-1";

function setBridge(
  initialBoardSorts: Record<string, { sort: string; sortDirection: string }> = {},
) {
  window.masarDesktop = {
    initialBoardSorts,
    setBoardSort: vi.fn().mockResolvedValue(undefined),
  } as unknown as MasarDesktopBridge;
  return window.masarDesktop;
}

beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  delete window.masarDesktop;
});

describe("useBoardSortPreference", () => {
  it("defaults to manual ascending order without any stored value", () => {
    const { result } = renderHook(() => useBoardSortPreference(BOARD_ID));

    expect(result.current[0]).toEqual({ sort: "manual", sortDirection: "asc" });
  });

  it("restores the board's preference from localStorage", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ [BOARD_ID]: { sort: "due", sortDirection: "desc" } }),
    );
    const { result } = renderHook(() => useBoardSortPreference(BOARD_ID));

    expect(result.current[0]).toEqual({ sort: "due", sortDirection: "desc" });
  });

  it("keeps each board's preference separate", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        "board-a": { sort: "priority", sortDirection: "asc" },
        "board-b": { sort: "effort", sortDirection: "desc" },
      }),
    );
    const first = renderHook(() => useBoardSortPreference("board-a"));
    const second = renderHook(() => useBoardSortPreference("board-b"));

    expect(first.result.current[0]).toEqual({ sort: "priority", sortDirection: "asc" });
    expect(second.result.current[0]).toEqual({ sort: "effort", sortDirection: "desc" });
  });

  it("prefers the desktop bridge over localStorage", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ [BOARD_ID]: { sort: "due", sortDirection: "desc" } }),
    );
    setBridge({ [BOARD_ID]: { sort: "newest", sortDirection: "desc" } });
    const { result } = renderHook(() => useBoardSortPreference(BOARD_ID));

    expect(result.current[0]).toEqual({ sort: "newest", sortDirection: "desc" });
  });

  it("ignores a malformed stored sort", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ [BOARD_ID]: { sort: "bogus", sortDirection: "asc" } }),
    );
    const { result } = renderHook(() => useBoardSortPreference(BOARD_ID));

    expect(result.current[0]).toEqual({ sort: "manual", sortDirection: "asc" });
  });

  it("falls back to the sort's default direction when the direction is missing", () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ [BOARD_ID]: { sort: "newest" } }));
    const { result } = renderHook(() => useBoardSortPreference(BOARD_ID));

    expect(result.current[0]).toEqual({ sort: "newest", sortDirection: "desc" });
  });

  it("returns the latest desktop preference when the board view remounts", () => {
    setBridge({ [BOARD_ID]: { sort: "due", sortDirection: "asc" } });
    const first = renderHook(() => useBoardSortPreference(BOARD_ID));

    act(() => {
      first.result.current[1]({ sort: "manual", sortDirection: "asc" });
    });
    first.unmount();

    const second = renderHook(() => useBoardSortPreference(BOARD_ID));
    expect(second.result.current[0]).toEqual({ sort: "manual", sortDirection: "asc" });
  });

  it("keeps the last of rapid desktop changes across remounts", () => {
    setBridge({ [BOARD_ID]: { sort: "manual", sortDirection: "asc" } });
    const first = renderHook(() => useBoardSortPreference(BOARD_ID));

    act(() => {
      first.result.current[1]({ sort: "priority", sortDirection: "asc" });
      first.result.current[1]({ sort: "effort", sortDirection: "desc" });
      first.result.current[1]({ sort: "newest", sortDirection: "desc" });
    });
    first.unmount();

    const second = renderHook(() => useBoardSortPreference(BOARD_ID));
    expect(second.result.current[0]).toEqual({ sort: "newest", sortDirection: "desc" });
  });

  it("persists updates to localStorage and forwards them to the desktop bridge", () => {
    const bridge = setBridge();
    const { result } = renderHook(() => useBoardSortPreference(BOARD_ID));

    act(() => {
      result.current[1]({ sort: "effort", sortDirection: "asc" });
    });

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<
      string,
      unknown
    >;
    expect(stored[BOARD_ID]).toEqual({ sort: "effort", sortDirection: "asc" });
    expect(bridge.setBoardSort).toHaveBeenCalledWith(BOARD_ID, {
      sort: "effort",
      sortDirection: "asc",
    });
  });
});
