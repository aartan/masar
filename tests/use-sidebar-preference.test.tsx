// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MasarDesktopBridge } from "@/lib/desktop-bridge";
import { useSidebarPreference } from "@/lib/use-sidebar-preference";

const STORAGE_KEY = "masar:sidebar";

function setBridge(railCollapsed: boolean) {
  window.masarDesktop = {
    initialSidebarState: { collapsedProjects: [], collapsedFolders: [], railCollapsed },
    setSidebarState: vi.fn().mockResolvedValue(undefined),
  } as unknown as MasarDesktopBridge;
  return window.masarDesktop;
}

beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  delete window.masarDesktop;
});

describe("useSidebarPreference", () => {
  it("defaults to expanded without any stored value", () => {
    const { result } = renderHook(() => useSidebarPreference());

    expect(result.current.collapsed).toBe(false);
  });

  it("restores the rail mode from localStorage", () => {
    window.localStorage.setItem(STORAGE_KEY, "collapsed");
    const { result } = renderHook(() => useSidebarPreference());

    expect(result.current.collapsed).toBe(true);
  });

  it("reads the legacy hidden-state format", () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode: "collapsed" }));
    const { result } = renderHook(() => useSidebarPreference());

    expect(result.current.collapsed).toBe(true);
  });

  it("restores the rail mode from the desktop bridge", () => {
    setBridge(true);
    const { result } = renderHook(() => useSidebarPreference());

    expect(result.current.collapsed).toBe(true);
  });

  it("prefers the desktop bridge over localStorage", () => {
    window.localStorage.setItem(STORAGE_KEY, "collapsed");
    setBridge(false);
    const { result } = renderHook(() => useSidebarPreference());

    expect(result.current.collapsed).toBe(false);
  });

  it("forwards rail changes to the desktop bridge", async () => {
    const bridge = setBridge(false);
    const { result } = renderHook(() => useSidebarPreference());

    act(() => {
      result.current.toggleCollapsed();
    });

    expect(result.current.collapsed).toBe(true);
    expect(bridge.setSidebarState).toHaveBeenCalledWith({ railCollapsed: true });
  });
});
