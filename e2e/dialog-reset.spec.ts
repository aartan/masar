import { expect, test, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createFolder,
  createProject,
  deleteProject,
  uniqueName,
} from "./helpers";

function dialog(page: Page) {
  return page.getByRole("dialog");
}

test("create folder dialog clears the name after cancel and reopen", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Reset folder"));
  const name = uniqueName("Typed folder");

  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const sidebar = page.locator("aside").first();
    await sidebar
      .getByRole("button", { name: project.name, exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "New folder" }).click();

    await expect(dialog(page).getByRole("heading", { name: "New folder" })).toBeVisible();
    await dialog(page).getByLabel("Folder name").fill(name);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);

    await sidebar
      .getByRole("button", { name: project.name, exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "New folder" }).click();
    await expect(dialog(page).getByLabel("Folder name")).toHaveValue("");
  } finally {
    await deleteProject(page.request, project.id);
  }

  expect(errors).toEqual([]);
});

test("create project dialog clears its fields after cancel and reopen", async ({ page }) => {
  const errors = collectPageErrors(page);
  const name = uniqueName("Typed project");

  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.getByRole("button", { name: "Create project" }).click();
    await expect(dialog(page).getByRole("heading", { name: "Create a project" })).toBeVisible();
    await dialog(page).getByLabel("Name").fill(name);
    await dialog(page)
      .getByLabel(/Description/)
      .fill("A description typed before cancelling");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Create project" }).click();
    await expect(dialog(page).getByLabel("Name")).toHaveValue("");
    await expect(dialog(page).getByLabel(/Description/)).toHaveValue("");
  } finally {
    const leftovers = await page.request.get("/api/projects");
    const body = (await leftovers.json()) as { projects: Array<{ id: string; name: string }> };
    for (const project of body.projects) {
      if (project.name === name) await deleteProject(page.request, project.id);
    }
  }

  expect(errors).toEqual([]);
});

test("move space dialog re-derives the destination after cancel and reopen", async ({ page }) => {
  const errors = collectPageErrors(page);
  const source = await createProject(page.request, uniqueName("Reset source"));
  const target = await createProject(page.request, uniqueName("Reset target"));
  const boardName = uniqueName("Reset space");
  await createBoard(page.request, boardName, { projectId: source.id });

  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const sidebar = page.locator("aside").first();
    await sidebar.getByRole("link", { name: boardName, exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to" }).click();

    await expect(dialog(page).getByRole("heading", { name: "Move space" })).toBeVisible();
    await dialog(page).getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: target.name, exact: true }).click();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);

    await sidebar.getByRole("link", { name: boardName, exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to" }).click();
    await expect(dialog(page).getByRole("combobox", { name: "Project" })).toContainText(
      source.name,
    );
    await expect(dialog(page).getByRole("combobox", { name: "Project" })).not.toContainText(
      target.name,
    );
  } finally {
    await deleteProject(page.request, source.id);
    await deleteProject(page.request, target.id);
  }

  expect(errors).toEqual([]);
});

test("delete project dialog clears the confirmation after cancel and reopen", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Reset delete"));
  await createBoard(page.request, uniqueName("Delete note"), {
    projectId: project.id,
    type: "note",
  });
  const archive = await page.request.post(`/api/projects/${project.id}/archive`);
  expect(archive.ok()).toBeTruthy();

  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const sidebar = page.locator("aside").first();
    await sidebar.getByRole("button", { name: /Archived/ }).click();
    await sidebar
      .getByRole("button", { name: project.name, exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete project" }).click();

    await expect(dialog(page).getByRole("heading", { name: "Delete project" })).toBeVisible();
    await expect(dialog(page)).toContainText("It contains 1 space (1 Note).");
    await expect(dialog(page)).not.toContainText("Kanban");
    await expect(dialog(page)).not.toContainText("Whiteboard");
    await expect(dialog(page)).not.toContainText("task");
    await dialog(page)
      .getByLabel(/Type .* to confirm/)
      .fill(project.name);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);

    await sidebar
      .getByRole("button", { name: project.name, exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete project" }).click();
    await expect(dialog(page).getByLabel(/Type .* to confirm/)).toHaveValue("");
  } finally {
    await deleteProject(page.request, project.id);
  }

  expect(errors).toEqual([]);
});

test("folder settings dialog re-prefills the saved name after cancel and reopen", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Reset folder settings"));
  const folderName = uniqueName("Folder settings");
  await createFolder(page.request, folderName, project.id);

  try {
    await page.goto(`/projects/${project.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.getByRole("button", { name: `Folder actions for ${folderName}` }).click();
    await page.getByRole("menuitem", { name: "Rename or move" }).click();
    await expect(dialog(page).getByRole("heading", { name: "Folder settings" })).toBeVisible();

    await expect(dialog(page).getByLabel("Name")).toHaveValue(folderName);
    await dialog(page).getByLabel("Name").fill("Renamed but cancelled");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);

    await page.getByRole("button", { name: `Folder actions for ${folderName}` }).click();
    await page.getByRole("menuitem", { name: "Rename or move" }).click();
    await expect(dialog(page).getByLabel("Name")).toHaveValue(folderName);
  } finally {
    await deleteProject(page.request, project.id);
  }

  expect(errors).toEqual([]);
});
