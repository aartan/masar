import { expect, test } from "@playwright/test";

import {
  createBoard,
  createProject,
  deleteProject,
  installDesktopBridge,
  uniqueName,
} from "./helpers";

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

  test("a membership change flips an open board between read-only and editable", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Transition project"));
    const board = await createBoard(request, uniqueName("Transition board"), {
      projectId: project.id,
    });

    let role: "viewer" | "editor" = "viewer";
    const refreshCalls: string[] = [];

    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({
        json: {
          projectIds: [project.id],
          pendingProjects: [],
          roles: [{ projectId: project.id, role }],
        },
      }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));
    await page.route("**/api/notifications", (route) =>
      route.fulfill({ json: { notifications: [] } }),
    );
    await page.route(`**/api/projects/${project.id}/role`, (route) =>
      route.fulfill({ json: { role, resolved: true } }),
    );
    // The authoritative membership refresh flips the role: promotion first,
    // then demotion, mirroring the premium API's membership_changed flow.
    await page.route(`**/api/projects/${project.id}/members/refresh`, (route) => {
      refreshCalls.push(route.request().method());
      role = role === "viewer" ? "editor" : "viewer";
      return route.fulfill({ json: { role, resolved: true } });
    });

    try {
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto(`/boards/${board.id}`);

      // Viewer state: read-only without any archival wording.
      await expect(page.getByText("Read-only", { exact: true })).toBeVisible();
      await expect(page.getByText(/archived/i)).toHaveCount(0);

      // The owner promotes the member: the open board becomes editable.
      await page.evaluate(
        ([projectId]) =>
          (
            window as unknown as { __masarEmitMembership?: (id: string | null) => void }
          ).__masarEmitMembership?.(projectId),
        [project.id],
      );
      await expect(page.getByText("Read-only", { exact: true })).toHaveCount(0);
      expect(refreshCalls.length).toBeGreaterThan(0);

      // The owner demotes the member again: editing freezes immediately.
      await page.evaluate(
        ([projectId]) =>
          (
            window as unknown as { __masarEmitMembership?: (id: string | null) => void }
          ).__masarEmitMembership?.(projectId),
        [project.id],
      );
      await expect(page.getByText("Read-only", { exact: true })).toBeVisible();
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("a removed member's open board never becomes editable", async ({ page, request }) => {
    const project = await createProject(request, uniqueName("Removal project"));
    const board = await createBoard(request, uniqueName("Removal board"), {
      projectId: project.id,
    });

    let removed = false;
    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({
        json: removed
          ? { projectIds: [], pendingProjects: [], roles: [] }
          : {
              projectIds: [project.id],
              pendingProjects: [],
              roles: [{ projectId: project.id, role: "editor" }],
            },
      }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));
    await page.route("**/api/notifications", (route) =>
      route.fulfill({ json: { notifications: [] } }),
    );
    await page.route(`**/api/projects/${project.id}/role`, (route) =>
      route.fulfill({ json: { role: "editor", resolved: true } }),
    );
    // The authoritative refresh reports the membership is gone.
    await page.route(`**/api/projects/${project.id}/members/refresh`, (route) => {
      removed = true;
      return route.fulfill({ json: { role: null, resolved: false } });
    });

    try {
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto(`/boards/${board.id}`);

      // Editor state: fully editable.
      await expect(page.getByText("Read-only", { exact: true })).toHaveCount(0);

      // The owner removes this member: the open board freezes immediately and
      // must never re-enable editing (unresolved non-member stays read-only).
      await page.evaluate(
        ([projectId]) =>
          (
            window as unknown as { __masarEmitMembership?: (id: string | null) => void }
          ).__masarEmitMembership?.(projectId),
        [project.id],
      );
      await expect(page.getByText("Read-only", { exact: true })).toBeVisible();
      await expect(page.getByText(/archived/i)).toHaveCount(0);
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("read-only notices distinguish viewer access from an archived project", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Viewer wording project"));
    const board = await createBoard(request, uniqueName("Viewer wording board"), {
      projectId: project.id,
    });

    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({
        json: {
          projectIds: [project.id],
          pendingProjects: [],
          roles: [{ projectId: project.id, role: "viewer" }],
        },
      }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));
    await page.route("**/api/notifications", (route) =>
      route.fulfill({ json: { notifications: [] } }),
    );
    await page.route(`**/api/projects/${project.id}/role`, (route) =>
      route.fulfill({ json: { role: "viewer", resolved: true } }),
    );

    try {
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto(`/boards/${board.id}`);

      // The active project is NOT archived: no archival wording anywhere.
      await expect(page.getByText("Read-only", { exact: true })).toBeVisible();
      await expect(page.getByText(/archived/i)).toHaveCount(0);
    } finally {
      await deleteProject(request, project.id);
    }
  });
});
