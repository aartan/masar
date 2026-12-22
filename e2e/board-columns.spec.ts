import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  columnByName,
  createBoard,
  createTask,
  deleteBoard,
  getBoardDetail,
  uniqueName,
} from "./helpers";

test("manages column creation, completion, reordering and deletion with tasks", async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Column lifecycle");
  const taskTitle = uniqueName("Column move task");
  const newColumnName = uniqueName("Ready to ship");
  const renamedColumn = uniqueName("Release gate");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    const initial = await getBoardDetail(page.request, boardId);
    const todo = columnByName(initial.columns, "To Do");
    const done = columnByName(initial.columns, "Done");
    const task = await createTask(page.request, boardId, {
      columnId: todo.id,
      title: taskTitle,
    });

    await page.goto(`/boards/${boardId}`);
    await expect(
      page.getByRole("heading", { name: boardName, level: 1 }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Add column", exact: true }).click();
    let dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: "Add a column" }),
    ).toBeVisible();
    await dialog.getByLabel("Name").fill(newColumnName);
    await dialog.getByRole("checkbox").click();
    const createResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}/columns` &&
        response.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "Add column" }).click();
    const createResponse = await createResponsePromise;
    expect(createResponse.ok()).toBeTruthy();
    const { column: added } = (await createResponse.json()) as {
      column: { id: string; name: string; isDone: boolean };
    };
    expect(added).toMatchObject({ name: newColumnName, isDone: true });
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: `${newColumnName} column` }),
    ).toBeVisible();

    let detail = await getBoardDetail(page.request, boardId);
    expect(detail.columns.find((column) => column.id === done.id)?.isDone).toBe(
      false,
    );

    await page
      .getByRole("button", { name: `Column actions for ${newColumnName}` })
      .click();
    await page.getByRole("menuitem", { name: "Rename column" }).click();
    dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: "Rename column" }),
    ).toBeVisible();
    await dialog.getByLabel("Name").fill(renamedColumn);
    const renameResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/columns/${added.id}` &&
        response.request().method() === "PATCH",
    );
    await dialog.getByRole("button", { name: "Save name" }).click();
    const renameResponse = await renameResponsePromise;
    expect(renameResponse.ok()).toBeTruthy();
    expect(
      ((await renameResponse.json()) as { column: { name: string } }).column
        .name,
    ).toBe(renamedColumn);
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: `${renamedColumn} column` }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: `${newColumnName} column` }),
    ).toHaveCount(0);

    await page
      .getByRole("button", { name: "Column actions for To Do" })
      .click();
    const completionResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/columns/${todo.id}` &&
        response.request().method() === "PATCH",
    );
    await page
      .getByRole("menuitem", { name: "Set as completion column" })
      .click();
    const completionResponse = await completionResponsePromise;
    expect(completionResponse.ok()).toBeTruthy();
    expect(
      ((await completionResponse.json()) as { column: { isDone: boolean } })
        .column.isDone,
    ).toBe(true);

    detail = await getBoardDetail(page.request, boardId);
    expect(detail.columns.find((column) => column.id === todo.id)?.isDone).toBe(
      true,
    );
    expect(
      detail.columns.find((column) => column.id === added.id)?.isDone,
    ).toBe(false);

    const orderBeforeMove = detail.columns.map((column) => column.id);
    const todoIndex = orderBeforeMove.indexOf(todo.id);
    const expectedOrder = [...orderBeforeMove];
    [expectedOrder[todoIndex], expectedOrder[todoIndex + 1]] = [
      expectedOrder[todoIndex + 1]!,
      expectedOrder[todoIndex]!,
    ];

    const reorderResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/boards/${boardId}/columns/reorder` &&
        response.request().method() === "POST",
    );
    await page
      .getByRole("button", { name: "Column actions for To Do" })
      .click();
    await page.getByRole("menuitem", { name: "Move right" }).click();
    expect((await reorderResponsePromise).ok()).toBeTruthy();

    await expect
      .poll(() =>
        page
          .locator("section[data-column-id]")
          .evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute("data-column-id")),
          ),
      )
      .toEqual(expectedOrder);
    detail = await getBoardDetail(page.request, boardId);
    expect(detail.columns.map((column) => column.id)).toEqual(expectedOrder);

    const targetColumn = detail.columns.find(
      (column) => column.id !== todo.id,
    );
    if (!targetColumn) throw new Error("Expected another column to remain");

    const deleteResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/columns/${todo.id}` &&
        response.request().method() === "DELETE",
    );
    await page
      .getByRole("button", { name: "Column actions for To Do" })
      .click();
    await page.getByRole("menuitem", { name: "Delete column" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm.getByText("Delete To Do?")).toBeVisible();
    await expect(confirm).toContainText(
      `1 task will be moved to ${targetColumn.name}.`,
    );
    await confirm.getByRole("button", { name: "Delete column" }).click();
    const deleteResponse = await deleteResponsePromise;
    expect(deleteResponse.ok()).toBeTruthy();
    const deleteBody = (await deleteResponse.json()) as {
      movedTasks: number;
      targetColumnId: string;
    };
    expect(deleteBody).toMatchObject({
      movedTasks: 1,
      targetColumnId: targetColumn.id,
    });

    await expect(
      page.getByRole("region", { name: "To Do column" }),
    ).toHaveCount(0);
    const targetRegion = page.getByRole("region", {
      name: `${targetColumn.name} column`,
    });
    await expect(
      targetRegion.getByRole("button", { name: `Open task: ${taskTitle}` }),
    ).toBeVisible();

    detail = await getBoardDetail(page.request, boardId);
    expect(detail.columns.some((column) => column.id === todo.id)).toBe(false);
    expect(detail.tasks.find((item) => item.id === task.id)?.columnId).toBe(
      targetColumn.id,
    );

    await page.reload();
    await expect(
      page
        .getByRole("region", { name: `${targetColumn.name} column` })
        .getByRole("button", { name: `Open task: ${taskTitle}` }),
    ).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});
