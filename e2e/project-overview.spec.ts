import { expect, test, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createFolder,
  createProject,
  deleteProject,
  uniqueName,
  type ApiFolder,
} from "./helpers";

interface ProjectDetailResponse {
  project: {
    project: {
      id: string;
      name: string;
      description: string | null;
      archived: boolean;
    };
    folders: ApiFolder[];
    boards: Array<{
      id: string;
      name: string;
      folderId: string | null;
      projectId: string | null;
    }>;
  };
}

async function readProjectDetail(
  page: Page,
  projectId: string,
): Promise<ProjectDetailResponse["project"]> {
  const response = await page.request.get(`/api/projects/${projectId}`);
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as ProjectDetailResponse).project;
}

test("renames a project and archives and restores it from the project page", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const project = await createProject(
    page.request,
    uniqueName("Overview settings"),
    "Original description",
  );
  const renamed = uniqueName("Renamed project");
  const updatedDescription = "A newly saved project description";

  try {
    await createBoard(page.request, uniqueName("Settings space"), {
      projectId: project.id,
    });
    await page.goto(`/projects/${project.id}`);
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { name: project.name, level: 1 }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Project actions" }).click();
    await page.getByRole("menuitem", { name: "Project settings" }).click();
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: "Project settings" }),
    ).toBeVisible();
    await dialog.getByLabel("Name", { exact: true }).fill(renamed);
    await dialog.getByLabel(/Description/).fill(updatedDescription);

    const renameResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/projects/${project.id}` &&
        response.request().method() === "PATCH",
    );
    await dialog.getByRole("button", { name: "Save" }).click();
    expect((await renameResponse).ok()).toBeTruthy();

    await expect(dialog).toHaveCount(0);
    await expect(
      main.getByRole("heading", { name: renamed, level: 1 }),
    ).toBeVisible();
    await expect(main.getByText(updatedDescription)).toBeVisible();

    await page.reload();
    await expect(
      main.getByRole("heading", { name: renamed, level: 1 }),
    ).toBeVisible();
    await expect(main.getByText(updatedDescription)).toBeVisible();

    await page.getByRole("button", { name: "Project actions" }).click();
    const archiveResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/projects/${project.id}/archive` &&
        response.request().method() === "POST",
    );
    await page.getByRole("menuitem", { name: "Archive project" }).click();
    expect((await archiveResponse).ok()).toBeTruthy();

    await expect(main.getByText("Archived", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Restore", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "New space", exact: true }),
    ).toHaveCount(0);

    const restoreResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/projects/${project.id}/restore` &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    expect((await restoreResponse).ok()).toBeTruthy();

    await expect(main.getByText("Archived", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "New space", exact: true }),
    ).toBeVisible();

    await page.reload();
    await expect(main.getByText("Archived", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "New space", exact: true }),
    ).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, project.id);
  }
});

test("creates nested folders and a space, then persists collapsed state", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Folder tree"));
  const rootFolderName = uniqueName("Root folder");
  const childFolderName = uniqueName("Child folder");
  const boardName = uniqueName("Nested space");
  let boardId: string | undefined;

  try {
    await page.goto(`/projects/${project.id}`);
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { name: project.name, level: 1 }),
    ).toBeVisible();

    await main
      .getByRole("button", { name: `Root actions for ${project.name}` })
      .click();
    await page.getByRole("menuitem", { name: "New folder" }).click();
    let dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "New folder" })).toBeVisible();
    await dialog.getByLabel("Folder name").fill(rootFolderName);
    const createRootResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/folders" &&
        response.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "Create folder" }).click();
    const rootBody = (await (await createRootResponse).json()) as {
      folder: ApiFolder;
    };
    const rootFolder = rootBody.folder;
    await expect(
      main.getByRole("button", { name: `Collapse ${rootFolderName}` }),
    ).toBeVisible();

    await main
      .getByRole("button", { name: `Folder actions for ${rootFolderName}` })
      .click();
    await page.getByRole("menuitem", { name: "New subfolder" }).click();
    dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "New folder" })).toBeVisible();
    await dialog.getByLabel("Folder name").fill(childFolderName);
    const createChildResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/folders" &&
        response.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "Create folder" }).click();
    const childBody = (await (await createChildResponse).json()) as {
      folder: ApiFolder;
    };
    const childFolder = childBody.folder;
    await expect(
      main.getByRole("button", { name: `Collapse ${childFolderName}` }),
    ).toBeVisible();

    await main
      .getByRole("button", { name: `Add space to ${childFolderName}` })
      .click();
    dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: "Create a space" }),
    ).toBeVisible();
    await dialog.getByLabel("Space name").fill(boardName);
    const createBoardResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/boards" &&
        response.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: /Create space/ }).click();
    const boardBody = (await (await createBoardResponse).json()) as {
      board: { id: string; folderId: string | null };
    };
    boardId = boardBody.board.id;
    expect(boardBody.board.folderId).toBe(childFolder.id);
    await expect(page).toHaveURL(new RegExp(`/boards/${boardId}$`));

    await page.goto(`/projects/${project.id}`);
    await expect(
      page
        .locator(`#folder-content-${childFolder.id}`)
        .getByRole("button")
        .filter({ hasText: boardName }),
    ).toBeVisible();

    await main
      .getByRole("button", { name: `Collapse ${childFolderName}` })
      .click();
    await expect(
      main.getByRole("button", { name: `Expand ${childFolderName}` }),
    ).toBeVisible();
    await expect(page.locator(`#folder-content-${childFolder.id}`)).toHaveCount(0);

    await page.reload();
    await expect(
      main.getByRole("button", { name: `Expand ${childFolderName}` }),
    ).toBeVisible();
    await expect(page.locator(`#folder-content-${childFolder.id}`)).toHaveCount(0);

    await main.getByRole("button", { name: "Collapse all" }).click();
    await expect(
      main.getByRole("button", { name: `Expand ${rootFolderName}` }),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: "Expand all" }),
    ).toBeVisible();
    await expect(page.locator(`#folder-content-${rootFolder.id}`)).toHaveCount(0);

    await main.getByRole("button", { name: "Expand all" }).click();
    await expect(
      main.getByRole("button", { name: "Collapse all" }),
    ).toBeVisible();
    await expect(
      page
        .locator(`#folder-content-${childFolder.id}`)
        .getByRole("button")
        .filter({ hasText: boardName }),
    ).toBeVisible();

    await page.reload();
    await expect(
      main.getByRole("button", { name: "Collapse all" }),
    ).toBeVisible();
    await expect(
      page
        .locator(`#folder-content-${childFolder.id}`)
        .getByRole("button")
        .filter({ hasText: boardName }),
    ).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    if (boardId) {
      await page.request.delete(`/api/boards/${boardId}`);
    }
    await deleteProject(page.request, project.id);
  }
});

test("renames and moves a folder, then deletes a parent while promoting its contents", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Folder actions"));
  const parentName = uniqueName("Parent folder");
  const childName = uniqueName("Child folder");
  const peerName = uniqueName("Peer folder");
  const renamedPeer = uniqueName("Moved peer");
  const parentBoardName = uniqueName("Parent space");
  const childBoardName = uniqueName("Child space");

  const parent = await createFolder(page.request, parentName, project.id);
  const child = await createFolder(page.request, childName, project.id, parent.id);
  const peer = await createFolder(page.request, peerName, project.id);
  const parentBoard = await createBoard(page.request, parentBoardName, {
    projectId: project.id,
    folderId: parent.id,
  });
  const childBoard = await createBoard(page.request, childBoardName, {
    projectId: project.id,
    folderId: child.id,
  });

  try {
    await page.goto(`/projects/${project.id}`);
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { name: project.name, level: 1 }),
    ).toBeVisible();

    await main
      .getByRole("button", { name: `Folder actions for ${peerName}` })
      .click();
    await page.getByRole("menuitem", { name: "Rename or move" }).click();
    const settings = page.getByRole("dialog");
    await expect(
      settings.getByRole("heading", { name: "Folder settings" }),
    ).toBeVisible();
    await settings.getByLabel("Name", { exact: true }).fill(renamedPeer);
    await settings.getByLabel("Location").click();
    await page.getByRole("option", { name: parentName, exact: true }).click();

    const renameFolder = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/folders/${peer.id}` &&
        response.request().method() === "PATCH",
    );
    const moveFolder = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/folders/${peer.id}/move` &&
        response.request().method() === "POST",
    );
    await settings.getByRole("button", { name: "Save" }).click();
    expect((await renameFolder).ok()).toBeTruthy();
    expect((await moveFolder).ok()).toBeTruthy();
    await expect(settings).toHaveCount(0);

    await expect(
      page
        .locator(`#folder-content-${parent.id}`)
        .getByRole("button", { name: `Collapse ${renamedPeer}` }),
    ).toBeVisible();

    let detail = await readProjectDetail(page, project.id);
    expect(detail.folders.find((folder) => folder.id === peer.id)).toMatchObject({
      name: renamedPeer,
      parentId: parent.id,
    });

    await main
      .getByRole("button", { name: `Folder actions for ${parentName}` })
      .click();
    await page.getByRole("menuitem", { name: "Delete folder" }).click();
    const deleteDialog = page.getByRole("dialog");
    await expect(
      deleteDialog.getByRole("heading", { name: "Delete folder" }),
    ).toBeVisible();
    await expect(deleteDialog).toContainText(
      "Spaces and subfolders inside it are kept and moved to the project root.",
    );
    const deleteFolderResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/folders/${parent.id}` &&
        response.request().method() === "DELETE",
    );
    await deleteDialog
      .getByRole("button", { name: "Delete folder" })
      .click();
    expect((await deleteFolderResponse).ok()).toBeTruthy();

    await expect(
      main.getByRole("button", { name: `Collapse ${parentName}` }),
    ).toHaveCount(0);
    await expect(
      main.getByRole("button", { name: `Collapse ${childName}` }),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: `Collapse ${renamedPeer}` }),
    ).toBeVisible();
    await expect(
      page
        .locator(`#folder-content-${child.id}`)
        .getByRole("button")
        .filter({ hasText: childBoardName }),
    ).toBeVisible();
    await expect(
      main.getByRole("button").filter({ hasText: parentBoardName }),
    ).toBeVisible();

    detail = await readProjectDetail(page, project.id);
    expect(detail.folders.some((folder) => folder.id === parent.id)).toBe(false);
    expect(detail.folders.find((folder) => folder.id === child.id)?.parentId).toBeNull();
    expect(
      detail.folders.find((folder) => folder.id === peer.id),
    ).toMatchObject({ name: renamedPeer, parentId: null });
    expect(
      detail.boards.find((board) => board.id === parentBoard.id)?.folderId,
    ).toBeNull();
    expect(
      detail.boards.find((board) => board.id === childBoard.id)?.folderId,
    ).toBe(child.id);

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, project.id);
  }
});
