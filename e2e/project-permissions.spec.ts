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
  }

  test("a viewer cannot rename, archive or manage a shared project", async ({ page, request }) => {
    const project = await createProject(request, uniqueName("Viewer project"));
    await createBoard(request, uniqueName("Viewer board"), { projectId: project.id });

    try {
      await mockSharedProject(page, project.id, "viewer");
      await page.goto(`/projects/${project.id}`);

      // No management controls: actions dropdown, collaborators, new space.
      await expect(page.getByRole("button", { name: "Project actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Collaborators" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /New space/ })).toHaveCount(0);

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

  test("an editor can create spaces but cannot rename or archive", async ({ page, request }) => {
    const project = await createProject(request, uniqueName("Editor project"));
    await createBoard(request, uniqueName("Editor board"), { projectId: project.id });

    try {
      await mockSharedProject(page, project.id, "editor");
      await page.goto(`/projects/${project.id}`);

      // Space creation stays available; project management does not.
      await expect(page.getByRole("button", { name: /New space/ })).toBeVisible();
      await expect(page.getByRole("button", { name: "Project actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Collaborators" })).toHaveCount(0);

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

  test("an owner keeps full project management", async ({ page, request }) => {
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
    } finally {
      await deleteProject(request, project.id);
    }
  });
});
