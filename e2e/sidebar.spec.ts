import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createFolder,
  createProject,
  createTask,
  deleteProject,
  dragWithMouse,
  getBoardDetail,
  installDesktopBridge,
  uniqueName,
} from "./helpers";

test("reorders boards within a project by dragging and persists the order", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Sidebar project"));
  const names = [uniqueName("Sidebar A"), uniqueName("Sidebar B"), uniqueName("Sidebar C")];
  const boardIds: string[] = [];

  try {
    for (const name of names) {
      const board = await createBoard(page.request, name, {
        projectId: project.id,
      });
      boardIds.push(board.id);
    }

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const sidebar = page.locator("aside").first();

    const renderedBoardIds = () =>
      sidebar
        .locator("[data-board-id]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-board-id")));
    await expect.poll(renderedBoardIds).toEqual(boardIds);

    const firstHandle = sidebar.getByRole("button", {
      name: `Reorder space ${names[0]}`,
    });
    const thirdHandle = sidebar.getByRole("button", {
      name: `Reorder space ${names[2]}`,
    });
    const moveResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/boards/move") && response.request().method() === "POST",
    );
    await dragWithMouse(page, firstHandle, thirdHandle);
    const response = await moveResponse;
    expect(response.ok()).toBe(true);

    const expectedOrder = [boardIds[1], boardIds[2], boardIds[0]];
    await expect.poll(renderedBoardIds).toEqual(expectedOrder);

    await page.reload();
    await expect.poll(renderedBoardIds).toEqual(expectedOrder);

    await sidebar.getByRole("link", { name: new RegExp(names[1]) }).click();
    await expect(page).toHaveURL(new RegExp(`/boards/${boardIds[1]}$`));

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, project.id);
  }
});

test("collapses and expands the navigation rail", async ({ page }) => {
  const errors = collectPageErrors(page);

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  const sidebar = page.locator("aside#workspace-sidebar");
  const main = page.getByRole("main");
  const sidebarWidth = () => sidebar.evaluate((element) => element.getBoundingClientRect().width);
  const mainWidth = async () => (await main.boundingBox())?.width ?? 0;

  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  const expandedSidebarWidth = await sidebarWidth();
  const expandedMainWidth = await mainWidth();

  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect.poll(sidebarWidth).toBeLessThan(100);
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  const collapsedMainWidth = await mainWidth();
  expect(collapsedMainWidth).toBeGreaterThan(expandedMainWidth);

  await sidebar.getByRole("link", { name: "Calendar", exact: true }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");

  await page.reload();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");

  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await expect.poll(sidebarWidth).toBeCloseTo(expandedSidebarWidth, 0);
  await expect.poll(mainWidth).toBeCloseTo(expandedMainWidth, 0);

  expect(errors).toEqual([]);
});

test("collapses and expands all projects and folders from the sidebar", async ({ page }) => {
  const errors = collectPageErrors(page);
  const first = await createProject(page.request, uniqueName("Bulk collapse one"));
  const second = await createProject(page.request, uniqueName("Bulk collapse two"));
  const folderName = uniqueName("Bulk folder");
  const boardName = uniqueName("Bulk board");

  try {
    const folder = await createFolder(page.request, folderName, first.id);
    await createBoard(page.request, boardName, { projectId: first.id, folderId: folder.id });

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const sidebar = page.locator("aside#workspace-sidebar");
    const projectRow = (id: string) => sidebar.locator(`li[data-project-id="${id}"]`);
    const collapseAll = sidebar.getByRole("button", { name: "Collapse all", exact: true });
    const expandAll = sidebar.getByRole("button", { name: "Expand all", exact: true });

    // Everything starts expanded.
    await expect(
      projectRow(first.id).getByRole("button", { name: "Collapse project" }),
    ).toBeVisible();
    await expect(
      projectRow(second.id).getByRole("button", { name: "Collapse project" }),
    ).toBeVisible();
    await expect(sidebar.getByRole("button", { name: `Collapse ${folderName}` })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: boardName })).toBeVisible();
    await expect(collapseAll).toBeVisible();

    // Collapse everything at once.
    await collapseAll.click();
    await expect(
      projectRow(first.id).getByRole("button", { name: "Expand project" }),
    ).toBeVisible();
    await expect(
      projectRow(second.id).getByRole("button", { name: "Expand project" }),
    ).toBeVisible();
    await expect(sidebar.getByRole("link", { name: boardName })).toHaveCount(0);
    await expect(expandAll).toBeVisible();

    // Expand everything at once; folders open with it.
    await expandAll.click();
    await expect(
      projectRow(first.id).getByRole("button", { name: "Collapse project" }),
    ).toBeVisible();
    await expect(
      projectRow(second.id).getByRole("button", { name: "Collapse project" }),
    ).toBeVisible();
    await expect(sidebar.getByRole("button", { name: `Collapse ${folderName}` })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: boardName })).toBeVisible();
    await expect(collapseAll).toBeVisible();

    // Collapse everything again, then expand one project individually: the
    // button must stay in sync with the individual project states.
    await collapseAll.click();
    await expect(expandAll).toBeVisible();
    await projectRow(first.id).getByRole("button", { name: "Expand project" }).click();
    await expect(collapseAll).toBeVisible();

    // Collapsing all again flips the button back to "Expand all".
    await collapseAll.click();
    await expect(expandAll).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, first.id);
    await deleteProject(page.request, second.id);
  }
});

test("persists collapsed projects and folders in the sidebar across reloads", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Persisted state project"));
  const folderName = uniqueName("Persisted folder");
  const boardName = uniqueName("Persisted board");

  try {
    const folder = await createFolder(page.request, folderName, project.id);
    await createBoard(page.request, boardName, { projectId: project.id, folderId: folder.id });

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const sidebar = page.locator("aside#workspace-sidebar");
    const projectRow = sidebar.locator(`li[data-project-id="${project.id}"]`);
    const collapseProject = () =>
      projectRow.getByRole("button", { name: "Collapse project", exact: true });
    const expandProject = () =>
      projectRow.getByRole("button", { name: "Expand project", exact: true });

    // Everything starts expanded.
    await expect(collapseProject()).toBeVisible();
    await expect(sidebar.getByRole("button", { name: `Collapse ${folderName}` })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: boardName })).toBeVisible();

    // Collapse the project; its folder and space hide with it.
    await collapseProject().click();
    await expect(expandProject()).toBeVisible();
    await expect(sidebar.getByRole("link", { name: boardName })).toHaveCount(0);

    // The collapsed project stays collapsed after a reload.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(expandProject()).toBeVisible();
    await expect(sidebar.getByRole("link", { name: boardName })).toHaveCount(0);

    // Expanding again is remembered too.
    await expandProject().click();
    await expect(sidebar.getByRole("button", { name: `Collapse ${folderName}` })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(collapseProject()).toBeVisible();
    await expect(sidebar.getByRole("button", { name: `Collapse ${folderName}` })).toBeVisible();

    // Folder-level collapse persists as well.
    await sidebar.getByRole("button", { name: `Collapse ${folderName}` }).click();
    await expect(sidebar.getByRole("link", { name: boardName })).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(sidebar.getByRole("button", { name: `Expand ${folderName}` })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: boardName })).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, project.id);
  }
});

test("project overview shows description, board mix, tasks, and activity", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(
    page.request,
    uniqueName("Overview project"),
    "A concise project description",
  );
  const kanbanName = uniqueName("Overview Kanban");
  const whiteboardName = uniqueName("Overview Canvas");
  const taskTitle = uniqueName("Overview task");

  try {
    const board = await createBoard(page.request, kanbanName, {
      projectId: project.id,
    });
    const detail = await getBoardDetail(page.request, board.id);
    await createTask(page.request, board.id, {
      columnId: detail.columns[0]!.id,
      title: taskTitle,
    });
    await createBoard(page.request, whiteboardName, {
      projectId: project.id,
      type: "whiteboard",
    });

    await page.goto(`/projects/${project.id}`);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: project.name })).toBeVisible();
    await expect(main.getByText("A concise project description")).toBeVisible();
    await expect(main.getByText(kanbanName, { exact: true }).first()).toBeVisible();
    await expect(main.getByText(whiteboardName, { exact: true }).first()).toBeVisible();
    await expect(main.getByText(taskTitle, { exact: true }).first()).toBeVisible();
    await expect(main.getByText("Recent activity")).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, project.id);
  }
});

test("project overview shows note format for markdown and rich notes", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Note format project"));
  const markdownName = uniqueName("Overview Markdown Note");
  const describedMarkdownName = uniqueName("Overview Described Markdown");
  const richName = uniqueName("Overview Rich Note");

  try {
    const markdownBoard = await createBoard(page.request, markdownName, {
      projectId: project.id,
      type: "note",
    });
    const describedMarkdownBoard = await createBoard(page.request, describedMarkdownName, {
      projectId: project.id,
      type: "note",
      description: "Described markdown note",
    });
    await createBoard(page.request, richName, {
      projectId: project.id,
      type: "note",
    });

    for (const board of [markdownBoard, describedMarkdownBoard]) {
      const saved = await page.request.put(`/api/boards/${board.id}/document`, {
        data: { format: "markdown", markdown: "# Overview markdown" },
      });
      expect(saved.ok()).toBeTruthy();
    }

    await page.goto(`/projects/${project.id}`);
    const main = page.getByRole("main");

    const markdownCard = main.locator("button").filter({ hasText: markdownName });
    await expect(markdownCard).toContainText("Note · Markdown · Updated");
    await expect(markdownCard).toContainText("Markdown document");
    await expect(markdownCard).not.toContainText("Rich-text document");

    const describedCard = main.locator("button").filter({ hasText: describedMarkdownName });
    await expect(describedCard).toContainText("Note · Markdown · Updated");
    await expect(describedCard).toContainText("Described markdown note");

    const richCard = main.locator("button").filter({ hasText: richName });
    await expect(richCard).toContainText("Note · Updated");
    await expect(richCard).toContainText("Rich-text document");
    await expect(richCard).not.toContainText("Markdown");

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, project.id);
  }
});

test("opens archived projects read-only until restored", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Archived project"));
  const boardName = uniqueName("Archived board");

  try {
    const board = await createBoard(page.request, boardName, {
      projectId: project.id,
    });
    const archive = await page.request.post(`/api/projects/${project.id}/archive`);
    expect(archive.ok()).toBeTruthy();

    await page.goto(`/boards/${board.id}`);
    await expect(page.getByText("Read-only (archived)")).toBeVisible();
    await expect(page.getByRole("button", { name: "New task" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add column" })).toHaveCount(0);

    const restore = await page.request.post(`/api/projects/${project.id}/restore`);
    expect(restore.ok()).toBeTruthy();
    await page.reload();
    await expect(page.getByText("Read-only (archived)")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New task" })).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, project.id);
  }
});

test("keeps sync status out of the profile area while the sync menu stays available", async ({
  page,
}) => {
  await installDesktopBridge(page, { syncPhase: "idle" });
  await page.goto("/");

  const settingsMenu = page.getByRole("button", { name: "Settings menu", exact: true });
  await expect(settingsMenu).toBeVisible();

  // No persistent sync phase text sits under the profile name.
  await expect(settingsMenu.getByText("Cloud sync enabled")).toHaveCount(0);
  await expect(settingsMenu.getByText("Syncing…")).toHaveCount(0);
  await expect(settingsMenu.getByText("Sign in to enable sync")).toHaveCount(0);

  // The actionable affordances live in the dropdown: last synced time and a
  // manual sync action.
  await settingsMenu.click();
  await expect(page.getByRole("menuitem", { name: "Sync now" })).toBeVisible();
});
