// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));

vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

vi.mock("@/lib/use-sync-refresh", () => ({
  useOnSyncComplete: () => undefined,
}));

type StoreModule = typeof import("@/lib/use-shared-projects");

/** A fresh module instance per test: the store keeps module-level state. */
async function freshStore(): Promise<StoreModule> {
  vi.resetModules();
  return await import("@/lib/use-shared-projects");
}

beforeEach(() => {
  apiMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useSharedProjects loading state", () => {
  it("reports unresolved until the shared-project list has loaded", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/collaboration/status") return { enabled: false };
      if (path === "/api/shared-projects") {
        return {
          projectIds: ["p1"],
          collaboratorProjectIds: ["p1"],
          pendingProjects: [],
          roles: [{ projectId: "p1", role: "editor" }],
        };
      }
      return null;
    });
    const store = await freshStore();
    const { result, unmount } = renderHook(() => store.useSharedProjects());

    expect(result.current.loaded).toBe(false);
    expect(result.current.sharedProjectIds.size).toBe(0);
    expect(result.current.collaboratorProjectIds.size).toBe(0);

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.roles.get("p1")).toBe("editor");
    expect(result.current.collaboratorProjectIds.has("p1")).toBe(true);
    unmount();
  });

  it("stays unresolved when the first shared-project fetch fails", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/collaboration/status") return { enabled: false };
      throw new Error("offline");
    });
    const store = await freshStore();
    const { result, unmount } = renderHook(() => store.useSharedProjects());

    await waitFor(() => expect(apiMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(result.current.loaded).toBe(false);
    expect(result.current.sharedProjectIds.size).toBe(0);
    unmount();
  });

  it("keeps previous roles and shared ids when a later refresh fails", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/collaboration/status") return { enabled: false };
      if (path === "/api/shared-projects") {
        return {
          projectIds: ["p1"],
          collaboratorProjectIds: ["p1"],
          pendingProjects: [],
          roles: [{ projectId: "p1", role: "viewer" }],
        };
      }
      return null;
    });
    const store = await freshStore();
    const { result, unmount } = renderHook(() => store.useSharedProjects());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    unmount();

    // A later refresh fails: nothing may be wiped, or owner actions would
    // reopen for viewers on a transient failure.
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/collaboration/status") return { enabled: false };
      throw new Error("offline");
    });
    await store.refreshSharedProjects();

    const { result: after, unmount: unmountAfter } = renderHook(() => store.useSharedProjects());
    expect(after.current.loaded).toBe(true);
    expect(after.current.roles.get("p1")).toBe("viewer");
    expect(after.current.sharedProjectIds.has("p1")).toBe(true);
    expect(after.current.collaboratorProjectIds.has("p1")).toBe(true);
    unmountAfter();
  });
});
