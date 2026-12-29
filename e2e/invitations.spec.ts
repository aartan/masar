import { expect, test, type Page } from "@playwright/test";

import { installDesktopBridge } from "./helpers";

/**
 * The single invitation entry point — the sidebar notification centre — must
 * drive the same accept workflow: the membership cache updates, the sidebar
 * shows the accepted project immediately as "Synchronising…", and opening it
 * before replication finishes shows the sync-in-progress state instead of a
 * missing-project error. The premium endpoints are intercepted; the real
 * loopback handles all local state.
 */

function collaborationEndpoints(
  page: Page,
  invite: { id: string; projectId: string; projectName: string; inviterName: string },
  accepted: () => boolean,
): Promise<void> {
  return Promise.all([
    page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    ),
    page.route("**/api/shared-projects", (route) =>
      route.fulfill({
        json: accepted()
          ? {
              projectIds: [invite.projectId],
              pendingProjects: [{ projectId: invite.projectId, name: invite.projectName }],
            }
          : { projectIds: [], pendingProjects: [] },
      }),
    ),
    page.route("**/api/invites", (route) =>
      route.fulfill({
        json: {
          invites: [
            {
              id: invite.id,
              projectId: invite.projectId,
              projectName: invite.projectName,
              email: "you@example.test",
              role: "editor",
              inviterName: invite.inviterName,
              expiresAt: null,
            },
          ],
        },
      }),
    ),
    page.route(`**/api/invites/${invite.id}/accept`, (route) =>
      route.fulfill({ json: { ok: true } }),
    ),
    page.route(`**/api/invites/${invite.id}/decline`, (route) =>
      route.fulfill({ json: { ok: true } }),
    ),
  ]).then(() => undefined);
}

test.describe("invitation acceptance", () => {
  test("accepting from the notification centre shows the project in the sidebar immediately", async ({
    page,
  }) => {
    let accepted = false;
    await collaborationEndpoints(
      page,
      { id: "invite-1", projectId: "shared-1", projectName: "Team Alpha", inviterName: "Alice" },
      () => accepted,
    );
    // The accept route flips the flag so the sidebar's next shared-projects
    // fetch returns the pending entry.
    await page.unroute("**/api/invites/invite-1/accept");
    await page.route("**/api/invites/invite-1/accept", (route) => {
      accepted = true;
      return route.fulfill({ json: { ok: true } });
    });

    await installDesktopBridge(page, {});
    await page.goto("/");

    // The invitation lives in the notification centre (synthesized from the
    // local invite cache when no remote notification row exists).
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await expect(page.getByText(/invited you to collaborate on/)).toBeVisible();
    await page.getByText(/invited you to collaborate on/).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Project invitation");
    await dialog.getByRole("button", { name: "Accept" }).click();

    // The sidebar shows the project as synchronising immediately — before any
    // sync cycle has run.
    await expect(page.getByText("Synchronising…")).toBeVisible();
    await expect(page.getByText("Team Alpha")).toBeVisible();

    // Opening it shows the synchronisation state, not a missing-project error.
    await page.getByText("Team Alpha").click();
    await expect(page.getByText(/Synchronising “Team Alpha”/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Sync now" })).toBeVisible();
  });

  test("accepting from the notification menu uses the same workflow", async ({ page }) => {
    let accepted = false;
    await collaborationEndpoints(
      page,
      { id: "invite-2", projectId: "shared-2", projectName: "Team Beta", inviterName: "Bob" },
      () => accepted,
    );
    await page.unroute("**/api/invites/invite-2/accept");
    await page.route("**/api/invites/invite-2/accept", (route) => {
      accepted = true;
      return route.fulfill({ json: { ok: true } });
    });
    await page.route("**/api/notifications", (route) =>
      route.fulfill({
        json: {
          notifications: [
            {
              id: "n1",
              type: "invite",
              actorName: "Bob",
              projectId: "shared-2",
              projectName: "Team Beta",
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
    await page.route("**/api/notifications/n1/read", (route) =>
      route.fulfill({ json: { ok: true } }),
    );

    await installDesktopBridge(page, {});
    await page.goto("/");

    await page.getByRole("button", { name: /^Notifications/ }).click();
    await page.getByRole("button", { name: /invited you to collaborate on the Team Beta/ }).click();

    // The dialog offers the same accept workflow as the banner.
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Project invitation");
    await dialog.getByRole("button", { name: "Accept" }).click();

    await expect(page.getByText("Synchronising…")).toBeVisible();
    await expect(page.getByText("Team Beta")).toBeVisible();
  });
});
