import { expect, test, type Page } from "@playwright/test";

import { createProject, deleteProject, installDesktopBridge, uniqueName } from "./helpers";

async function expectNotificationHeaderFits(page: Page) {
  const content = page.locator('[data-slot="dropdown-menu-content"]');
  await expect(content).toBeVisible();
  await content.evaluate((element) =>
    Promise.all(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );

  const contentBox = await content.boundingBox();
  expect(contentBox).not.toBeNull();

  const label = content.locator('[data-slot="dropdown-menu-label"]');
  await expect(label).toBeVisible();
  const labelBox = await label.boundingBox();
  expect(labelBox).not.toBeNull();
  expect(labelBox!.x).toBeGreaterThanOrEqual(contentBox!.x);
  expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(
    contentBox!.x + contentBox!.width + 0.5,
  );

  for (const name of ["Mark all read", "Dismiss read"]) {
    const button = content.getByRole("button", { name });
    await expect(button).toBeVisible();
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(contentBox!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(contentBox!.x + contentBox!.width + 0.5);
  }

  const overflow = await content.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
}

function notification(id: string, createdAt: string, read: boolean) {
  return {
    id,
    type: "comment",
    actorName: `Alice ${id}`,
    projectId: "p-1",
    projectName: "Shared",
    entityType: "task",
    entityId: "task-1",
    commentId: `comment-${id}`,
    createdAt,
    read,
  };
}

test.describe("notification centre", () => {
  test("groups by day, keeps the badge beside the label and dismisses independently", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Notif project"));

    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({ json: { projectIds: [project.id], pendingProjects: [], roles: [] } }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));

    const now = Date.now();
    const yesterday = new Date(now - 86_400_000).toISOString();
    await page.route("**/api/notifications", (route) =>
      route.fulfill({
        json: {
          notifications: [
            notification("n-1", new Date(now).toISOString(), false),
            notification("n-2", new Date(now).toISOString(), true),
            notification("n-3", yesterday, true),
          ],
        },
      }),
    );
    await page.route("**/api/notifications/*/read", (route) =>
      route.fulfill({ json: { ok: true } }),
    );
    await page.route("**/api/notifications/*/dismiss", (route) =>
      route.fulfill({ json: { ok: true } }),
    );
    await page.route("**/api/notifications/dismiss-read", (route) =>
      route.fulfill({ json: { ok: true } }),
    );

    try {
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto("/");

      // The unread badge sits beside the label inside the trigger, not
      // absolutely positioned over the icon.
      const trigger = page.getByRole("button", { name: /Notifications/ });
      await expect(trigger).toContainText("Notifications");
      await expect(trigger.locator("span.absolute")).toHaveCount(0);
      await expect(trigger).toContainText("1");

      await trigger.click();

      // Day grouping renders group labels.
      await expect(page.getByText("Today")).toBeVisible();
      await expect(page.getByText("Yesterday")).toBeVisible();

      // Dismiss one unread notification: it disappears from the list.
      const unreadItem = page.locator('[class*="group/item"]', { hasText: "n-1" });
      await unreadItem.hover();
      await unreadItem.getByRole("button", { name: "Dismiss notification" }).click();
      await expect(page.locator('[class*="group/item"]', { hasText: "n-1" })).toHaveCount(0);

      // Close the menu (an open menu hides the trigger from the a11y tree),
      // then the badge is gone: nothing is unread anymore.
      await page.keyboard.press("Escape");
      await expect(trigger.locator("span.bg-primary")).toHaveCount(0);

      // Dismiss every read notification (with confirmation); nothing
      // remains because all items were read or dismissed.
      await trigger.click();
      await page.getByRole("button", { name: "Dismiss read" }).click();
      await expect(
        page.getByRole("alertdialog").getByText(/removes every notification/),
      ).toBeVisible();
      await page.getByRole("alertdialog").getByRole("button", { name: "Dismiss read" }).click();
      await expect(page.getByText("No notifications yet.")).toBeVisible();
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("keeps both header actions fully visible inside the popover", async ({ page, request }) => {
    const project = await createProject(request, uniqueName("Notification header project"));
    const now = new Date().toISOString();

    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({ json: { projectIds: [project.id], pendingProjects: [], roles: [] } }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));
    await page.route("**/api/notifications", (route) =>
      route.fulfill({
        json: {
          notifications: [notification("n-unread", now, false), notification("n-read", now, true)],
        },
      }),
    );

    try {
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto("/");

      const trigger = page.getByRole("button", { name: /Notifications/ });
      await trigger.click();
      await expectNotificationHeaderFits(page);

      await page.keyboard.press("Escape");
      await expect(page.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(0);

      // A narrower popover must wrap the actions rather than clip them.
      const narrowStyleId = "force-narrow-notification-popover";
      await page.evaluate((id) => {
        const style = document.createElement("style");
        style.id = id;
        style.textContent =
          '[data-slot="dropdown-menu-content"] { width: 300px !important; max-width: 300px !important; }';
        document.head.appendChild(style);
      }, narrowStyleId);
      await trigger.click();
      await expectNotificationHeaderFits(page);
      await page.keyboard.press("Escape");
      await expect(page.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(0);
      await page.evaluate((id) => document.getElementById(id)?.remove(), narrowStyleId);

      // At a phone viewport the popover shrinks to fit the screen.
      await page.setViewportSize({ width: 360, height: 800 });
      await page.getByRole("button", { name: "Open navigation" }).click();
      const nav = page.getByRole("dialog", { name: "Navigation" });
      await nav.getByRole("button", { name: /Notifications/ }).click();
      await expectNotificationHeaderFits(page);
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("informational notifications mark read without navigating or warning", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Removed project"));

    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({ json: { projectIds: [], pendingProjects: [], roles: [] } }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));
    await page.route("**/api/notifications", (route) =>
      route.fulfill({
        json: {
          notifications: [
            {
              id: "removed-1",
              type: "removed",
              actorName: "Alice",
              projectId: project.id,
              projectName: project.name,
              entityType: null,
              entityId: null,
              commentId: null,
              createdAt: new Date().toISOString(),
              read: false,
            },
          ],
        },
      }),
    );
    const readCalls: string[] = [];
    await page.route("**/api/notifications/*/read", (route) => {
      readCalls.push(route.request().url());
      return route.fulfill({ json: { ok: true } });
    });

    try {
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto("/");

      await page.getByRole("button", { name: /Notifications/ }).click();
      await page.getByText(/You were removed from/).click();

      // Marked read, stayed put, no unavailable-content warning.
      expect(readCalls.some((url) => url.includes("/notifications/removed-1/read"))).toBe(true);
      await expect(page).toHaveURL("/");
      await expect(page.getByText("This content is no longer available")).toHaveCount(0);
      await expect(page.getByText(/still synchronising/)).toHaveCount(0);
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("pending invitations live in the notification centre and resolve there", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Invite project"));
    let declined = false;
    const inviteRow = {
      id: "inv-1",
      projectId: project.id,
      projectName: project.name,
      email: "alice@example.com",
      role: "editor",
      inviterName: "Alice",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };

    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({ json: { projectIds: [], pendingProjects: [], roles: [] } }),
    );
    await page.route("**/api/invites", (route) =>
      route.fulfill({ json: { invites: declined ? [] : [inviteRow] } }),
    );
    await page.route("**/api/invites/*/decline", (route) => {
      declined = true;
      return route.fulfill({ json: { ok: true } });
    });
    // No remote notification row: the invite is synthesized from the cache.
    await page.route("**/api/notifications", (route) =>
      route.fulfill({ json: { notifications: [] } }),
    );

    try {
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto("/");

      // The old overview banner is gone: invitations surface only in the
      // notification centre.
      await expect(page.getByText("project invitations", { exact: false })).toHaveCount(0);

      await page.getByRole("button", { name: /Notifications/ }).click();
      await expect(page.getByText(/invited you to collaborate on/)).toBeVisible();

      // Accept/decline flow lives in the centre.
      await page.getByText(/invited you to collaborate on/).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText(/invited you to collaborate on/)).toBeVisible();
      await dialog.getByRole("button", { name: "Decline" }).click();

      // Declining consumes the invitation everywhere.
      await expect(page.getByText(/invited you to collaborate on/)).toHaveCount(0);
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("dismissed invitation notifications stay hidden across reloads without declining", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Dismiss invite project"));
    const inviteRow = {
      id: "inv-dismiss-1",
      projectId: project.id,
      projectName: project.name,
      email: "alice@example.com",
      role: "editor",
      inviterName: "Alice",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    let dismissed = false;
    let declined = false;

    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({ json: { projectIds: [], pendingProjects: [], roles: [] } }),
    );
    // The invitation stays pending (dismissal never accepts or declines it).
    await page.route("**/api/invites", (route) =>
      route.fulfill({ json: { invites: [inviteRow] } }),
    );
    await page.route("**/api/invites/*/decline", (route) => {
      declined = true;
      return route.fulfill({ json: { ok: true } });
    });
    await page.route("**/api/notifications", (route) =>
      route.fulfill({
        json: {
          notifications: [],
          dismissedInviteIds: dismissed ? ["inv-dismiss-1"] : [],
        },
      }),
    );
    await page.route("**/api/notifications/*/dismiss", (route) => {
      dismissed = true;
      return route.fulfill({ json: { ok: true } });
    });

    try {
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto("/");

      await page.getByRole("button", { name: /Notifications/ }).click();
      const row = page.locator('[class*="group/item"]', {
        hasText: "invited you to collaborate on",
      });
      await expect(row).toBeVisible();
      await row.hover();
      await row.getByRole("button", { name: "Dismiss notification" }).click();
      await expect(page.getByText(/invited you to collaborate on/)).toHaveCount(0);

      // A fresh mount (application restart) and refetched invitation cache
      // must not resurrect the dismissed invitation…
      await page.reload();
      await page.getByRole("button", { name: /Notifications/ }).click();
      await expect(page.getByText(/invited you to collaborate on/)).toHaveCount(0);

      // …and the invitation itself was never accepted or declined.
      expect(declined).toBe(false);
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("the bell renders with the sidebar before collaboration status resolves", async ({
    page,
  }) => {
    // A slow collaboration status must never delay the notification entry:
    // its visibility is the synchronous startup auth flag.
    await page.route("**/api/collaboration/status", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await route.fulfill({ json: { enabled: true } });
    });
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({ json: { projectIds: [], pendingProjects: [], roles: [] } }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));
    await page.route("**/api/notifications", (route) =>
      route.fulfill({ json: { notifications: [] } }),
    );

    await installDesktopBridge(page, { syncPhase: "idle" });
    await page.goto("/");

    // The bell is visible immediately, alongside the rest of the sidebar.
    await expect(page.getByRole("button", { name: /Notifications/ })).toBeVisible({
      timeout: 1_000,
    });
  });

  test("unauthenticated workspaces render the sidebar without the notification entry", async ({
    page,
  }) => {
    await installDesktopBridge(page, { syncPhase: "idle", authenticated: false });
    await page.goto("/");

    await expect(page.getByRole("navigation", { name: "Workspace" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Notifications/ })).toHaveCount(0);
  });
});
