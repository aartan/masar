// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useProjectAccess } from "@/lib/use-project-access";

const { apiMock, useSharedProjectsMock, useWorkspaceMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  useSharedProjectsMock: vi.fn(),
  useWorkspaceMock: vi.fn(),
}));

vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

vi.mock("@/lib/use-sync-refresh", () => ({
  useOnSyncComplete: () => undefined,
}));

vi.mock("@/lib/use-shared-projects", () => ({
  useSharedProjects: (...args: unknown[]) => useSharedProjectsMock(...args),
}));

vi.mock("@/components/layout/workspace-provider", () => ({
  useWorkspace: (...args: unknown[]) => useWorkspaceMock(...args),
}));

let store: { sharedProjectIds: Set<string>; roles: Map<string, string> };
let projects: Array<{ id: string; archived: boolean }>;
let syncStatus: { phase: string; revokedProjectIds: string[] };
let statusListeners: Array<(status: unknown) => void>;

beforeEach(() => {
  apiMock.mockReset();
  useSharedProjectsMock.mockReset();
  useWorkspaceMock.mockReset();
  store = { sharedProjectIds: new Set<string>(), roles: new Map<string, string>() };
  projects = [{ id: "p1", archived: false }];
  syncStatus = { phase: "idle", revokedProjectIds: [] };
  statusListeners = [];
  useSharedProjectsMock.mockImplementation(() => ({
    sharedProjectIds: store.sharedProjectIds,
    roles: store.roles,
  }));
  useWorkspaceMock.mockImplementation(() => ({ projects, boards: [] }));
  (window as unknown as { masarDesktop?: unknown }).masarDesktop = {
    // Status is broadcast-driven: each sync cycle pushes a fresh status
    // object. The snapshot path never resolves so stale mount-time copies
    // cannot overwrite a later broadcast.
    getSyncStatus: vi.fn(() => new Promise(() => undefined)),
    onSyncStatus: vi.fn((listener: (status: unknown) => void) => {
      statusListeners.push(listener);
      return () => undefined;
    }),
  };
});

afterEach(() => {
  delete (window as unknown as { masarDesktop?: unknown }).masarDesktop;
  vi.restoreAllMocks();
});

/** Simulate the next completed sync cycle broadcasting a fresh status. */
function broadcastStatus() {
  act(() => {
    for (const listener of statusListeners) listener(syncStatus);
  });
}

describe("useProjectAccess", () => {
  it("grants edit access to an unshared project once the role endpoint resolves", async () => {
    apiMock.mockResolvedValue({ role: null, resolved: true });
    const { result } = renderHook(() => useProjectAccess("p1"));

    // Unknown permission state gates read-only until the lookup settles.
    expect(result.current.readOnly).toBe(true);
    expect(result.current.canManage).toBe(false);

    await waitFor(() => expect(result.current.resolved).toBe(true));
    expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/role");
    expect(result.current.readOnly).toBe(false);
    expect(result.current.reason).toBe(null);
    expect(result.current.canComment).toBe(true);
    expect(result.current.canManage).toBe(true);
    expect(result.current.isViewer).toBe(false);
  });

  it("announces assignment directory hydration when a shared role resolves", async () => {
    apiMock.mockResolvedValue({ role: "owner", resolved: true });
    const listener = vi.fn();
    window.addEventListener("masar:assignees-changed", listener);
    try {
      const { result } = renderHook(() => useProjectAccess("p1"));

      await waitFor(() => expect(result.current.resolved).toBe(true));
      expect(listener).toHaveBeenCalledTimes(1);
      expect((listener.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ projectId: "p1" });
    } finally {
      window.removeEventListener("masar:assignees-changed", listener);
    }
  });

  it("does not announce a directory change when an unshared role resolves", async () => {
    apiMock.mockResolvedValue({ role: null, resolved: true });
    const listener = vi.fn();
    window.addEventListener("masar:assignees-changed", listener);
    try {
      const { result } = renderHook(() => useProjectAccess("p1"));

      await waitFor(() => expect(result.current.resolved).toBe(true));
      expect(listener).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("masar:assignees-changed", listener);
    }
  });

  it("gates a shared project read-only while its store role is still loading", () => {
    store.sharedProjectIds.add("p1");
    const { result } = renderHook(() => useProjectAccess("p1"));

    expect(result.current.readOnly).toBe(true);
    expect(result.current.reason).toBe("unknown");
    // An unresolved shared project never implicitly grants owner permissions.
    expect(result.current.canManage).toBe(false);
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("keeps a viewer read-only but allows comments", () => {
    store.sharedProjectIds.add("p1");
    store.roles.set("p1", "viewer");
    const { result } = renderHook(() => useProjectAccess("p1"));

    expect(result.current.readOnly).toBe(true);
    expect(result.current.reason).toBe("viewer");
    expect(result.current.canComment).toBe(true);
    expect(result.current.canManage).toBe(false);
    expect(result.current.isViewer).toBe(true);
  });

  it("lets an editor edit but never manage", () => {
    store.sharedProjectIds.add("p1");
    store.roles.set("p1", "editor");
    const { result } = renderHook(() => useProjectAccess("p1"));

    expect(result.current.readOnly).toBe(false);
    expect(result.current.canManage).toBe(false);
    expect(result.current.isViewer).toBe(false);
  });

  it("keeps archived projects read-only and comment-free", async () => {
    apiMock.mockResolvedValue({ role: null, resolved: true });
    projects[0]!.archived = true;
    const { result } = renderHook(() => useProjectAccess("p1"));

    await waitFor(() => expect(result.current.resolved).toBe(true));
    expect(result.current.readOnly).toBe(true);
    expect(result.current.reason).toBe("archived");
    expect(result.current.canComment).toBe(false);
    // The archived rule is local and distinct from the premium role.
    expect(result.current.archived).toBe(true);
    expect(result.current.role).toBe(null);
  });

  it("freezes a revoked project immediately", () => {
    syncStatus = { phase: "idle", revokedProjectIds: ["p1"] };
    store.sharedProjectIds.add("p1");
    store.roles.set("p1", "editor");
    const { result } = renderHook(() => useProjectAccess("p1"));
    broadcastStatus();

    expect(result.current.revoked).toBe(true);
    expect(result.current.readOnly).toBe(true);
    expect(result.current.reason).toBe("revoked");
    expect(result.current.canComment).toBe(false);
  });

  it("keeps revocation effective across a later sync cycle via the session latch", async () => {
    store.sharedProjectIds.add("p1");
    store.roles.set("p1", "editor");
    const { result } = renderHook(() => useProjectAccess("p1"));
    expect(result.current.readOnly).toBe(false);

    // The revocation lands with a completed sync cycle.
    syncStatus = { phase: "idle", revokedProjectIds: ["p1"] };
    broadcastStatus();
    expect(result.current.readOnly).toBe(true);
    expect(result.current.reason).toBe("revoked");

    // A later cycle carries no revocations and the store replaces its sets
    // without the membership (as refreshSharedProjects does). The project
    // must not flip back to the "unshared local project" fallback.
    apiMock.mockResolvedValue({ role: null, resolved: true });
    syncStatus = { phase: "idle", revokedProjectIds: [] };
    store.sharedProjectIds = new Set<string>();
    store.roles = new Map<string, string>();
    broadcastStatus();

    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/role"));
    expect(result.current.revoked).toBe(false);
    expect(result.current.readOnly).toBe(true);
    expect(result.current.canManage).toBe(false);
    expect(result.current.isViewer).toBe(false);
  });
});
