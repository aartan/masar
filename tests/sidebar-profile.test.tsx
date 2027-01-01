// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SidebarContent } from "@/components/layout/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { avatarColorForUserId } from "@/lib/avatar-colors";

vi.mock("@/lib/use-sync-status", () => ({
  useSyncStatus: () => null,
}));

vi.mock("@/lib/use-shared-projects", () => ({
  useSharedProjects: () => ({
    pendingProjects: [],
    roles: new Map(),
    sharedProjectIds: new Set(),
    loaded: true,
  }),
}));

vi.mock("@/components/layout/notification-center", () => ({
  NotificationCenter: () => null,
}));

vi.mock("@/components/board/space-dialogs", () => ({
  MoveSpaceDialog: () => null,
}));

vi.mock("@/components/theme-provider", () => ({
  useTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));

const USER = {
  id: "user-alice",
  name: "Alice Smith",
  email: "alice@example.test",
  imageUrl: null as string | null,
  imageStorage: false,
};

function renderSidebar(overrides: Partial<typeof USER> = {}, collapsed = false) {
  const onNoop = vi.fn(async () => undefined);
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <SidebarContent
          projects={[]}
          folders={[]}
          boards={[]}
          conflictCount={0}
          user={{ ...USER, ...overrides }}
          collapsed={collapsed}
          onOpenSearch={vi.fn()}
          onCreateBoard={vi.fn()}
          onOpenShortcuts={vi.fn()}
          onReorderProjects={onNoop}
          onMoveBoards={onNoop}
          onMoveFolder={onNoop}
          onRefresh={vi.fn()}
        />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

function installLoadedImageStub() {
  class LoadedImage {
    complete = true;
    naturalWidth = 1;
    src = "";
    addEventListener() {}
    removeEventListener() {}
  }
  vi.stubGlobal("Image", LoadedImage);
}

function installLoadingImageStub() {
  class LoadingImage {
    complete = false;
    naturalWidth = 0;
    src = "";
    addEventListener() {}
    removeEventListener() {}
  }
  vi.stubGlobal("Image", LoadingImage);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("sidebar profile picture", () => {
  it("renders the current profile image through the shared avatar and local image proxy", () => {
    installLoadedImageStub();
    const { container } = renderSidebar({ imageUrl: "/v1/images/avatar-1" });

    expect(screen.getByRole("img", { name: "Alice Smith" })).toBeTruthy();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/images/avatar-1");
  });

  it("shows the profile image in the collapsed sidebar too", () => {
    installLoadedImageStub();
    const { container } = renderSidebar({ imageUrl: "/api/images/avatar-1" }, true);

    expect(screen.getByRole("button", { name: "Settings menu for Alice Smith" })).toBeTruthy();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/images/avatar-1");
  });

  it("shows a neutral placeholder instead of initials while the sidebar picture loads", () => {
    installLoadingImageStub();
    const { container } = renderSidebar({ imageUrl: "/api/images/avatar-1" });

    expect(container.querySelector('[data-slot="avatar-placeholder"]')).not.toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText("AS")).toBeNull();
    expect(screen.getByRole("img", { name: "Alice Smith" })).toBeTruthy();
  });

  it("uses deterministic initials and colour when no picture exists", () => {
    const { container } = renderSidebar();
    const fallback = container.querySelector('[data-slot="avatar-fallback"]');
    const color = avatarColorForUserId(USER.id);

    expect(fallback?.textContent).toBe("AS");
    expect(fallback?.getAttribute("class")).toContain(color.background);
    expect(fallback?.getAttribute("class")).toContain("text-white");
  });

  it("returns to the initials fallback after the picture is removed", () => {
    installLoadedImageStub();
    const { container, rerender } = renderSidebar({ imageUrl: "/api/images/avatar-1" });

    expect(container.querySelector("img")).not.toBeNull();

    const onNoop = vi.fn(async () => undefined);
    rerender(
      <MemoryRouter>
        <TooltipProvider>
          <SidebarContent
            projects={[]}
            folders={[]}
            boards={[]}
            conflictCount={0}
            user={{ ...USER, imageUrl: null }}
            onOpenSearch={vi.fn()}
            onCreateBoard={vi.fn()}
            onOpenShortcuts={vi.fn()}
            onReorderProjects={onNoop}
            onMoveBoards={onNoop}
            onMoveFolder={onNoop}
            onRefresh={vi.fn()}
          />
        </TooltipProvider>
      </MemoryRouter>,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("AS")).toBeTruthy();
  });
});
