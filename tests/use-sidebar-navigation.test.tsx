// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MasarDesktopBridge } from "@/lib/desktop-bridge";

const PROJECTS_KEY = "masar:sidebar-collapsed-projects";
const FOLDERS_KEY = "masar:sidebar-collapsed-folders";

function readStorage(key: string): Set<string> {
  const raw = window.localStorage.getItem(key);
  return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
}

function setBridge(initialSidebarState: MasarDesktopBridge["initialSidebarState"]) {
  window.masarDesktop = {
    initialSidebarState,
    setSidebarState: vi.fn().mockResolvedValue(undefined),
  } as unknown as MasarDesktopBridge;
  return window.masarDesktop;
}

// The hook keeps a module-level store, so every test gets a fresh module.
beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  delete window.masarDesktop;
});

describe("useSidebarCollapsedProjects", () => {
  it("restores collapsed projects from localStorage", async () => {
    window.localStorage.setItem(PROJECTS_KEY, JSON.stringify(["a", "b"]));
    const { useSidebarCollapsedProjects } = await import("@/lib/use-sidebar-navigation");

    const { result } = renderHook(() => useSidebarCollapsedProjects());

    expect(result.current[0]).toEqual(new Set(["a", "b"]));
  });

  it("persists every change and removes the key when the set empties", async () => {
    const { useSidebarCollapsedProjects } = await import("@/lib/use-sidebar-navigation");
    const { result } = renderHook(() => useSidebarCollapsedProjects());

    act(() => {
      result.current[1]((current) => new Set(current).add("a"));
    });
    expect(readStorage(PROJECTS_KEY)).toEqual(new Set(["a"]));

    act(() => {
      result.current[1](new Set());
    });
    expect(window.localStorage.getItem(PROJECTS_KEY)).toBeNull();
  });

  it("ignores malformed stored values", async () => {
    window.localStorage.setItem(PROJECTS_KEY, "not json");
    const { useSidebarCollapsedProjects } = await import("@/lib/use-sidebar-navigation");

    const { result } = renderHook(() => useSidebarCollapsedProjects());

    expect(result.current[0]).toEqual(new Set());
  });

  it("shares state between instances so the sidebar and nav sheet never drift apart", async () => {
    const { useSidebarCollapsedProjects } = await import("@/lib/use-sidebar-navigation");
    const first = renderHook(() => useSidebarCollapsedProjects());
    const second = renderHook(() => useSidebarCollapsedProjects());

    act(() => {
      first.result.current[1](new Set(["a"]));
    });

    expect(second.result.current[0]).toEqual(new Set(["a"]));
  });

  it("restores collapsed projects from the desktop bridge instead of localStorage", async () => {
    setBridge({ collapsedProjects: ["a", "b"], collapsedFolders: [], railCollapsed: false });
    const { useSidebarCollapsedProjects } = await import("@/lib/use-sidebar-navigation");

    const { result } = renderHook(() => useSidebarCollapsedProjects());

    expect(result.current[0]).toEqual(new Set(["a", "b"]));
  });

  it("forwards every change to the desktop bridge", async () => {
    const bridge = setBridge({ collapsedProjects: [], collapsedFolders: [], railCollapsed: false });
    const { useSidebarCollapsedProjects } = await import("@/lib/use-sidebar-navigation");
    const { result } = renderHook(() => useSidebarCollapsedProjects());

    act(() => {
      result.current[1](new Set(["a"]));
    });

    expect(bridge.setSidebarState).toHaveBeenCalledWith({ collapsedProjects: ["a"] });
  });
});

describe("useSidebarCollapsedFolders", () => {
  it("restores collapsed folders from localStorage", async () => {
    window.localStorage.setItem(FOLDERS_KEY, JSON.stringify(["f1"]));
    const { useSidebarCollapsedFolders } = await import("@/lib/use-sidebar-navigation");

    const { result } = renderHook(() => useSidebarCollapsedFolders());

    expect(result.current[0]).toEqual(new Set(["f1"]));
  });

  it("restores collapsed folders from the desktop bridge", async () => {
    setBridge({ collapsedProjects: [], collapsedFolders: ["f1", "f2"], railCollapsed: true });
    const { useSidebarCollapsedFolders } = await import("@/lib/use-sidebar-navigation");

    const { result } = renderHook(() => useSidebarCollapsedFolders());

    expect(result.current[0]).toEqual(new Set(["f1", "f2"]));
  });

  it("forwards every change to the desktop bridge", async () => {
    const bridge = setBridge({ collapsedProjects: [], collapsedFolders: [], railCollapsed: false });
    const { useSidebarCollapsedFolders } = await import("@/lib/use-sidebar-navigation");
    const { result } = renderHook(() => useSidebarCollapsedFolders());

    act(() => {
      result.current[1]((current) => new Set(current).add("f1"));
    });

    expect(bridge.setSidebarState).toHaveBeenCalledWith({ collapsedFolders: ["f1"] });
  });
});
