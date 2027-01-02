// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useWorkspace, WorkspaceProvider } from "@/components/layout/workspace-provider";

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));

vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

vi.mock("@/lib/use-sync-refresh", () => ({
  useOnSyncComplete: () => undefined,
}));

type ProfileListener = (event: { userId: string }) => void;
let profileListeners: ProfileListener[];

function setDesktopBridge() {
  profileListeners = [];
  (window as unknown as { masarDesktop?: unknown }).masarDesktop = {
    onMembershipChanged: vi.fn(() => () => undefined),
    onProfileChanged: vi.fn((listener: ProfileListener) => {
      profileListeners.push(listener);
      return () => undefined;
    }),
  };
}

function workspaceApi(getMe: () => Promise<{ user: Record<string, unknown> }>) {
  return async (path: string) => {
    if (path === "/api/me") return getMe();
    if (path === "/api/projects") return { projects: [] };
    if (path === "/api/folders") return { folders: [] };
    if (path === "/api/boards") return { boards: [] };
    if (path === "/api/sync/state") return { state: { conflictCount: 0 } };
    throw new Error(`Unexpected API request: ${path}`);
  };
}

function ProfileProbe() {
  const { user, loading, applyProfile } = useWorkspace();
  return (
    <div>
      <span data-testid="loading">{String(loading)}</span>
      <span data-testid="identity">{`${user.id}|${user.name}|${user.imageUrl ?? "none"}`}</span>
      <button
        type="button"
        onClick={() =>
          applyProfile({
            id: "premium-user-1",
            name: "Premium Person",
            email: "premium@example.test",
            imageUrl: null,
          })
        }
      >
        remove profile picture
      </button>
      <button
        type="button"
        onClick={() =>
          applyProfile({
            id: "premium-user-1",
            name: "Premium Person",
            email: "premium@example.test",
            imageUrl: "/v1/images/newer-avatar",
          })
        }
      >
        apply newer profile
      </button>
    </div>
  );
}

function renderProvider() {
  return render(
    <WorkspaceProvider>
      <ProfileProbe />
    </WorkspaceProvider>,
  );
}

beforeEach(() => {
  apiMock.mockReset();
  setDesktopBridge();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { masarDesktop?: unknown }).masarDesktop;
});

describe("WorkspaceProvider current profile identity", () => {
  it("loads the current user id and profile image with the existing /api/me read", async () => {
    apiMock.mockImplementation(
      workspaceApi(async () => ({
        user: {
          id: "premium-user-1",
          name: "Premium Person",
          email: "premium@example.test",
          imageUrl: "/api/images/avatar-1",
          imageStorage: true,
        },
      })),
    );

    renderProvider();

    await waitFor(() =>
      expect(screen.getByTestId("identity").textContent).toBe(
        "premium-user-1|Premium Person|/api/images/avatar-1",
      ),
    );
    expect(apiMock.mock.calls.filter(([path]) => path === "/api/me")).toHaveLength(1);
  });

  it("applies a returned profile immediately for replacement and removal", async () => {
    apiMock.mockImplementation(
      workspaceApi(async () => ({
        user: {
          id: "premium-user-1",
          name: "Premium Person",
          email: "premium@example.test",
          imageUrl: "/api/images/avatar-1",
          imageStorage: true,
        },
      })),
    );

    renderProvider();
    await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));

    fireEvent.click(screen.getByRole("button", { name: "apply newer profile" }));
    expect(screen.getByTestId("identity").textContent).toBe(
      "premium-user-1|Premium Person|/v1/images/newer-avatar",
    );
  });

  it("propagates removal and a subsequent replacement to workspace consumers", async () => {
    apiMock.mockImplementation(
      workspaceApi(async () => ({
        user: {
          id: "premium-user-1",
          name: "Premium Person",
          email: "premium@example.test",
          imageUrl: "/api/images/avatar-1",
          imageStorage: true,
        },
      })),
    );

    renderProvider();
    await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));

    fireEvent.click(screen.getByRole("button", { name: "remove profile picture" }));
    expect(screen.getByTestId("identity").textContent).toBe("premium-user-1|Premium Person|none");

    fireEvent.click(screen.getByRole("button", { name: "apply newer profile" }));
    expect(screen.getByTestId("identity").textContent).toBe(
      "premium-user-1|Premium Person|/v1/images/newer-avatar",
    );
  });

  it("revalidates the current identity from the existing profile_changed event", async () => {
    let meCalls = 0;
    apiMock.mockImplementation(
      workspaceApi(async () => {
        meCalls += 1;
        return {
          user: {
            id: "premium-user-1",
            name: "Premium Person",
            email: "premium@example.test",
            imageUrl: meCalls === 1 ? null : "/api/images/remote-avatar",
            imageStorage: true,
          },
        };
      }),
    );

    renderProvider();
    await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));

    act(() => {
      for (const listener of profileListeners) listener({ userId: "someone-else" });
    });
    expect(meCalls).toBe(1);

    act(() => {
      for (const listener of profileListeners) listener({ userId: "premium-user-1" });
    });

    await waitFor(() =>
      expect(screen.getByTestId("identity").textContent).toBe(
        "premium-user-1|Premium Person|/api/images/remote-avatar",
      ),
    );
  });

  it("does not let an older identity response overwrite a newer applied profile", async () => {
    let resolveRefresh!: (value: { user: Record<string, unknown> }) => void;
    let meCalls = 0;
    apiMock.mockImplementation(
      workspaceApi(async () => {
        meCalls += 1;
        if (meCalls === 1) {
          return {
            user: {
              id: "premium-user-1",
              name: "Premium Person",
              email: "premium@example.test",
              imageUrl: "/api/images/avatar-1",
              imageStorage: true,
            },
          };
        }
        return new Promise((resolve) => {
          resolveRefresh = resolve;
        });
      }),
    );

    renderProvider();
    await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));

    act(() => {
      for (const listener of profileListeners) listener({ userId: "premium-user-1" });
    });
    await waitFor(() => expect(meCalls).toBe(2));

    fireEvent.click(screen.getByRole("button", { name: "apply newer profile" }));
    expect(screen.getByTestId("identity").textContent).toBe(
      "premium-user-1|Premium Person|/v1/images/newer-avatar",
    );

    await act(async () => {
      resolveRefresh({
        user: {
          id: "premium-user-1",
          name: "Premium Person",
          email: "premium@example.test",
          imageUrl: "/api/images/stale-avatar",
          imageStorage: true,
        },
      });
      await Promise.resolve();
    });

    expect(screen.getByTestId("identity").textContent).toBe(
      "premium-user-1|Premium Person|/v1/images/newer-avatar",
    );
  });
});
