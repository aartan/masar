import { expect, test, type Locator, type Page } from "@playwright/test";

import { collectPageErrors, createBoard, deleteBoard, getBoardDetail, uniqueName } from "./helpers";

async function visibleColumnOrder(page: Page): Promise<string[]> {
  return page
    .locator("section[data-column-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-column-id") ?? ""));
}

type Box = { x: number; y: number; width: number; height: number };

async function dropAtCenter(
  page: Page,
  source: Locator,
  target: Locator,
): Promise<{
  initialSourceBox: Box;
  initialTargetBox: Box;
}> {
  const sourceHandleBox = await source.boundingBox();
  const initialSourceBox = await source.locator("xpath=ancestor::section[1]").boundingBox();
  const initialTargetBox = await target.boundingBox();
  if (!sourceHandleBox || !initialSourceBox || !initialTargetBox) {
    throw new Error("Missing column drag geometry");
  }

  const start = {
    x: sourceHandleBox.x + sourceHandleBox.width / 2,
    y: sourceHandleBox.y + sourceHandleBox.height / 2,
  };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y + 8, { steps: 4 });
  await page.mouse.move(
    initialTargetBox.x + initialTargetBox.width / 2,
    initialTargetBox.y + initialTargetBox.height / 2,
    { steps: 24 },
  );

  // Adjacent targets slide into the dragged column's original slot. Wait for
  // that transition to settle before asserting live preview positions.
  await expect
    .poll(async () => {
      const box = await target.boundingBox();
      return box ? Math.abs(box.x - initialSourceBox.x) < 1 : false;
    })
    .toBe(true);
  return { initialSourceBox, initialTargetBox };
}

test("reorders a column by dragging its header and persists the order", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Column header drag");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    const detail = await getBoardDetail(page.request, boardId);
    const [first, second] = detail.columns;
    if (!first || !second) throw new Error("Expected default columns");

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();

    const source = page.getByRole("button", {
      name: `Reorder ${first.name} column`,
      exact: true,
    });
    const target = page.getByRole("region", { name: `${second.name} column`, exact: true });
    const sourceSection = page.locator(`section[data-column-id="${first.id}"]`);
    const targetSection = page.locator(`section[data-column-id="${second.id}"]`);
    const sourceBox = await source.boundingBox();
    if (!sourceBox) throw new Error("Missing column header geometry");
    // The whole non-action header drags, not just the small grip icon.
    expect(sourceBox.width).toBeGreaterThan(100);

    const handle = source.locator("[data-column-drag-handle]");
    await expect(handle).toHaveCSS("opacity", "0");
    await source.hover();
    await expect(handle).toHaveCSS("opacity", "1");
    await expect(source).toHaveCSS("cursor", "grab");

    const reorderResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}/columns/reorder` &&
        response.request().method() === "POST",
    );
    const { initialSourceBox, initialTargetBox } = await dropAtCenter(page, source, target);
    await expect(sourceSection).toHaveCSS("opacity", "0.7");
    await expect(page.locator("[data-column-drag-overlay]")).toHaveCSS("cursor", "grabbing");
    const draggedBox = await sourceSection.boundingBox();
    const movedTargetBox = await targetSection.boundingBox();
    if (!draggedBox || !movedTargetBox) throw new Error("Missing live column geometry");
    expect(Math.abs(draggedBox.x - initialTargetBox.x)).toBeLessThan(1);
    expect(Math.abs(movedTargetBox.x - initialSourceBox.x)).toBeLessThan(1);
    await page.mouse.up();

    expect((await reorderResponsePromise).ok()).toBeTruthy();
    const expectedOrder = [
      second.id,
      first.id,
      ...detail.columns.slice(2).map((column) => column.id),
    ];
    await expect.poll(() => visibleColumnOrder(page)).toEqual(expectedOrder);
    expect(
      (await getBoardDetail(page.request, boardId)).columns.map((column) => column.id),
    ).toEqual(expectedOrder);

    await page.reload();
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();
    await expect.poll(() => visibleColumnOrder(page)).toEqual(expectedOrder);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("repositions a column before a target when dragging backward", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Backward column header drag");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    const detail = await getBoardDetail(page.request, boardId);
    const [first, second] = detail.columns;
    if (!first || !second) throw new Error("Expected default columns");

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();

    const source = page.getByRole("button", {
      name: `Reorder ${second.name} column`,
      exact: true,
    });
    const target = page.getByRole("region", { name: `${first.name} column`, exact: true });
    const sourceSection = page.locator(`section[data-column-id="${second.id}"]`);
    const targetSection = page.locator(`section[data-column-id="${first.id}"]`);
    const reorderResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}/columns/reorder` &&
        response.request().method() === "POST",
    );
    const { initialSourceBox, initialTargetBox } = await dropAtCenter(page, source, target);
    const draggedBox = await sourceSection.boundingBox();
    const movedTargetBox = await targetSection.boundingBox();
    if (!draggedBox || !movedTargetBox) throw new Error("Missing live column geometry");
    expect(Math.abs(draggedBox.x - initialTargetBox.x)).toBeLessThan(1);
    expect(Math.abs(movedTargetBox.x - initialSourceBox.x)).toBeLessThan(1);
    await page.mouse.up();

    expect((await reorderResponsePromise).ok()).toBeTruthy();
    const expectedOrder = [
      second.id,
      first.id,
      ...detail.columns.slice(2).map((column) => column.id),
    ];
    await expect.poll(() => visibleColumnOrder(page)).toEqual(expectedOrder);
    expect(
      (await getBoardDetail(page.request, boardId)).columns.map((column) => column.id),
    ).toEqual(expectedOrder);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("keeps the column actions menu keyboard-operable", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Keyboard column actions");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    const detail = await getBoardDetail(page.request, boardId);
    const [first, second] = detail.columns;
    if (!first || !second) throw new Error("Expected default columns");

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();

    const actions = page.getByRole("button", {
      name: `Column actions for ${first.name}`,
      exact: true,
    });
    await actions.focus();
    await page.keyboard.press("Enter");
    const moveRight = page.getByRole("menuitem", { name: "Move right" });
    await expect(moveRight).toBeVisible();
    await moveRight.focus();

    const reorderResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}/columns/reorder` &&
        response.request().method() === "POST",
    );
    await page.keyboard.press("Enter");

    expect((await reorderResponsePromise).ok()).toBeTruthy();
    const expectedOrder = [
      second.id,
      first.id,
      ...detail.columns.slice(2).map((column) => column.id),
    ];
    await expect.poll(() => visibleColumnOrder(page)).toEqual(expectedOrder);
    expect(
      (await getBoardDetail(page.request, boardId)).columns.map((column) => column.id),
    ).toEqual(expectedOrder);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("repositions columns correctly in right-to-left layouts", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("RTL column header drag");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    const detail = await getBoardDetail(page.request, boardId);
    const [first, second] = detail.columns;
    if (!first || !second) throw new Error("Expected default columns");

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.dir = "rtl";
    });

    const source = page.getByRole("button", {
      name: `Reorder ${first.name} column`,
      exact: true,
    });
    const target = page.getByRole("region", { name: `${second.name} column`, exact: true });
    const firstSection = page.locator(`section[data-column-id="${first.id}"]`);
    const targetSection = page.locator(`section[data-column-id="${second.id}"]`);
    await expect
      .poll(async () => {
        const firstBox = await firstSection.boundingBox();
        const targetBox = await targetSection.boundingBox();
        return firstBox && targetBox ? firstBox.x > targetBox.x : false;
      })
      .toBe(true);

    const reorderResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}/columns/reorder` &&
        response.request().method() === "POST",
    );
    const { initialSourceBox, initialTargetBox } = await dropAtCenter(page, source, target);
    const draggedBox = await firstSection.boundingBox();
    const movedTargetBox = await targetSection.boundingBox();
    if (!draggedBox || !movedTargetBox) throw new Error("Missing live RTL column geometry");
    expect(movedTargetBox.x).toBeGreaterThan(initialTargetBox.x);
    expect(Math.abs(draggedBox.x - initialTargetBox.x)).toBeLessThan(1);
    expect(Math.abs(movedTargetBox.x - initialSourceBox.x)).toBeLessThan(1);
    await page.mouse.up();

    expect((await reorderResponsePromise).ok()).toBeTruthy();
    const expectedOrder = [
      second.id,
      first.id,
      ...detail.columns.slice(2).map((column) => column.id),
    ];
    await expect.poll(() => visibleColumnOrder(page)).toEqual(expectedOrder);
    expect(
      (await getBoardDetail(page.request, boardId)).columns.map((column) => column.id),
    ).toEqual(expectedOrder);

    await page.reload();
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();
    await expect.poll(() => visibleColumnOrder(page)).toEqual(expectedOrder);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test.describe("touch layout", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("keeps the column drag handle visible without hover", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Touch column handle");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const [first] = detail.columns;
      if (!first) throw new Error("Expected default columns");

      await page.goto(`/boards/${boardId}`);
      await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();

      const source = page.getByRole("button", {
        name: `Reorder ${first.name} column`,
        exact: true,
      });
      await expect(source.locator("[data-column-drag-handle]")).toHaveCSS("opacity", "1");
      await expect(source).toHaveCSS("touch-action", "none");
      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
