import { expect, test, type APIRequestContext } from "@playwright/test";

import {
  collectPageErrors,
  columnByName,
  createBoard,
  deleteBoard,
  getBoardDetail,
  uniqueName,
} from "./helpers";

interface ApiTaskDraft {
  title: string;
  description: string | null;
  columnId: string | null;
  priority: string;
  complexity: string | null;
  dueDate: string | null;
  labelIds: string[];
}

async function readDraft(
  request: APIRequestContext,
  boardId: string,
): Promise<ApiTaskDraft | null> {
  const response = await request.get(`/api/boards/${boardId}/task-draft`);
  expect(response.ok(), `Draft fetch failed with ${response.status()}`).toBeTruthy();
  const body = (await response.json()) as { draft: ApiTaskDraft | null };
  return body.draft;
}

test.describe("task drafts", () => {
  test("saves a draft as you type, restores it after reload, and publishes a task", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Draft board");
    const draftTitle = uniqueName("Draft task");
    const labelName = uniqueName("Draft label");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, board.id);
      const todo = columnByName(detail.columns, "To Do");
      const labelResponse = await page.request.post(`/api/boards/${board.id}/labels`, {
        data: { name: labelName, color: "violet" },
      });
      expect(
        labelResponse.ok(),
        `Label creation failed with ${labelResponse.status()}`,
      ).toBeTruthy();

      await page.goto(`/boards/${board.id}`);
      await expect(page.getByRole("heading", { name: boardName })).toBeVisible();

      await page.getByRole("button", { name: "New task", exact: true }).click();
      let dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel("Title")).toBeEnabled();

      await dialog.getByLabel("Title").fill(draftTitle);
      await dialog.getByLabel(/Description/).fill("Draft description");
      await dialog.getByRole("combobox").filter({ hasText: "No priority" }).click();
      await page.getByRole("option", { name: "High" }).click();
      await dialog.getByRole("combobox").filter({ hasText: "No effort" }).click();
      await page.getByRole("option", { name: /^Large\b/ }).click();
      await dialog.getByLabel("Due date").fill("2026-08-15");
      await dialog.getByRole("button", { name: labelName, exact: true }).click();

      await expect(dialog.getByText("Saved", { exact: true })).toBeVisible();
      await expect
        .poll(async () => await readDraft(page.request, board.id))
        .toMatchObject({
          title: draftTitle,
          description: "Draft description",
          columnId: todo.id,
          priority: "high",
          complexity: "L",
          dueDate: "2026-08-15",
        });
      await expect(page.getByRole("button", { name: `Open task: ${draftTitle}` })).toHaveCount(0);

      // Simulate a crash while the dialog is still open: the debounced save
      // already persisted the draft, so reloading restores everything.
      await page.reload();
      await expect(page.getByRole("heading", { name: boardName })).toBeVisible();
      await page.getByRole("button", { name: "New task", exact: true }).click();
      dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog.getByLabel("Title")).toHaveValue(draftTitle);
      await expect(dialog.getByLabel(/Description/)).toHaveValue("Draft description");
      await expect(dialog.getByRole("combobox").filter({ hasText: "High" })).toBeVisible();
      await expect(dialog.getByRole("combobox").filter({ hasText: "Large" })).toBeVisible();
      await expect(dialog.getByLabel("Due date")).toHaveValue("2026-08-15");
      await expect(dialog.getByRole("button", { name: labelName, exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      await dialog.getByRole("button", { name: "Create task" }).click();
      await expect(page.getByRole("dialog", { name: "New task" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: `Open task: ${draftTitle}` })).toBeVisible();
      await expect.poll(async () => await readDraft(page.request, board.id)).toBeNull();

      const after = await getBoardDetail(page.request, board.id);
      expect(after.tasks.find((task) => task.title === draftTitle)).toMatchObject({
        columnId: todo.id,
        priority: "high",
        dueDate: "2026-08-15",
      });

      await page.getByRole("button", { name: "New task", exact: true }).click();
      dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog.getByLabel("Title")).toHaveValue("");
      await expect(dialog.getByRole("button", { name: "Discard draft" })).toHaveCount(0);
      await dialog.locator("form").getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "New task" })).toHaveCount(0);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }

    expect(errors).toEqual([]);
  });

  test("flushes drafts when closing with Escape or the header close button", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Escape draft board");
    const firstTitle = uniqueName("Rapid draft");
    const secondTitle = uniqueName("Header close draft");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;

      await page.goto(`/boards/${board.id}`);
      await expect(page.getByRole("heading", { name: boardName })).toBeVisible();

      await page.getByRole("button", { name: "New task", exact: true }).click();
      let dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog.getByLabel("Title")).toBeEnabled();
      await dialog.getByLabel("Title").fill(firstTitle);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "New task" })).toHaveCount(0);
      await expect
        .poll(async () => (await readDraft(page.request, board.id))?.title)
        .toBe(firstTitle);

      await page.getByRole("button", { name: "New task", exact: true }).click();
      dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog.getByLabel("Title")).toHaveValue(firstTitle);
      await dialog.getByLabel("Title").fill(secondTitle);
      await dialog.locator('[data-slot="dialog-close"]').click();
      await expect(page.getByRole("dialog", { name: "New task" })).toHaveCount(0);
      await expect
        .poll(async () => (await readDraft(page.request, board.id))?.title)
        .toBe(secondTitle);

      await page.reload();
      await expect(page.getByRole("heading", { name: boardName })).toBeVisible();
      await page.getByRole("button", { name: "New task", exact: true }).click();
      dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog.getByLabel("Title")).toHaveValue(secondTitle);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }

    expect(errors).toEqual([]);
  });

  test("discards a saved draft, deletes it, and resets the form", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Discard draft board");
    const draftTitle = uniqueName("Discarded draft");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, board.id);
      const saveResponse = await page.request.put(`/api/boards/${board.id}/task-draft`, {
        data: {
          columnId: columnByName(detail.columns, "To Do").id,
          title: draftTitle,
          description: "Will be discarded",
          priority: "high",
          complexity: "M",
          dueDate: "2026-09-01",
          labelIds: [],
        },
      });
      expect(saveResponse.ok(), `Draft save failed with ${saveResponse.status()}`).toBeTruthy();

      await page.goto(`/boards/${board.id}`);
      await expect(page.getByRole("heading", { name: boardName })).toBeVisible();

      await page.getByRole("button", { name: "New task", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog.getByLabel("Title")).toHaveValue(draftTitle);
      await expect(dialog.getByLabel(/Description/)).toHaveValue("Will be discarded");

      await dialog.getByRole("button", { name: "Discard draft" }).click();
      await expect(dialog.getByLabel("Title")).toHaveValue("");
      await expect(dialog.getByLabel(/Description/)).toHaveValue("");
      await expect(dialog.getByRole("button", { name: "Discard draft" })).toHaveCount(0);
      await expect.poll(async () => await readDraft(page.request, board.id)).toBeNull();

      await dialog.locator("form").getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "New task" })).toHaveCount(0);
      await page.getByRole("button", { name: "New task", exact: true }).click();
      const reopened = page.getByRole("dialog", { name: "New task" });
      await expect(reopened.getByLabel("Title")).toHaveValue("");
      await expect(reopened.getByLabel(/Description/)).toHaveValue("");
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }

    expect(errors).toEqual([]);
  });

  test("discarding before autosave completes never recreates the draft", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Quick discard board");
    const draftTitle = uniqueName("Unsaved draft");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;

      await page.goto(`/boards/${board.id}`);
      await expect(page.getByRole("heading", { name: boardName })).toBeVisible();
      await page.getByRole("button", { name: "New task", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog.getByLabel("Title")).toBeEnabled();
      await dialog.getByLabel("Title").fill(draftTitle);
      await dialog.getByRole("button", { name: "Discard draft" }).click();
      await expect(dialog.getByLabel("Title")).toHaveValue("");
      await expect(dialog.getByRole("button", { name: "Discard draft" })).toHaveCount(0);

      // Wait past the autosave debounce to catch any late save recreating it.
      await page.waitForTimeout(750);
      await expect.poll(async () => await readDraft(page.request, board.id)).toBeNull();

      await dialog.locator("form").getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "New task" })).toHaveCount(0);
      await page.getByRole("button", { name: "New task", exact: true }).click();
      const reopened = page.getByRole("dialog", { name: "New task" });
      await expect(reopened.getByLabel("Title")).toHaveValue("");
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }

    expect(errors).toEqual([]);
  });
});
