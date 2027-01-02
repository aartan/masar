import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  columnByName,
  createBoard,
  createFolder,
  createTask,
  deleteBoard,
  dragWithMouse,
  emitSyncStatus,
  getBoardDetail,
  installDesktopBridge,
  uniqueName,
} from "./helpers";

test.describe("board workflows", () => {
  test("refreshes an open board when a sync cycle completes", async ({ page }) => {
    await installDesktopBridge(page);
    const boardName = uniqueName("Auto refresh board");
    const taskTitle = uniqueName("Synced task");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, board.id);

      await page.goto(`/boards/${board.id}`);
      await expect(page.getByRole("heading", { name: boardName })).toBeVisible();
      await expect(page.getByRole("button", { name: `Open task: ${taskTitle}` })).toHaveCount(0);

      // Change the backing data without touching this page, then emit the same
      // status transition the Electron sync engine broadcasts.
      await createTask(page.request, board.id, {
        columnId: detail.columns[0]!.id,
        title: taskTitle,
      });
      await emitSyncStatus(page, "syncing");
      await emitSyncStatus(page, "idle");

      await expect(page.getByRole("button", { name: `Open task: ${taskTitle}` })).toBeVisible();
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("shows owner and assignee together in task details", async ({ page }) => {
    const boardName = uniqueName("Owner and assignee");
    const taskTitle = uniqueName("Ownership task");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      await createTask(page.request, boardId, {
        columnId: detail.columns[0]!.id,
        title: taskTitle,
      });

      await installDesktopBridge(page);
      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: `Open task: ${taskTitle}`, exact: true }).click();
      const sheet = page.getByRole("dialog", { name: "Task details" });
      await expect(sheet.getByText("Owner", { exact: true })).toBeVisible();
      await expect(sheet.getByText("Assignee", { exact: true })).toBeVisible();
      await expect(sheet.getByText("Accountable for the outcome")).toBeVisible();
      await expect(sheet.getByText("Responsible for the work")).toBeVisible();
      await expect(sheet.getByText("No owner", { exact: true })).toBeVisible();
      await expect(sheet.getByText("Unassigned", { exact: true })).toBeVisible();
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("creates a board, edits a task, filters, switches views, and searches", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Board");
    const taskTitle = "E2E task";
    const updatedTitle = "E2E task updated";
    let boardId: string | undefined;

    try {
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

      // The overview's create button label depends on whether spaces exist.
      await page
        .getByRole("button", {
          name: /Create your first space|Create another space|New space/,
        })
        .first()
        .click();
      await page.getByLabel("Space name").fill(boardName);
      await page.getByRole("button", { name: /Create space/ }).click();
      await expect(page).toHaveURL(/\/boards\/[0-9a-f-]+$/);
      boardId = page.url().split("/boards/")[1];
      await expect(page.getByRole("heading", { name: boardName })).toBeVisible();

      const todo = page.getByRole("region", { name: "To Do column" });
      await expect(todo).toBeVisible();
      await todo.getByRole("button", { name: "Add task", exact: true }).click();
      await todo.getByPlaceholder("Write a task and press Enter…").fill(taskTitle);
      await todo.getByPlaceholder("Write a task and press Enter…").press("Enter");

      const card = page.getByRole("button", { name: `Open task: ${taskTitle}` });
      await expect(card).toBeVisible();
      await card.click();

      const sheet = page.getByRole("dialog", { name: "Task details" });
      await expect(sheet).toBeVisible();
      const titleBox = sheet.getByRole("textbox", { name: "Task title" });
      await expect(titleBox).toHaveValue(taskTitle);

      await sheet.getByRole("combobox").filter({ hasText: "No priority" }).click();
      await page.getByRole("option", { name: "High" }).click();
      await expect(sheet.getByRole("combobox").filter({ hasText: "High" })).toBeVisible();

      await sheet.getByRole("combobox").filter({ hasText: "No effort" }).click();
      await page.getByRole("option", { name: /^Large\b/ }).click();
      await expect(sheet.getByRole("combobox").filter({ hasText: "Large" })).toBeVisible();

      await sheet.getByRole("button", { name: "Manage" }).click();
      await page.getByPlaceholder("New label").fill("Design");
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await page.keyboard.press("Escape");
      await expect(sheet.getByText("Design", { exact: true })).toBeVisible();

      await sheet.getByPlaceholder("Add a subtask…").fill("Draft copy");
      await sheet.getByRole("button", { name: "Add subtask" }).click();
      const updatedSubtaskTitle = "Draft copy updated";
      await sheet.getByText("Draft copy", { exact: true }).click();
      const subtaskEditor = sheet.getByRole("textbox", {
        name: "Edit subtask Draft copy",
      });
      await subtaskEditor.fill(updatedSubtaskTitle);
      const subtaskRenamePatch = page.waitForResponse(
        (response) =>
          /\/api\/subtasks\/[^/]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === "PATCH",
      );
      await subtaskEditor.press("Enter");
      const subtaskRenameResponse = await subtaskRenamePatch;
      expect(subtaskRenameResponse.ok()).toBe(true);
      expect(
        ((await subtaskRenameResponse.json()) as { subtask: { title: string } }).subtask.title,
      ).toBe(updatedSubtaskTitle);
      const subtaskCheckbox = sheet.getByRole("checkbox", {
        name: `Subtask: ${updatedSubtaskTitle}`,
      });
      await expect(subtaskCheckbox).toBeVisible();
      const subtaskPatch = page.waitForResponse(
        (response) =>
          /\/api\/subtasks\/[^/]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === "PATCH",
      );
      await subtaskCheckbox.click();
      await subtaskPatch;
      await expect(subtaskCheckbox).toBeChecked();
      await expect(sheet.getByText("1/1", { exact: true })).toBeVisible();

      const commentBox = sheet.getByPlaceholder("Leave a comment…");
      await commentBox.fill("Ready for review.");
      await sheet.getByRole("button", { name: "Comment", exact: true }).click();
      await expect(commentBox).toHaveValue("");
      await expect(sheet.getByText("Ready for review.", { exact: true })).toBeVisible();

      const patch = page.waitForResponse(
        (response) =>
          /\/api\/tasks\/[^/]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === "PATCH",
      );
      await titleBox.fill(updatedTitle);
      await titleBox.press("Enter");
      const patchResponse = await patch;
      expect(patchResponse.ok()).toBe(true);
      const patched = (await patchResponse.json()) as { task: { title: string } };
      expect(patched.task.title).toBe(updatedTitle);
      await sheet.getByRole("button", { name: "Close task details" }).click();

      await expect(page.getByRole("button", { name: `Open task: ${updatedTitle}` })).toBeVisible();
      await expect(
        page
          .getByRole("button", { name: `Open task: ${updatedTitle}` })
          .getByLabel("Large, 5 Points"),
      ).toBeVisible();

      await page.reload();
      await page.getByRole("button", { name: `Open task: ${updatedTitle}` }).click();
      const reopened = page.getByRole("dialog", { name: "Task details" });
      await expect(reopened.getByText(updatedSubtaskTitle, { exact: true })).toBeVisible();
      await expect(
        reopened.getByRole("checkbox", {
          name: `Subtask: ${updatedSubtaskTitle}`,
        }),
      ).toBeChecked();
      await expect(reopened.getByText("Ready for review.", { exact: true })).toBeVisible();
      await expect(reopened.getByRole("combobox").filter({ hasText: "High" })).toBeVisible();
      await expect(reopened.getByRole("combobox").filter({ hasText: "Large" })).toBeVisible();
      await expect(reopened.getByText("Design", { exact: true })).toBeVisible();
      await reopened.getByRole("button", { name: "Close task details" }).click();

      await page.getByRole("button", { name: "Priority", exact: true }).click();
      await page.getByRole("menuitemcheckbox", { name: /High/ }).click();
      await page.keyboard.press("Escape");
      await expect(page.getByText("1 of 1", { exact: true })).toBeVisible();
      await page
        .getByRole("toolbar", { name: "Space filters" })
        .getByRole("button", { name: /^Clear/ })
        .click();

      await page.getByRole("button", { name: "List", exact: true }).click();
      await page.getByRole("button", { name: `Open task: ${updatedTitle}` }).click();
      await expect(page.getByRole("dialog", { name: "Task details" })).toBeVisible();
      await page.getByRole("button", { name: "Close task details" }).click();
      await page.getByRole("button", { name: "Kanban", exact: true }).click();

      await page.keyboard.press("Control+k");
      const search = page.getByRole("textbox", { name: "Search tasks and spaces" });
      await expect(search).toBeVisible();
      await search.fill("E2E task updated");
      const option = page.getByRole("option", { name: /E2E task updated/ });
      await expect(option).toBeVisible();
      await option.click();
      await expect(page).toHaveURL(/\?task=/);
      await expect(page.getByRole("dialog", { name: "Task details" })).toBeVisible();
      await page.getByRole("button", { name: "Close task details" }).click();

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("manages labels from project settings", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Labels");
    const taskTitle = "Label target";
    const labelName = uniqueName("Design");
    const renamedLabel = `${labelName} updated`;
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      await createTask(page.request, boardId, {
        columnId: todo.id,
        title: taskTitle,
      });

      await page.goto(`/projects/${board.projectId}`);
      await page.getByRole("button", { name: "Project actions" }).click();
      await page.getByRole("menuitem", { name: "Project settings" }).click();

      const settings = page.getByRole("dialog", { name: "Project settings" });
      await expect(settings).toBeVisible();
      await settings.getByRole("button", { name: "Manage" }).click();

      const createLabel = page.waitForResponse(
        (response) =>
          /\/api\/projects\/[^/]+\/labels$/.test(new URL(response.url()).pathname) &&
          response.request().method() === "POST",
      );
      await page.getByPlaceholder("New label").fill(labelName);
      await page.getByRole("button", { name: "Add", exact: true }).click();
      expect((await createLabel).ok()).toBe(true);

      await page.getByRole("button", { name: `Edit label ${labelName}` }).click();
      await page.getByRole("textbox", { name: "Label name", exact: true }).fill(renamedLabel);
      await page.getByRole("button", { name: "Color violet" }).first().click();
      const updateLabel = page.waitForResponse(
        (response) =>
          /\/api\/labels\/[^/]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === "PATCH",
      );
      await page.getByRole("button", { name: "Save label" }).click();
      const updateResponse = await updateLabel;
      expect(updateResponse.ok()).toBe(true);
      expect(((await updateResponse.json()) as { label: { color: string } }).label.color).toBe(
        "violet",
      );

      await page.keyboard.press("Escape");
      await expect(settings.getByText(renamedLabel, { exact: true })).toBeVisible();

      await settings.getByRole("button", { name: "Close" }).click();
      await expect(settings).toHaveCount(0);

      // The project label is available on every space of the project.
      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: `Open task: ${taskTitle}` }).click();
      const sheet = page.getByRole("dialog", { name: "Task details" });
      await sheet.getByRole("button", { name: "Manage" }).click();
      await page.getByRole("button", { name: renamedLabel, exact: true }).click();
      await page.keyboard.press("Escape");
      await expect(sheet.getByText(renamedLabel, { exact: true })).toBeVisible();
      await sheet.getByRole("button", { name: "Close task details" }).click();

      const card = page.getByRole("button", { name: `Open task: ${taskTitle}` });
      await expect(card.getByText(renamedLabel, { exact: true })).toBeVisible();

      await page.goto(`/projects/${board.projectId}`);
      await page.getByRole("button", { name: "Project actions" }).click();
      await page.getByRole("menuitem", { name: "Project settings" }).click();
      const reopenedSettings = page.getByRole("dialog", {
        name: "Project settings",
      });
      await reopenedSettings.getByRole("button", { name: "Manage" }).click();
      await page.getByRole("button", { name: `Delete label ${renamedLabel}` }).click();
      const confirm = page.getByRole("alertdialog");
      await expect(confirm.getByText(`Delete ${renamedLabel}?`)).toBeVisible();
      const deleteLabel = page.waitForResponse(
        (response) =>
          /\/api\/labels\/[^/]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === "DELETE",
      );
      await confirm.getByRole("button", { name: "Delete label" }).click();
      expect((await deleteLabel).ok()).toBe(true);
      await expect(page.getByRole("button", { name: `Delete label ${renamedLabel}` })).toHaveCount(
        0,
      );
      await expect(reopenedSettings.getByText(renamedLabel, { exact: true })).toHaveCount(0);
      await expect(confirm).toHaveCount(0);

      await page.keyboard.press("Escape");
      await expect(page.getByPlaceholder("New label")).toHaveCount(0);
      await reopenedSettings.getByRole("button", { name: "Close" }).click();
      await expect(reopenedSettings).toHaveCount(0);

      await page.goto(`/boards/${boardId}`);
      await expect(
        page
          .getByRole("button", { name: `Open task: ${taskTitle}` })
          .getByText(renamedLabel, { exact: true }),
      ).toHaveCount(0);
      await page.getByRole("button", { name: "Labels", exact: true }).click();
      const labelMenu = page.getByRole("menu", { name: "Labels" });
      await expect(labelMenu.getByRole("menuitemcheckbox", { name: renamedLabel })).toHaveCount(0);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("manages global labels from the sidebar and assigns them to tasks", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Global Labels");
    const taskTitle = "Global label target";
    const labelName = uniqueName("Workspace");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      await createTask(page.request, boardId, {
        columnId: todo.id,
        title: taskTitle,
      });
      // A project label makes the picker show its scope groups.
      const projectLabelResponse = await page.request.post(
        `/api/projects/${board.projectId}/labels`,
        { data: { name: uniqueName("Project side"), color: "sage" } },
      );
      expect(projectLabelResponse.ok()).toBe(true);
      const projectLabelId = ((await projectLabelResponse.json()) as { label: { id: string } })
        .label.id;

      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: /Settings menu/ }).click();
      await page.getByRole("menuitem", { name: "Workspace labels" }).click();

      const dialog = page.getByRole("dialog", { name: "Workspace labels" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Manage" }).click();

      const createLabel = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/labels" &&
          response.request().method() === "POST",
      );
      await page.getByPlaceholder("New label").fill(labelName);
      await page.getByRole("button", { name: "Add", exact: true }).click();
      expect((await createLabel).ok()).toBe(true);

      await page.keyboard.press("Escape");
      await expect(dialog.getByText(labelName, { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Close" }).click();

      // Reload so the board picks up the new global label in its context.
      await page.reload();

      // The global label is selectable from the task picker's Global group.
      await page.getByRole("button", { name: `Open task: ${taskTitle}` }).click();
      const sheet = page.getByRole("dialog", { name: "Task details" });
      await sheet.getByRole("button", { name: "Manage" }).click();
      await expect(page.getByText("Global", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: labelName, exact: true }).click();
      await page.keyboard.press("Escape");
      await expect(sheet.getByText(labelName, { exact: true })).toBeVisible();
      await sheet.getByRole("button", { name: "Close task details" }).click();

      const card = page.getByRole("button", { name: `Open task: ${taskTitle}` });
      await expect(card.getByText(labelName, { exact: true })).toBeVisible();

      // Clean up through the workspace dialog.
      await page.getByRole("button", { name: /Settings menu/ }).click();
      await page.getByRole("menuitem", { name: "Workspace labels" }).click();
      const reopened = page.getByRole("dialog", { name: "Workspace labels" });
      await reopened.getByRole("button", { name: "Manage" }).click();
      await page.getByRole("button", { name: `Delete label ${labelName}` }).click();
      const confirm = page.getByRole("alertdialog");
      await confirm.getByRole("button", { name: "Delete label" }).click();
      await expect(page.getByRole("button", { name: `Delete label ${labelName}` })).toHaveCount(0);

      await page.request.delete(`/api/labels/${projectLabelId}`);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("persists rapid consecutive moves across columns", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Rapid");
    const taskTitle = "Rapid card";
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      await createTask(page.request, boardId, {
        columnId: todo.id,
        title: taskTitle,
      });

      await page.goto(`/boards/${boardId}`);
      const card = page.getByRole("button", { name: `Open task: ${taskTitle}` });
      await expect(card).toBeVisible();

      const dropInto = async (
        source: { x: number; y: number; width: number },
        target: { x: number; y: number; width: number },
      ) => {
        await page.mouse.move(source.x + source.width / 2, source.y + 36);
        await page.mouse.down();
        await page.mouse.move(source.x + source.width / 2 + 10, source.y + 46, {
          steps: 4,
        });
        await page.mouse.move(target.x + target.width / 2, target.y + 260, { steps: 24 });
        await page.mouse.up();
      };

      // Each move is saved as its own reorder request.
      const firstReorder = page.waitForResponse(
        (response) =>
          response.url().includes("/tasks/reorder") && response.request().method() === "POST",
      );
      const inProgressRegion = page.getByRole("region", {
        name: "In Progress column",
      });
      const cardBox = await card.boundingBox();
      const inProgressBox = await inProgressRegion.boundingBox();
      if (!cardBox || !inProgressBox) throw new Error("Missing drag geometry");
      await dropInto(cardBox, inProgressBox);
      expect((await firstReorder).ok()).toBeTruthy();

      const movedCard = inProgressRegion.getByRole("button", {
        name: `Open task: ${taskTitle}`,
      });
      await expect(movedCard).toBeVisible();
      await expect(page.getByText("Moved to In Progress")).toBeVisible();

      const secondReorder = page.waitForResponse(
        (response) =>
          response.url().includes("/tasks/reorder") && response.request().method() === "POST",
      );
      const reviewRegion = page.getByRole("region", {
        name: "In Review column",
      });
      // The board scrolls horizontally; bring the target column fully into
      // view so dnd-kit auto-scroll cannot shift columns under the pointer.
      await reviewRegion.scrollIntoViewIfNeeded();
      const movedBox = await movedCard.boundingBox();
      const reviewBox = await reviewRegion.boundingBox();
      if (!movedBox || !reviewBox) throw new Error("Missing drag geometry");
      await dropInto(movedBox, reviewBox);
      expect((await secondReorder).ok()).toBeTruthy();

      await expect(
        reviewRegion.getByRole("button", { name: `Open task: ${taskTitle}` }),
      ).toBeVisible();

      await page.reload();
      await expect(
        page
          .getByRole("region", { name: "In Review column" })
          .getByRole("button", { name: `Open task: ${taskTitle}` }),
      ).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("reorders a task within the same column", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Reorder");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const first = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "First task",
      });
      const second = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Second task",
      });
      const third = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Third task",
      });

      await page.goto(`/boards/${boardId}`);
      const todoRegion = page.getByRole("region", { name: "To Do column" });
      const cardOrder = () =>
        todoRegion
          .locator("[data-task-id]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id")));

      await expect(todoRegion.locator("[data-task-id]")).toHaveCount(3);
      expect(await cardOrder()).toEqual([first.id, second.id, third.id]);

      const firstBox = await page
        .getByRole("button", { name: "Open task: First task" })
        .boundingBox();
      const secondBox = await page
        .getByRole("button", { name: "Open task: Second task" })
        .boundingBox();
      if (!firstBox || !secondBox) throw new Error("Missing drag geometry");

      const saved = page.waitForResponse(
        (response) =>
          response.url().includes("/tasks/reorder") && response.request().method() === "POST",
      );
      await page.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y + 24);
      await page.mouse.down();
      await page.mouse.move(firstBox.x + firstBox.width / 2 + 10, firstBox.y + 34, { steps: 4 });
      await page.mouse.move(secondBox.x + secondBox.width / 2, secondBox.y + secondBox.height / 2, {
        steps: 20,
      });
      await page.mouse.up();
      await saved;

      await expect.poll(cardOrder).toEqual([second.id, first.id, third.id]);

      await page.reload();
      await expect(todoRegion.locator("[data-task-id]")).toHaveCount(3);
      expect(await cardOrder()).toEqual([second.id, first.id, third.id]);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("keeps a reordered board's sort preference across navigation and reloads", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Reorder navigation");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const alpha = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Alpha task",
        dueDate: "2026-01-01",
      });
      const beta = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Beta task",
        dueDate: "2026-02-01",
      });
      const gamma = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Gamma task",
        dueDate: "2026-03-01",
      });

      // Model Electron main persistence: userData survives a reload, while the
      // renderer's initialBoardSorts snapshot stays fixed until that reload.
      await installDesktopBridge(page);
      await page.addInitScript(
        ({ id }) => {
          const key = "__masarE2EBoardSorts";
          let stored: Record<string, unknown> = {};
          try {
            stored = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
          } catch {
            stored = {};
          }
          if (!stored[id]) stored[id] = { sort: "due", sortDirection: "asc" };
          localStorage.setItem(key, JSON.stringify(stored));
          const bridge = (
            window as unknown as {
              masarDesktop: {
                initialBoardSorts: Record<string, unknown>;
                setBoardSort: (boardId: string, preference: unknown) => Promise<void>;
              };
            }
          ).masarDesktop;
          bridge.initialBoardSorts = stored;
          bridge.setBoardSort = async (changedBoardId, preference) => {
            const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<
              string,
              unknown
            >;
            current[changedBoardId] = preference;
            localStorage.setItem(key, JSON.stringify(current));
          };
        },
        { id: boardId },
      );

      await page.goto(`/boards/${boardId}`);
      const todoRegion = page.getByRole("region", { name: "To Do column" });
      const sortButton = page.getByRole("button", { name: "Sort tasks" });
      const cardOrder = () =>
        todoRegion
          .locator("[data-task-id]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id")));

      await expect(sortButton).toContainText("Due date");
      await expect.poll(cardOrder).toEqual([alpha.id, beta.id, gamma.id]);

      await sortButton.click();
      await page.getByRole("menuitemradio", { name: "Manual" }).click();
      await expect(sortButton).toContainText("Manual");

      const dragCard = async (sourceTitle: string, targetTitle: string) => {
        const sourceBox = await page
          .getByRole("button", { name: `Open task: ${sourceTitle}` })
          .boundingBox();
        const targetBox = await page
          .getByRole("button", { name: `Open task: ${targetTitle}` })
          .boundingBox();
        if (!sourceBox || !targetBox) throw new Error("Missing drag geometry");
        const saved = page.waitForResponse(
          (response) =>
            response.url().includes("/tasks/reorder") && response.request().method() === "POST",
        );
        await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + 24);
        await page.mouse.down();
        await page.mouse.move(sourceBox.x + sourceBox.width / 2 + 10, sourceBox.y + 34, {
          steps: 4,
        });
        await page.mouse.move(
          targetBox.x + targetBox.width / 2,
          targetBox.y + targetBox.height / 2,
          { steps: 20 },
        );
        await page.mouse.up();
        expect((await saved).ok()).toBeTruthy();
      };

      await dragCard("Gamma task", "Alpha task");
      await expect.poll(cardOrder).toEqual([gamma.id, alpha.id, beta.id]);
      await dragCard("Alpha task", "Beta task");
      await expect.poll(cardOrder).toEqual([gamma.id, beta.id, alpha.id]);

      await page.getByRole("link", { name: "Workspace" }).click();
      await expect(page).toHaveURL(/\/$/);
      await page
        .locator("aside#workspace-sidebar")
        .getByRole("link", { name: new RegExp(boardName) })
        .click();
      await expect(page).toHaveURL(new RegExp(`/boards/${boardId}$`));
      await expect(sortButton).toContainText("Manual");
      await expect.poll(cardOrder).toEqual([gamma.id, beta.id, alpha.id]);

      await page.reload();
      await expect(sortButton).toContainText("Manual");
      await expect.poll(cardOrder).toEqual([gamma.id, beta.id, alpha.id]);
      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("moves cards between columns under every sort order", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Sorted drag");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const inProgress = columnByName(detail.columns, "In Progress");

      // Creation order doubles as the "newest" sort order: Zulu, Yankee, Xray,
      // Foxtrot, Golf in To Do; Whiskey and Victor in In Progress.
      const zulu = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Zulu",
        priority: "urgent",
        dueDate: "2026-08-10",
        complexity: "M",
      });
      const yankee = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Yankee",
        priority: "high",
        dueDate: null,
        complexity: "XL",
      });
      const xray = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Xray",
        priority: "none",
        dueDate: "2026-08-05",
        complexity: "S",
      });
      const foxtrot = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Foxtrot",
        priority: "high",
        dueDate: "2026-08-08",
        complexity: "L",
      });
      const golf = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Golf",
        priority: "low",
        dueDate: "2026-08-12",
        complexity: "S",
      });
      const whiskey = await createTask(page.request, boardId, {
        columnId: inProgress.id,
        title: "Whiskey",
        priority: "low",
        dueDate: "2026-08-01",
        complexity: "XS",
      });
      const victor = await createTask(page.request, boardId, {
        columnId: inProgress.id,
        title: "Victor",
        priority: "medium",
        dueDate: "2026-08-20",
        complexity: "M",
      });

      await page.goto(`/boards/${boardId}`);
      const inProgressRegion = page.getByRole("region", { name: "In Progress column" });
      const inProgressOrder = () =>
        inProgressRegion
          .locator("[data-task-id]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id")));

      async function chooseSort(label: string) {
        await page.getByRole("button", { name: "Sort tasks" }).click();
        await page.getByRole("menuitemradio", { name: label }).click();
      }

      async function dragCardToInProgress(title: string) {
        const reorder = page.waitForResponse(
          (response) =>
            response.url().includes("/tasks/reorder") && response.request().method() === "POST",
        );
        await inProgressRegion.scrollIntoViewIfNeeded();
        await dragWithMouse(
          page,
          page.getByRole("button", { name: `Open task: ${title}`, exact: true }),
          inProgressRegion,
        );
        const saved = await reorder;
        expect(saved.ok()).toBeTruthy();
      }

      // The direction toggle is disabled while the manual order is active.
      const directionToggle = page.getByRole("button", { name: /Sorted (ascending|descending)/ });
      await expect(directionToggle).toBeDisabled();

      // Due date: Zulu (Aug 10) lands between Whiskey (Aug 1) and Victor (Aug 20).
      await chooseSort("Due date");
      await dragCardToInProgress("Zulu");
      expect(await inProgressOrder()).toEqual([whiskey.id, zulu.id, victor.id]);
      await expect(directionToggle).toBeEnabled();

      // Priority: Xray (no priority) lands after Whiskey (low).
      await chooseSort("Priority");
      await dragCardToInProgress("Xray");
      expect(await inProgressOrder()).toEqual([zulu.id, victor.id, whiskey.id, xray.id]);

      // Newest first: Yankee (2nd created) lands between Xray (3rd) and Zulu (1st).
      await chooseSort("Newest first");
      await dragCardToInProgress("Yankee");
      expect(await inProgressOrder()).toEqual([victor.id, whiskey.id, xray.id, yankee.id, zulu.id]);

      // Effort (largest first): Foxtrot (L) lands between Yankee (XL) and
      // Victor (M, later due than Zulu's equal M).
      await chooseSort("Effort");
      await dragCardToInProgress("Foxtrot");
      expect(await inProgressOrder()).toEqual([
        yankee.id,
        foxtrot.id,
        victor.id,
        zulu.id,
        xray.id,
        whiskey.id,
      ]);

      // Flipping the direction reverses the sort: smallest effort first.
      await expect(directionToggle).toHaveAttribute("aria-label", "Sorted descending");
      await directionToggle.click();
      await expect(directionToggle).toHaveAttribute("aria-label", "Sorted ascending");
      expect(await inProgressOrder()).toEqual([
        whiskey.id,
        xray.id,
        zulu.id,
        victor.id,
        foxtrot.id,
        yankee.id,
      ]);

      // Within-column drags are no-ops while cards are sorted automatically.
      const beforeSameColumn = await inProgressOrder();
      await dragWithMouse(
        page,
        page.getByRole("button", { name: "Open task: Victor", exact: true }),
        inProgressRegion,
      );
      expect(await inProgressOrder()).toEqual(beforeSameColumn);

      // The card menu's "Move to column" follows the active sort too.
      await page.getByRole("button", { name: "Task actions for Golf" }).click();
      await page.getByRole("menuitem", { name: "Move to column" }).hover();
      const reorder = page.waitForResponse(
        (response) =>
          response.url().includes("/tasks/reorder") && response.request().method() === "POST",
      );
      await page.getByRole("menuitem", { name: "In Progress", exact: true }).click();
      expect((await reorder).ok()).toBeTruthy();
      expect(await inProgressOrder()).toEqual([
        whiskey.id,
        xray.id,
        golf.id,
        zulu.id,
        victor.id,
        foxtrot.id,
        yankee.id,
      ]);

      await page.reload();
      // The selected sort and its direction survive the reload.
      await expect(page.getByRole("button", { name: "Sort tasks" })).toContainText("Effort");
      await expect(directionToggle).toHaveAttribute("aria-label", "Sorted ascending");
      await expect(inProgressRegion.locator("[data-task-id]")).toHaveCount(7);
      expect(await inProgressOrder()).toEqual([
        whiskey.id,
        xray.id,
        golf.id,
        zulu.id,
        victor.id,
        foxtrot.id,
        yankee.id,
      ]);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("persists the selected sort option and direction across reloads", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Sort persistence");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");

      // Effort descending puts XL before S; flipping the direction reverses it.
      const big = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Big task",
        complexity: "XL",
      });
      const small = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Small task",
        complexity: "S",
      });

      await page.goto(`/boards/${boardId}`);
      const todoRegion = page.getByRole("region", { name: "To Do column" });
      const cardOrder = () =>
        todoRegion
          .locator("[data-task-id]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id")));

      await page.getByRole("button", { name: "Sort tasks" }).click();
      await page.getByRole("menuitemradio", { name: "Effort" }).click();
      // Effort starts largest-first.
      await expect.poll(cardOrder).toEqual([big.id, small.id]);

      const directionToggle = page.getByRole("button", { name: /Sorted (ascending|descending)/ });
      await expect(directionToggle).toHaveAttribute("aria-label", "Sorted descending");
      await directionToggle.click();
      await expect(directionToggle).toHaveAttribute("aria-label", "Sorted ascending");
      await expect.poll(cardOrder).toEqual([small.id, big.id]);

      await page.reload();
      await expect(page.getByRole("button", { name: "Sort tasks" })).toContainText("Effort");
      await expect(directionToggle).toHaveAttribute("aria-label", "Sorted ascending");
      await expect.poll(cardOrder).toEqual([small.id, big.id]);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("does not crash when hovering a card over the target column under a sort", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Sorted hover");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const inProgress = columnByName(detail.columns, "In Progress");

      // Creation order (and therefore stored positions) runs against the due
      // dates, so the sorted display order differs from the position order —
      // the shape that made dnd-kit re-measure its sortable contexts in a
      // loop and crash the board while a card hovered the target column.
      const late = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Late card",
        priority: "low",
        dueDate: "2026-08-10",
      });
      const early = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Early card",
        priority: "medium",
        dueDate: "2026-08-01",
      });
      const mid = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "Mid card",
        priority: "high",
        dueDate: "2026-08-05",
      });
      const firstInProgress = await createTask(page.request, boardId, {
        columnId: inProgress.id,
        title: "First target",
        priority: "none",
        dueDate: "2026-07-25",
      });
      const lastInProgress = await createTask(page.request, boardId, {
        columnId: inProgress.id,
        title: "Last target",
        priority: "urgent",
        dueDate: "2026-08-20",
      });

      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: "Sort tasks" }).click();
      await page.getByRole("menuitemradio", { name: "Due date" }).click();

      const inProgressRegion = page.getByRole("region", { name: "In Progress column" });
      const inProgressOrder = () =>
        inProgressRegion
          .locator("[data-task-id]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id")));

      // "Early card" is the first card in To Do under the due-date sort.
      const sourceBox = await page
        .getByRole("button", { name: "Open task: Early card", exact: true })
        .boundingBox();
      const firstTargetBox = await page
        .getByRole("button", { name: "Open task: First target", exact: true })
        .boundingBox();
      if (!sourceBox || !firstTargetBox) throw new Error("Missing drag geometry");

      const reorder = page.waitForResponse(
        (response) =>
          response.url().includes("/tasks/reorder") && response.request().method() === "POST",
      );
      await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + 24);
      await page.mouse.down();
      await page.mouse.move(sourceBox.x + sourceBox.width / 2 + 10, sourceBox.y + 34, {
        steps: 4,
      });
      // Hover over a card in the target column and hold: the exact sequence
      // that used to crash the board before the drop.
      await page.mouse.move(firstTargetBox.x + firstTargetBox.width / 2, firstTargetBox.y + 24, {
        steps: 20,
      });
      await page.waitForTimeout(300);
      await page.mouse.up();
      const saved = await reorder;
      expect(saved.ok()).toBeTruthy();

      await expect(page.getByText("Something went wrong")).toHaveCount(0);

      // The card lands at its due-date slot, not at the drop point.
      expect(await inProgressOrder()).toEqual([firstInProgress.id, early.id, lastInProgress.id]);

      await page.reload();
      await expect(inProgressRegion.locator("[data-task-id]")).toHaveCount(3);
      // The sort choice persists across the reload.
      await expect(page.getByRole("button", { name: "Sort tasks" })).toContainText("Due date");
      await expect.poll(inProgressOrder).toEqual([firstInProgress.id, early.id, lastInProgress.id]);

      // The leftover cards keep their sorted display order.
      await expect
        .poll(() =>
          page
            .getByRole("region", { name: "To Do column" })
            .locator("[data-task-id]")
            .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id"))),
        )
        .toEqual([mid.id, late.id]);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("confirms destructive actions before deleting tasks and boards", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Delete");
    const taskTitle = "Delete me";
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      await createTask(page.request, boardId, { columnId: todo.id, title: taskTitle });

      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: `Task actions for ${taskTitle}` }).click();
      await page.getByRole("menuitem", { name: "Delete task" }).click();
      const taskDialog = page.getByRole("alertdialog");
      await expect(taskDialog.getByText("Delete this task?")).toBeVisible();
      await taskDialog.getByRole("button", { name: "Delete task" }).click();
      await expect(page.getByRole("button", { name: `Open task: ${taskTitle}` })).toHaveCount(0);

      await page.getByRole("button", { name: "Space actions" }).click();
      await page.getByRole("menuitem", { name: "Delete space" }).click();
      const boardDialog = page.getByRole("alertdialog");
      await expect(boardDialog.getByText(`Delete ${boardName}?`)).toBeVisible();
      await boardDialog.getByRole("button", { name: "Delete space" }).click();
      await expect(page).toHaveURL("/");
      await expect(page.getByRole("link", { name: boardName })).toHaveCount(0);

      boardId = undefined;
      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("dashboard reflects live workspace data", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Stats");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const done = columnByName(detail.columns, "Done");
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const dueSoon = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: "E2E due soon",
        priority: "high",
        dueDate: tomorrow,
      });
      const completed = await createTask(page.request, boardId, {
        columnId: done.id,
        title: "E2E completed",
      });

      await page.goto("/");
      const main = page.getByRole("main");
      await expect(main.getByText("Active spaces")).toBeVisible();
      const boardProgress = main
        .locator(`a[href="/boards/${boardId}"]`)
        .filter({ hasText: boardName });
      await expect(boardProgress).toContainText("1/2");
      await expect(boardProgress).toContainText("50%");
      await expect(
        main.locator(`a[href="/boards/${boardId}?task=${dueSoon.id}"]`).first(),
      ).toContainText("E2E due soon");
      await expect(
        main.locator(`a[href="/boards/${boardId}?task=${completed.id}"]`).first(),
      ).toContainText("E2E completed");

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("edits and clears a task due date with persistence", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Due Date");
    const taskTitle = "Due date task";
    const dueDate = "2030-06-15";
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const task = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: taskTitle,
      });

      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: `Open task: ${taskTitle}`, exact: true }).click();
      const sheet = page.getByRole("dialog", { name: "Task details" });
      await expect(sheet).toBeVisible();
      const dueInput = sheet.getByLabel("Due date", { exact: true });
      await expect(dueInput).toHaveValue("");

      const setDuePatch = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/tasks/${task.id}` &&
          response.request().method() === "PATCH",
      );
      await dueInput.fill(dueDate);
      const setDueResponse = await setDuePatch;
      expect(setDueResponse.ok()).toBe(true);
      expect(setDueResponse.request().postDataJSON()).toMatchObject({ dueDate });
      expect(
        ((await setDueResponse.json()) as { task: { dueDate: string | null } }).task.dueDate,
      ).toBe(dueDate);
      await expect(dueInput).toHaveValue(dueDate);
      await expect(sheet.getByRole("button", { name: "Clear due date" })).toBeVisible();
      await expect
        .poll(async () => {
          const response = await page.request.get(`/api/tasks/${task.id}`);
          const body = (await response.json()) as {
            task: { dueDate: string | null };
          };
          return body.task.dueDate;
        })
        .toBe(dueDate);

      await sheet.getByRole("button", { name: "Close task details" }).click();
      await expect(sheet).toHaveCount(0);
      const card = page.getByRole("button", {
        name: `Open task: ${taskTitle}`,
        exact: true,
      });
      await expect(card.locator(`[title="Due ${dueDate}"]`)).toBeVisible();

      await page.reload();
      await expect(card.locator(`[title="Due ${dueDate}"]`)).toBeVisible();
      await card.click();
      await expect(sheet).toBeVisible();
      await expect(dueInput).toHaveValue(dueDate);
      await expect(sheet.getByRole("button", { name: "Clear due date" })).toBeVisible();

      const clearDuePatch = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/tasks/${task.id}` &&
          response.request().method() === "PATCH",
      );
      await sheet.getByRole("button", { name: "Clear due date" }).click();
      const clearDueResponse = await clearDuePatch;
      expect(clearDueResponse.ok()).toBe(true);
      expect(clearDueResponse.request().postDataJSON()).toMatchObject({
        dueDate: null,
      });
      expect(
        (
          (await clearDueResponse.json()) as {
            task: { dueDate: string | null };
          }
        ).task.dueDate,
      ).toBeNull();
      await expect(dueInput).toHaveValue("");
      await expect(sheet.getByRole("button", { name: "Clear due date" })).toHaveCount(0);
      await expect
        .poll(async () => {
          const response = await page.request.get(`/api/tasks/${task.id}`);
          const body = (await response.json()) as {
            task: { dueDate: string | null };
          };
          return body.task.dueDate;
        })
        .toBeNull();

      await sheet.getByRole("button", { name: "Close task details" }).click();
      await expect(card.locator(`[title="Due ${dueDate}"]`)).toHaveCount(0);
      await page.reload();
      await expect(card).toBeVisible();
      await expect(card.locator(`[title="Due ${dueDate}"]`)).toHaveCount(0);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("duplicates a task from the task actions menu", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Duplicate");
    const taskTitle = "Duplicate source";
    const dueDate = "2030-07-04";
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const task = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: taskTitle,
        priority: "high",
        dueDate,
      });

      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: `Open task: ${taskTitle}`, exact: true }).click();
      const sheet = page.getByRole("dialog", { name: "Task details" });
      await expect(sheet).toBeVisible();

      const duplicateResponsePromise = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/tasks/${task.id}/duplicate` &&
          response.request().method() === "POST",
      );
      await sheet.getByRole("button", { name: "Task actions" }).click();
      await page.getByRole("menuitem", { name: "Duplicate task", exact: true }).click();
      const duplicateResponse = await duplicateResponsePromise;
      expect(duplicateResponse.status()).toBe(201);
      const copyTitle = `${taskTitle} (copy)`;
      const duplicated = (await duplicateResponse.json()) as {
        task: {
          id: string;
          title: string;
          columnId: string;
          priority: string;
          dueDate: string | null;
        };
      };
      expect(duplicated.task.id).not.toBe(task.id);
      expect(duplicated.task.title).toBe(copyTitle);
      expect(duplicated.task.columnId).toBe(todo.id);
      expect(duplicated.task.priority).toBe("high");
      expect(duplicated.task.dueDate).toBe(dueDate);
      await expect(page.getByText("Task duplicated", { exact: true })).toBeVisible();
      await expect(
        page.locator("[data-sonner-toast]").filter({ hasText: "Task duplicated" }),
      ).toContainText(copyTitle);

      await sheet.getByRole("button", { name: "Close task details" }).click();
      await expect(sheet).toHaveCount(0);
      const copyCard = page.getByRole("button", {
        name: `Open task: ${copyTitle}`,
        exact: true,
      });
      await expect(copyCard).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: `Open task: ${taskTitle}`,
          exact: true,
        }),
      ).toBeVisible();
      await expect
        .poll(async () =>
          (await getBoardDetail(page.request, boardId)).tasks.some(
            (item) => item.title === copyTitle,
          ),
        )
        .toBe(true);

      await page.reload();
      await expect(copyCard).toBeVisible();
      const copiedDetail = await page.request.get(`/api/tasks/${duplicated.task.id}`);
      expect(copiedDetail.ok()).toBeTruthy();
      expect(
        (
          (await copiedDetail.json()) as {
            task: { dueDate: string | null; priority: string };
          }
        ).task,
      ).toMatchObject({ dueDate, priority: "high" });

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("moves a task between columns from the task detail sheet", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Status Move");
    const taskTitle = "Status move task";
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const inProgress = columnByName(detail.columns, "In Progress");
      const task = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: taskTitle,
      });

      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: `Open task: ${taskTitle}`, exact: true }).click();
      const sheet = page.getByRole("dialog", { name: "Task details" });
      await expect(sheet).toBeVisible();
      const statusSelect = sheet.getByRole("combobox").filter({ hasText: "To Do" });
      await expect(statusSelect).toBeVisible();

      const movePatch = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/tasks/${task.id}` &&
          response.request().method() === "PATCH",
      );
      await statusSelect.click();
      await page.getByRole("option", { name: "In Progress", exact: true }).click();
      const moveResponse = await movePatch;
      expect(moveResponse.ok()).toBe(true);
      expect(moveResponse.request().postDataJSON()).toMatchObject({
        columnId: inProgress.id,
      });
      expect(((await moveResponse.json()) as { task: { columnId: string } }).task.columnId).toBe(
        inProgress.id,
      );
      await expect(page.getByText("Moved to In Progress", { exact: true })).toBeVisible();
      await expect(sheet.getByRole("combobox").filter({ hasText: "In Progress" })).toBeVisible();

      await sheet.getByRole("button", { name: "Close task details" }).click();
      await expect(sheet).toHaveCount(0);
      const inProgressRegion = page.getByRole("region", {
        name: "In Progress column",
      });
      const movedCard = inProgressRegion.getByRole("button", {
        name: `Open task: ${taskTitle}`,
        exact: true,
      });
      await expect(movedCard).toBeVisible();
      await expect(
        page.getByRole("region", { name: "To Do column" }).getByRole("button", {
          name: `Open task: ${taskTitle}`,
          exact: true,
        }),
      ).toHaveCount(0);
      await expect
        .poll(async () => {
          const current = await getBoardDetail(page.request, boardId);
          return current.tasks.find((item) => item.id === task.id)?.columnId;
        })
        .toBe(inProgress.id);

      await page.reload();
      await expect(movedCard).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("moves a task to another space from the task context menu", async ({ page }) => {
    const errors = collectPageErrors(page);
    const sourceName = uniqueName("E2E Move Source");
    const targetName = uniqueName("E2E Move Target");
    const folderName = uniqueName("E2E Move Folder");
    const folderBoardName = uniqueName("E2E Folder Board");
    const taskTitle = "Board move task";
    const folderTaskTitle = "Folder move task";
    const dueDate = "2030-08-12";
    let sourceId: string | undefined;
    let targetId: string | undefined;
    let folderBoardId: string | undefined;
    let folderId: string | undefined;

    try {
      const source = await createBoard(page.request, sourceName);
      sourceId = source.id;
      const target = await createBoard(page.request, targetName);
      targetId = target.id;

      // A folder inside the default project holds a third destination board.
      const projectsResponse = await page.request.get("/api/projects");
      const projectsBody = (await projectsResponse.json()) as { projects: ApiProject[] };
      const general = projectsBody.projects.find((project) => project.name === "General");
      if (!general) throw new Error("Default project missing");
      const folder = await createFolder(page.request, folderName, general.id);
      folderId = folder.id;
      const folderBoard = await createBoard(page.request, folderBoardName, {
        folderId: folder.id,
      });
      folderBoardId = folderBoard.id;

      const sourceDetail = await getBoardDetail(page.request, source.id);
      const todo = columnByName(sourceDetail.columns, "To Do");
      const task = await createTask(page.request, source.id, {
        columnId: todo.id,
        title: taskTitle,
        priority: "high",
        dueDate,
      });
      const folderTask = await createTask(page.request, source.id, {
        columnId: todo.id,
        title: folderTaskTitle,
      });

      await page.goto(`/boards/${source.id}`);
      const card = page.getByRole("button", { name: `Open task: ${taskTitle}` });
      await expect(card).toBeVisible();

      await page.getByRole("button", { name: `Task actions for ${taskTitle}` }).click();
      await page.getByRole("menuitem", { name: "Move to board" }).click();

      // The current space is listed but cannot be selected; destinations are
      // grouped under their project, and boards inside folders show their
      // folder path.
      const currentItem = page.getByRole("menuitem").filter({ hasText: sourceName });
      await expect(currentItem).toBeVisible();
      await expect(currentItem).toBeDisabled();

      await page.getByRole("menuitem", { name: "General" }).click();
      await expect(page.getByRole("menuitem").filter({ hasText: targetName })).toBeVisible();
      const folderBoardItem = page.getByRole("menuitem").filter({ hasText: folderBoardName });
      await expect(folderBoardItem).toBeVisible();
      await expect(folderBoardItem).toContainText(folderName);

      const moveResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/tasks/${task.id}/move` &&
          response.request().method() === "POST",
      );
      await page.getByRole("menuitem").filter({ hasText: targetName }).click();
      const moveResult = await moveResponse;
      expect(moveResult.ok()).toBe(true);
      expect(moveResult.request().postDataJSON()).toMatchObject({ boardId: target.id });

      await expect(page.getByText("Task moved", { exact: true })).toBeVisible();
      await expect(card).toHaveCount(0);

      // A second task moves to the board that sits inside the folder.
      const folderCard = page.getByRole("button", { name: `Open task: ${folderTaskTitle}` });
      await expect(folderCard).toBeVisible();
      await page.getByRole("button", { name: `Task actions for ${folderTaskTitle}` }).click();
      await page.getByRole("menuitem", { name: "Move to board" }).click();
      await page.getByRole("menuitem", { name: "General" }).click();
      const folderMoveResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/tasks/${folderTask.id}/move` &&
          response.request().method() === "POST",
      );
      await page.getByRole("menuitem").filter({ hasText: folderBoardName }).click();
      expect((await folderMoveResponse).ok()).toBe(true);
      await expect(folderCard).toHaveCount(0);

      // Both tasks land in their destination's To Do column and persist
      // across a reload.
      await page.goto(`/boards/${folderBoard.id}`);
      await expect(
        page
          .getByRole("region", { name: "To Do column" })
          .getByRole("button", { name: `Open task: ${folderTaskTitle}` }),
      ).toBeVisible();

      await page.goto(`/boards/${target.id}`);
      const targetTodo = page.getByRole("region", { name: "To Do column" });
      await expect(
        targetTodo.getByRole("button", { name: `Open task: ${taskTitle}` }),
      ).toBeVisible();

      await page.reload();
      await expect(
        page
          .getByRole("region", { name: "To Do column" })
          .getByRole("button", { name: `Open task: ${taskTitle}` }),
      ).toBeVisible();

      // The task keeps its due date and priority, and now belongs to the
      // destination space's To Do column.
      const targetDetail = await getBoardDetail(page.request, target.id);
      const targetTodoId = columnByName(targetDetail.columns, "To Do").id;
      expect(targetDetail.tasks.find((item) => item.id === task.id)).toMatchObject({
        columnId: targetTodoId,
      });
      const fetched = await page.request.get(`/api/tasks/${task.id}`);
      const body = (await fetched.json()) as {
        task: { boardId: string; columnId: string; dueDate: string | null; priority: string };
      };
      expect(body.task).toMatchObject({
        boardId: target.id,
        columnId: targetTodoId,
        dueDate,
        priority: "high",
      });

      const folderDetail = await getBoardDetail(page.request, folderBoard.id);
      const folderTodoId = columnByName(folderDetail.columns, "To Do").id;
      expect(folderDetail.tasks.find((item) => item.id === folderTask.id)).toMatchObject({
        columnId: folderTodoId,
      });

      expect(errors).toEqual([]);
    } finally {
      if (sourceId) await deleteBoard(page.request, sourceId);
      if (targetId) await deleteBoard(page.request, targetId);
      if (folderBoardId) await deleteBoard(page.request, folderBoardId);
      if (folderId) await page.request.delete(`/api/folders/${folderId}`);
    }
  });

  test("hides move entries from the task context menu when there are no destinations", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Move Entry Hide");
    const otherName = uniqueName("E2E Move Entry Other");
    const taskTitle = "Solo task";
    let boardId: string | undefined;
    let otherId: string | undefined;

    const openMenu = async () => {
      await page.getByRole("button", { name: `Task actions for ${taskTitle}` }).click();
    };

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, board.id);
      const todo = columnByName(detail.columns, "To Do");
      await createTask(page.request, board.id, { columnId: todo.id, title: taskTitle });

      // Only Kanban space in the workspace: no board destinations to show.
      await page.goto(`/boards/${board.id}`);
      await openMenu();
      await expect(page.getByRole("menuitem", { name: "Move to column" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Move to board" })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // A second Kanban space makes "Move to board" appear.
      const other = await createBoard(page.request, otherName);
      otherId = other.id;
      await page.reload();
      await expect(page.getByRole("button", { name: `Open task: ${taskTitle}` })).toBeVisible();
      await openMenu();
      await expect(page.getByRole("menuitem", { name: "Move to board" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Move to column" })).toBeVisible();
      await page.keyboard.press("Escape");

      // Leave a single column on the source board: no column destinations.
      const refreshed = await getBoardDetail(page.request, board.id);
      for (const column of refreshed.columns.filter((item) => item.name !== "To Do")) {
        const response = await page.request.delete(`/api/columns/${column.id}`);
        expect(response.ok()).toBe(true);
      }
      await page.reload();
      await expect(page.getByRole("button", { name: `Open task: ${taskTitle}` })).toBeVisible();
      await openMenu();
      await expect(page.getByRole("menuitem", { name: "Move to board" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Move to column" })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Open task" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Delete task" })).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
      if (otherId) await deleteBoard(page.request, otherId);
    }
  });

  test("mobile navigation and dark theme work at a phone viewport", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("E2E Mobile");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/boards/${boardId}`);
      await expect(page.getByRole("button", { name: "Open navigation" })).toBeVisible();
      await expect(page.getByRole("region", { name: "Backlog column" })).toBeVisible();

      await page.getByRole("button", { name: "Open navigation" }).click();
      const nav = page.getByRole("dialog", { name: "Navigation" });
      await expect(nav).toBeVisible();
      await expect(nav.getByRole("link", { name: boardName })).toBeVisible();

      await nav.getByRole("button", { name: "Change theme" }).click();
      await page.getByRole("menuitemradio", { name: "Dark" }).click();
      await expect(page.locator("html")).toHaveClass(/dark/);
      await page.getByRole("button", { name: "Close navigation" }).click();
      await expect(nav).toHaveCount(0);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
