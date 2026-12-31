// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  refreshMembershipForNotification,
  refreshProjectMembership,
  useMembershipEvents,
} from "@/lib/use-membership-refresh";

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));

vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

vi.mock("@/lib/use-sync-refresh", () => ({
  useOnSyncComplete: () => undefined,
}));

const { sharedIdsMock } = vi.hoisted(() => ({ sharedIdsMock: vi.fn() }));

vi.mock("@/lib/use-shared-projects", () => ({
  currentSharedProjectIds: () => sharedIdsMock(),
  refreshSharedProjects: () => undefined,
}));

let membershipListeners: Array<(event: { projectId: string | null }) => void>;
let profileListeners: Array<(event: { userId: string }) => void>;

beforeEach(() => {
  apiMock.mockReset();
  apiMock.mockResolvedValue({});
  sharedIdsMock.mockReset();
  sharedIdsMock.mockReturnValue([]);
  membershipListeners = [];
  profileListeners = [];
  (window as unknown as { masarDesktop?: unknown }).masarDesktop = {
    onMembershipChanged: vi.fn((listener: (event: { projectId: string | null }) => void) => {
      membershipListeners.push(listener);
      return () => undefined;
    }),
    onProfileChanged: vi.fn((listener: (event: { userId: string }) => void) => {
      profileListeners.push(listener);
      return () => undefined;
    }),
  };
});

afterEach(() => {
  delete (window as unknown as { masarDesktop?: unknown }).masarDesktop;
  vi.restoreAllMocks();
});

describe("membership event propagation", () => {
  it("refreshes the affected project's membership on a realtime event", async () => {
    const { unmount } = renderHook(() => useMembershipEvents());

    act(() => {
      for (const listener of membershipListeners) listener({ projectId: "p1" });
    });

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/members/refresh", {
        method: "POST",
      }),
    );
    unmount();
  });

  it("ignores events without a project id", async () => {
    const { unmount } = renderHook(() => useMembershipEvents());

    act(() => {
      for (const listener of membershipListeners) listener({ projectId: null });
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      apiMock.mock.calls.filter((call) => String(call[0]).includes("members/refresh")),
    ).toHaveLength(0);
    unmount();
  });

  it("refreshes every shared project's directory on a profile_changed event", async () => {
    sharedIdsMock.mockReturnValue(["p1", "p2"]);
    const { unmount } = renderHook(() => useMembershipEvents());

    act(() => {
      for (const listener of profileListeners) listener({ userId: "someone-else" });
    });

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/members/refresh", {
        method: "POST",
      });
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p2/members/refresh", {
        method: "POST",
      });
    });
    unmount();
  });

  it("coalesces parallel refresh requests into one in-flight call plus a trailing refresh", async () => {
    const first = refreshProjectMembership("p2");
    const second = refreshProjectMembership("p2");
    await Promise.all([first, second]);
    // The trailing refresh (scheduled by the second trigger) settles next.
    await Promise.resolve();
    await Promise.resolve();

    const refreshCalls = apiMock.mock.calls.filter(
      (call) => String(call[0]) === "/api/projects/p2/members/refresh",
    );
    expect(refreshCalls).toHaveLength(2);
  });

  it("runs one trailing refresh when a trigger arrives mid-flight", async () => {
    // The first refresh is slow; a second trigger lands while it is pending.
    let resolveFirst!: (value: unknown) => void;
    apiMock.mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)));
    apiMock.mockResolvedValueOnce({});

    const first = refreshProjectMembership("p4");
    const during = refreshProjectMembership("p4");
    await Promise.resolve();
    resolveFirst({ role: "editor", resolved: true });
    await Promise.all([first, during]);
    // The trailing refresh ran once, with the newest membership state.
    await Promise.resolve();
    await Promise.resolve();
    const refreshCalls = apiMock.mock.calls.filter(
      (call) => String(call[0]) === "/api/projects/p4/members/refresh",
    );
    expect(refreshCalls).toHaveLength(2);
  });

  it("refreshes a membership once per notification id", async () => {
    refreshMembershipForNotification("notif-1", "p3");
    refreshMembershipForNotification("notif-1", "p3");

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p3/members/refresh", {
        method: "POST",
      }),
    );
    const refreshCalls = apiMock.mock.calls.filter(
      (call) => String(call[0]) === "/api/projects/p3/members/refresh",
    );
    expect(refreshCalls).toHaveLength(1);
  });
});
