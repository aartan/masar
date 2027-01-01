// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationCenter } from "@/components/layout/notification-center";

const { apiMock, useSharedProjectsMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  useSharedProjectsMock: vi.fn(),
}));

vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

vi.mock("@/lib/use-shared-projects", () => ({
  useSharedProjects: (...args: unknown[]) => useSharedProjectsMock(...args),
}));

vi.mock("@/lib/use-sync-refresh", () => ({
  useOnSyncComplete: () => undefined,
}));

vi.mock("@/lib/use-membership-refresh", () => ({
  refreshMembershipForNotification: vi.fn(),
}));

function remoteRow(id: string, type = "comment") {
  return {
    id,
    type,
    actorName: "Alice",
    projectId: "p1",
    projectName: "Shared",
    entityType: "task",
    entityId: "t-1",
    commentId: "c-1",
    boardName: "Board",
    commentPreview: "hello",
    createdAt: "2026-06-01T12:00:00.000Z",
    read: false,
  };
}

beforeEach(() => {
  apiMock.mockReset();
  useSharedProjectsMock.mockReset();
  useSharedProjectsMock.mockReturnValue({
    enabled: true,
    sharedProjectIds: new Set(["p1"]),
    invites: [
      {
        id: "inv-1",
        projectId: "p2",
        projectName: "Team Alpha",
        email: "you@example.test",
        role: "editor",
        inviterName: "Alice",
        expiresAt: null,
      },
    ],
    refresh: vi.fn(),
  });
  // The desktop bridge's synchronous startup auth flag: an authenticated
  // workspace. Tests that need an unauthenticated workspace override it.
  (window as unknown as { masarDesktop?: unknown }).masarDesktop = {
    initialAuthenticated: true,
  };
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/api/notifications") {
      return { notifications: [remoteRow("n-1")], dismissedInviteIds: [] };
    }
    return { ok: true };
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderCenter() {
  return render(
    <MemoryRouter>
      <NotificationCenter collapsed />
    </MemoryRouter>,
  );
}

function LocationDisplay() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderCenterWithLocation() {
  return render(
    <MemoryRouter>
      <NotificationCenter collapsed />
      <LocationDisplay />
    </MemoryRouter>,
  );
}

describe("NotificationCenter", () => {
  it("counts synthesized invitation rows in the unread badge", async () => {
    renderCenter();
    // One unread remote row plus one pending invitation.
    await screen.findByTitle("Notifications (2 unread)");
  });

  it("dismisses a synthesized invitation row by its invitation identity", async () => {
    renderCenter();
    const trigger = await screen.findByTitle("Notifications (2 unread)");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

    const dismissButtons = await screen.findAllByRole("button", { name: "Dismiss notification" });
    expect(dismissButtons).toHaveLength(2);
    // The synthesized row is first.
    fireEvent.click(dismissButtons[0]!);

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/notifications/invite:inv-1/dismiss",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ inviteId: "inv-1" }),
        }),
      ),
    );
    // The synthesized row is suppressed; only the remote unread remains.
    await screen.findByTitle("Notifications (1 unread)");
  });

  it("marks exactly the visible remote rows read", async () => {
    renderCenter();
    const trigger = await screen.findByTitle("Notifications (2 unread)");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

    fireEvent.click(await screen.findByRole("button", { name: "Mark all read" }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/notifications/read-all",
        expect.objectContaining({
          method: "POST",
          // The synthesized invitation row is not part of the remote read set.
          body: JSON.stringify({ ids: ["n-1"] }),
        }),
      ),
    );
  });

  it("says 'You left' for a voluntary leave and 'You were removed' for a removal", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/notifications") {
        return {
          notifications: [remoteRow("n-left", "left"), remoteRow("n-removed", "removed")],
          dismissedInviteIds: [],
        };
      }
      return { ok: true };
    });
    useSharedProjectsMock.mockReturnValue({
      enabled: true,
      loaded: true,
      sharedProjectIds: new Set(["p1"]),
      invites: [],
      refresh: vi.fn(),
    });
    renderCenter();

    const trigger = await screen.findByTitle("Notifications (2 unread)");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

    expect(await screen.findByText("You left Shared")).toBeDefined();
    expect(screen.getByText("You were removed from Shared")).toBeDefined();
  });

  it("renders task assignment and removal notifications with role-specific copy", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/notifications") {
        return {
          notifications: [
            remoteRow("n-1", "task_assignee_assigned"),
            remoteRow("n-2", "task_assignee_removed"),
            remoteRow("n-3", "task_owner_assigned"),
            remoteRow("n-4", "task_owner_removed"),
          ],
          dismissedInviteIds: [],
        };
      }
      return { ok: true };
    });
    useSharedProjectsMock.mockReturnValue({
      enabled: true,
      loaded: true,
      sharedProjectIds: new Set(["p1"]),
      invites: [],
      refresh: vi.fn(),
    });
    renderCenter();

    const trigger = await screen.findByTitle("Notifications (4 unread)");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

    expect(
      await screen.findByText("Alice assigned you to a task in “Board” in Shared"),
    ).toBeDefined();
    expect(
      screen.getByText("Alice removed you as an assignee from a task in “Board” in Shared"),
    ).toBeDefined();
    expect(
      screen.getByText("Alice assigned you as the owner of a task in “Board” in Shared"),
    ).toBeDefined();
    expect(
      screen.getByText("Alice removed you as the owner of a task in “Board” in Shared"),
    ).toBeDefined();
  });

  it("opens the task board for task assignment notifications", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/notifications") {
        return {
          notifications: [remoteRow("n-task", "task_owner_assigned")],
          dismissedInviteIds: [],
        };
      }
      if (path === "/api/tasks/t-1/board") return { boardId: "b-1" };
      if (path === "/api/projects/p1") return { project: { id: "p1" } };
      return { ok: true };
    });
    useSharedProjectsMock.mockReturnValue({
      enabled: true,
      loaded: true,
      sharedProjectIds: new Set(["p1"]),
      invites: [],
      refresh: vi.fn(),
    });
    renderCenterWithLocation();

    const trigger = await screen.findByTitle("Notifications (1 unread)");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(
      await screen.findByText("Alice assigned you as the owner of a task in “Board” in Shared"),
    );

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/boards/b-1?task=t-1"),
    );
  });

  it("marks a voluntary-leave notification read without navigating", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/notifications") {
        return { notifications: [remoteRow("n-left", "left")], dismissedInviteIds: [] };
      }
      return { ok: true };
    });
    useSharedProjectsMock.mockReturnValue({
      enabled: true,
      loaded: true,
      sharedProjectIds: new Set(["p1"]),
      invites: [],
      refresh: vi.fn(),
    });
    renderCenter();

    const trigger = await screen.findByTitle("Notifications (1 unread)");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText("You left Shared"));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/notifications/n-left/read",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("renders the bell before collaboration state resolves, without fetching notifications", () => {
    // The shared-project store is still unresolved (first load in flight): the
    // bell must already be in the initial render, and no notification fetch
    // may fire while collaboration is unknown.
    useSharedProjectsMock.mockReturnValue({
      enabled: false,
      loaded: false,
      sharedProjectIds: new Set<string>(),
      invites: [],
      refresh: vi.fn(),
    });
    renderCenter();

    expect(screen.getByTitle("Notifications (0 unread)")).toBeDefined();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("keeps the bell for authenticated accounts without collaboration", async () => {
    useSharedProjectsMock.mockReturnValue({
      enabled: false,
      loaded: true,
      sharedProjectIds: new Set<string>(),
      invites: [],
      refresh: vi.fn(),
    });
    renderCenter();

    expect(await screen.findByTitle("Notifications (0 unread)")).toBeDefined();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("hides the bell for unauthenticated workspaces", () => {
    (window as unknown as { masarDesktop?: unknown }).masarDesktop = {
      initialAuthenticated: false,
    };
    // Unauthenticated workspaces have collaboration disabled: no fetching.
    useSharedProjectsMock.mockReturnValue({
      enabled: false,
      loaded: true,
      sharedProjectIds: new Set<string>(),
      invites: [],
      refresh: vi.fn(),
    });
    const { container } = renderCenter();
    expect(container.innerHTML).toBe("");
    expect(apiMock).not.toHaveBeenCalled();
  });
});
