import { expect, test } from "@playwright/test";

import { createProject, deleteProject, installDesktopBridge, uniqueName } from "./helpers";

/**
 * Viewers must not see controls that imply they can create content: the
 * sidebar's per-project add menu, the project page's create controls, and the
 * folder add menus all disappear, while owners/editors keep them. The
 * mutation-level 403 enforcement is unchanged underneath.
 */
test.describe("viewer permission controls", () => {
  test("hides creation controls for viewer projects but keeps them for editors", async ({
    page,
    request,
  }) => {
    const editorProject = await createProject(request, uniqueName("Editor Project"));
    const viewerProject = await createProject(request, uniqueName("Viewer Project"));

    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({
        json: {
          projectIds: [editorProject.id, viewerProject.id],
          pendingProjects: [],
          roles: [
            { projectId: editorProject.id, role: "editor" },
            { projectId: viewerProject.id, role: "viewer" },
          ],
        },
      }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));

    await installDesktopBridge(page, {});
    await page.goto("/");

    // The sidebar shows the add menu for the editor project only.
    await expect(page.getByRole("button", { name: `Add to ${editorProject.name}` })).toBeVisible();
    await expect(page.getByRole("button", { name: `Add to ${viewerProject.name}` })).toHaveCount(0);

    // The project page keeps the create controls for editors…
    const editorRow = page.locator(`li[data-project-id="${editorProject.id}"]`);
    await editorRow.getByRole("button", { name: new RegExp(`^${editorProject.name}`) }).click();
    await expect(page.getByRole("button", { name: "New space" }).first()).toBeVisible();

    // …and hides them for viewers.
    await page.goto(`/projects/${viewerProject.id}`);
    await expect(page.getByText(viewerProject.name).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "New space" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New folder" })).toHaveCount(0);

    // The shared e2e database persists across specs: leave no rows behind.
    await deleteProject(request, editorProject.id);
    await deleteProject(request, viewerProject.id);
  });
});
