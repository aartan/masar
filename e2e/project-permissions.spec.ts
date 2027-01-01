import { expect, test } from "@playwright/test";

import { createBoard, createProject, deleteProject, uniqueName } from "./helpers";

/**
 * Shared-project roles: project management (rename, archive, delete,
 * collaborators) is owner-only; viewers get nothing beyond viewing and
 * commenting. The UI hides the controls (the loopback API's 403 behaviour is
 * covered by the unit role matrix, where the membership cache is seedable).
 */
test.describe("project permission enforcement", () => {
  async function mockSharedProject(
    page: import("@playwright/test").Page,
    projectId: string,
    role: "owner" | "editor" | "viewer",
  ) {
    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({
        json: { projectIds: [projectId], pendingProjects: [], roles: [{ projectId, role }] },
      }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));
    await page.route("**/api/notifications", (route) =>
      route.fulfill({ json: { notifications: [] } }),
    );
    // Every member may open the member list; management controls inside the
    // dialog are owner-gated.
    const members =
      role === "owner"
        ? [{ userId: "me", name: "Me Myself", email: "me@example.test", role: "owner" }]
        : [
            { userId: "alice", name: "Alice Owner", email: "alice@example.test", role: "owner" },
            { userId: "me", name: "Me Myself", email: "me@example.test", role },
          ];
    await page.route(`**/api/projects/${projectId}/members`, (route) =>
      route.fulfill({ json: { members, currentUserId: "me" } }),
    );
  }

  test("a viewer cannot rename, archive or manage a shared project but can leave it", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Viewer project"));
    await createBoard(request, uniqueName("Viewer board"), { projectId: project.id });

    try {
      await mockSharedProject(page, project.id, "viewer");
      await page.goto(`/projects/${project.id}`);

      // No management controls: actions dropdown or new space. The member list
      // stays reachable so a collaborator can see who they share with and
      // leave the project.
      await expect(page.getByRole("button", { name: "Project actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /New space/ })).toHaveCount(0);

      // The collaborators dialog is member-only: viewer sees the list and a
      // Leave control, but no owner management.
      await page.getByRole("button", { name: "Collaborators" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("Alice Owner")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Leave project" })).toBeVisible();
      await expect(dialog.getByText("Invite by email")).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: /Remove/ })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // The sidebar context menu offers only "Open project".
      const sidebar = page.locator("aside#workspace-sidebar");
      await sidebar
        .locator(`li[data-project-id="${project.id}"] > div`)
        .first()
        .click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "Open project" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Archive" })).toHaveCount(0);
      await page.keyboard.press("Escape");
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("an editor can create spaces and leave but cannot rename or archive", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Editor project"));
    await createBoard(request, uniqueName("Editor board"), { projectId: project.id });

    try {
      await mockSharedProject(page, project.id, "editor");
      await page.goto(`/projects/${project.id}`);

      // Space creation stays available; project management does not.
      await expect(page.getByRole("button", { name: /New space/ })).toBeVisible();
      await expect(page.getByRole("button", { name: "Project actions" })).toHaveCount(0);

      // The collaborators dialog is member-only: editor sees the list and a
      // Leave control, but no owner management.
      await page.getByRole("button", { name: "Collaborators" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("Alice Owner")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Leave project" })).toBeVisible();
      await expect(dialog.getByText("Invite by email")).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: /Remove/ })).toHaveCount(0);
      await page.keyboard.press("Escape");

      const sidebar = page.locator("aside#workspace-sidebar");
      await sidebar
        .locator(`li[data-project-id="${project.id}"] > div`)
        .first()
        .click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "New space" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Archive" })).toHaveCount(0);
      await page.keyboard.press("Escape");
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("the shared badge disappears after the last collaborator is removed", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Shared badge project"));
    await createBoard(request, uniqueName("Shared badge board"), { projectId: project.id });
    let hasCollaborator = true;
    const members = [
      { userId: "me", name: "Me Myself", email: "me@example.test", role: "owner" },
      { userId: "bob", name: "Bob Builder", email: "bob@example.test", role: "editor" },
    ];

    try {
      await page.route("**/api/collaboration/status", (route) =>
        route.fulfill({ json: { enabled: true } }),
      );
      await page.route("**/api/shared-projects", (route) =>
        route.fulfill({
          json: {
            projectIds: [project.id],
            collaboratorProjectIds: hasCollaborator ? [project.id] : [],
            pendingProjects: [],
            roles: [{ projectId: project.id, role: "owner" }],
          },
        }),
      );
      await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));
      await page.route("**/api/notifications", (route) =>
        route.fulfill({ json: { notifications: [] } }),
      );
      await page.route(`**/api/projects/${project.id}/members`, (route) =>
        route.fulfill({
          json: { members: hasCollaborator ? members : members.slice(0, 1), currentUserId: "me" },
        }),
      );
      await page.route(`**/api/projects/${project.id}/members/bob`, (route) => {
        hasCollaborator = false;
        return route.fulfill({ json: { ok: true } });
      });

      await page.goto(`/projects/${project.id}`);
      await expect(page.locator('[aria-label="Shared project"]')).toBeVisible();

      await page.getByRole("button", { name: "Collaborators" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Remove Bob Builder" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();

      await expect(page.locator('[aria-label="Shared project"]')).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Collaborators" })).toBeVisible();
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("an owner keeps full project management and cannot leave", async ({ page, request }) => {
    const project = await createProject(request, uniqueName("Owner project"));
    await createBoard(request, uniqueName("Owner board"), { projectId: project.id });

    try {
      await mockSharedProject(page, project.id, "owner");
      await page.goto(`/projects/${project.id}`);

      await expect(page.getByRole("button", { name: "Project actions" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Collaborators" })).toBeVisible();
      await expect(page.getByRole("button", { name: /New space/ })).toBeVisible();

      await page.getByRole("button", { name: "Project actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Project settings" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Archive project" })).toBeVisible();

      // The owner has no leave control: ownership must transfer first.
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Collaborators" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("Invite by email")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Leave project" })).toHaveCount(0);
    } finally {
      await deleteProject(request, project.id);
    }
  });
});
