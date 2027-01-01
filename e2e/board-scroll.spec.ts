import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createTask,
  deleteBoard,
  dragWithMouse,
  getBoardDetail,
  uniqueName,
} from "./helpers";

async function addExtraColumns(page: Page, boardId: string, count = 5): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const response = await page.request.post(`/api/boards/${boardId}/columns`, {
      data: { name: `Extra ${index}` },
    });
    expect(response.ok()).toBeTruthy();
  }
}

async function visibleColumnOrder(page: Page): Promise<string[]> {
  return page
    .locator("section[data-column-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-column-id") ?? ""));
}

async function scrollPosition(scroller: Locator): Promise<number> {
  return scroller.evaluate((element) => element.scrollLeft);
}

async function resetScroll(scroller: Locator): Promise<void> {
  await scroller.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await expect.poll(() => scrollPosition(scroller)).toBe(0);
}

async function touchSwipe(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: from.x, y: from.y }],
    });
    for (let step = 1; step <= 12; step += 1) {
      await session.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          {
            x: from.x + ((to.x - from.x) * step) / 12,
            y: from.y + ((to.y - from.y) * step) / 12,
          },
        ],
      });
      await page.waitForTimeout(16);
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await session.detach();
  }
}

test("scrolls the kanban board with header controls, wheel and drag panning", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Board scroll");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    const detail = await getBoardDetail(page.request, boardId);
    const firstColumn = detail.columns[0]!;
    const secondColumn = detail.columns[1]!;

    for (let index = 0; index < 5; index += 1) {
      const response = await page.request.post(`/api/boards/${boardId}/columns`, {
        data: { name: `Extra ${index}` },
      });
      expect(response.ok()).toBeTruthy();
    }
    for (let index = 0; index < 14; index += 1) {
      await createTask(page.request, boardId, {
        columnId: firstColumn.id,
        title: `Long column task ${index}`,
      });
    }

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();

    const scroller = page.getByRole("group", { name: "Board columns" });
    await expect(scroller).toBeVisible();
    const scrollLeft = page.getByRole("button", { name: "Scroll board left" });
    const scrollRight = page.getByRole("button", { name: "Scroll board right" });
    await expect(scrollRight).toBeVisible();
    await expect(scrollLeft).toBeDisabled();

    const metrics = await scroller.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth);

    await scrollRight.click();
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    await expect(scrollLeft).toBeEnabled();
    await scrollLeft.click();
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBe(0);
    await expect(scrollLeft).toBeDisabled();

    const firstColumnBody = page.locator(
      `[data-column-id="${firstColumn.id}"] [data-column-scroller]`,
    );
    await firstColumnBody.hover();
    await page.mouse.wheel(0, 240);
    await expect
      .poll(() => firstColumnBody.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBe(0);

    const firstColumnHeading = page
      .getByRole("region", { name: `${firstColumn.name} column` })
      .getByRole("heading", { name: firstColumn.name });
    await firstColumnHeading.hover();
    await page.mouse.wheel(0, 180);
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);

    await scroller.evaluate((element) => {
      element.scrollLeft = 0;
    });
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBe(0);

    const secondColumnBody = page.locator(
      `[data-column-id="${secondColumn.id}"] [data-column-scroller]`,
    );
    const box = await secondColumnBody.boundingBox();
    if (!box) throw new Error("Missing second column geometry");
    const startX = box.x + 16;
    const startY = box.y + box.height - 24;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 180, startY, { steps: 12 });
    await page.mouse.up();
    await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);

    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("pans from column header space and keeps handle dragging separate", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Header pan");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    await addExtraColumns(page, boardId);
    const detail = await getBoardDetail(page.request, boardId);
    const [first, second] = detail.columns;
    if (!first || !second) throw new Error("Expected default columns");

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();
    const scroller = page.getByRole("group", { name: "Board columns" });
    const firstRegion = page.getByRole("region", { name: `${first.name} column`, exact: true });
    const heading = firstRegion.getByRole("heading", { name: first.name });
    await expect(heading).toBeVisible();
    const orderBefore = await visibleColumnOrder(page);

    const headingBox = await heading.boundingBox();
    if (!headingBox) throw new Error("Missing column heading geometry");
    const startX = headingBox.x + headingBox.width / 2;
    const startY = headingBox.y + headingBox.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 180, startY, { steps: 12 });
    await page.mouse.up();
    await expect.poll(() => scrollPosition(scroller)).toBeGreaterThan(0);
    expect(await visibleColumnOrder(page)).toEqual(orderBefore);

    await resetScroll(scroller);
    const handle = firstRegion.getByRole("button", {
      name: `Reorder ${first.name} column`,
      exact: true,
    });
    const target = page.getByRole("region", { name: `${second.name} column`, exact: true });
    const reorderResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}/columns/reorder` &&
        response.request().method() === "POST",
    );
    await dragWithMouse(page, handle, target);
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

    await resetScroll(scroller);
    const movedHeading = page
      .getByRole("region", { name: `${first.name} column`, exact: true })
      .getByRole("heading", { name: first.name });
    const movedBox = await movedHeading.boundingBox();
    if (!movedBox) throw new Error("Missing moved column heading geometry");
    await page.mouse.move(movedBox.x + movedBox.width / 2, movedBox.y + movedBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(movedBox.x + movedBox.width / 2 - 180, movedBox.y + movedBox.height / 2, {
      steps: 12,
    });
    await page.mouse.up();
    await expect.poll(() => scrollPosition(scroller)).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("auto-scrolls the board while dragging a column near the edge", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Drag auto-scroll");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    await addExtraColumns(page, boardId);
    const detail = await getBoardDetail(page.request, boardId);
    const [first] = detail.columns;
    if (!first) throw new Error("Expected default columns");

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();
    const scroller = page.getByRole("group", { name: "Board columns" });
    const firstRegion = page.getByRole("region", { name: `${first.name} column`, exact: true });
    const handle = firstRegion.getByRole("button", {
      name: `Reorder ${first.name} column`,
      exact: true,
    });
    const orderBefore = await visibleColumnOrder(page);
    const handleBox = await handle.boundingBox();
    const scrollerBox = await scroller.boundingBox();
    if (!handleBox || !scrollerBox) throw new Error("Missing drag auto-scroll geometry");
    const startX = handleBox.x + handleBox.width / 2;
    const startY = handleBox.y + handleBox.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 8, startY, { steps: 4 });
    await page.mouse.move(scrollerBox.x + scrollerBox.width - 20, startY, { steps: 20 });
    await expect.poll(() => scrollPosition(scroller), { timeout: 5_000 }).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await visibleColumnOrder(page)).toEqual(orderBefore);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("keeps task dragging independent from horizontal board panning", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Task drag after pan");
  const taskTitle = uniqueName("Pannable task");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    await addExtraColumns(page, boardId);
    const detail = await getBoardDetail(page.request, boardId);
    const [first, second] = detail.columns;
    if (!first || !second) throw new Error("Expected default columns");
    await createTask(page.request, boardId, { columnId: first.id, title: taskTitle });

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();
    const scroller = page.getByRole("group", { name: "Board columns" });
    const scrollRight = page.getByRole("button", { name: "Scroll board right" });
    await scrollRight.click();
    await expect.poll(() => scrollPosition(scroller)).toBeGreaterThan(0);
    await resetScroll(scroller);

    const taskCard = page.getByRole("button", { name: `Open task: ${taskTitle}`, exact: true });
    await expect(taskCard.locator('[title="Drag to move or reorder"]')).toHaveCount(0);
    await expect(
      taskCard.getByRole("button", { name: `Drag task: ${taskTitle}`, exact: true }),
    ).toHaveCount(0);
    await taskCard.hover();
    await expect(
      page.getByRole("button", { name: `Task actions for ${taskTitle}`, exact: true }),
    ).toBeVisible();
    const target = page.getByRole("region", { name: `${second.name} column`, exact: true });
    const reorderResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}/tasks/reorder` &&
        response.request().method() === "POST",
    );
    await dragWithMouse(page, taskCard, target);
    expect((await reorderResponsePromise).ok()).toBeTruthy();
    await expect
      .poll(
        async () =>
          (await getBoardDetail(page.request, boardId)).tasks.find(
            (task) => task.title === taskTitle,
          )?.columnId,
      )
      .toBe(second.id);
    await expect(target.getByRole("button", { name: `Open task: ${taskTitle}` })).toBeVisible();

    await resetScroll(scroller);
    const heading = page
      .getByRole("region", { name: `${first.name} column`, exact: true })
      .getByRole("heading", { name: first.name });
    const headingBox = await heading.boundingBox();
    if (!headingBox) throw new Error("Missing column heading geometry");
    await page.mouse.move(
      headingBox.x + headingBox.width / 2,
      headingBox.y + headingBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      headingBox.x + headingBox.width / 2 - 180,
      headingBox.y + headingBox.height / 2,
      {
        steps: 12,
      },
    );
    await page.mouse.up();
    await expect.poll(() => scrollPosition(scroller)).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("supports RTL board scrolling and column reordering", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("RTL board scroll");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName);
    boardId = board.id;
    await addExtraColumns(page, boardId);
    const detail = await getBoardDetail(page.request, boardId);
    const [first, second] = detail.columns;
    if (!first || !second) throw new Error("Expected default columns");

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.dir = "rtl";
    });
    const scroller = page.getByRole("group", { name: "Board columns" });
    await scroller.evaluate((element) => element.dispatchEvent(new Event("scroll")));
    const firstRegion = page.getByRole("region", { name: `${first.name} column`, exact: true });
    const secondRegion = page.getByRole("region", { name: `${second.name} column`, exact: true });
    await expect
      .poll(async () => {
        const firstBox = await firstRegion.boundingBox();
        const secondBox = await secondRegion.boundingBox();
        return firstBox && secondBox ? firstBox.x > secondBox.x : false;
      })
      .toBe(true);

    const scrollLeft = page.getByRole("button", { name: "Scroll board left" });
    const scrollRight = page.getByRole("button", { name: "Scroll board right" });
    await expect(scrollLeft).toBeEnabled();
    await expect(scrollRight).toBeDisabled();
    await scrollLeft.click();
    await expect.poll(() => scrollPosition(scroller)).not.toBe(0);
    await expect(scrollRight).toBeEnabled();

    await resetScroll(scroller);
    const secondBody = page.locator(`[data-column-id="${second.id}"] [data-column-scroller]`);
    const bodyBox = await secondBody.boundingBox();
    if (!bodyBox) throw new Error("Missing second column geometry");
    const panX = bodyBox.x + 16;
    const panY = bodyBox.y + bodyBox.height - 24;
    await page.mouse.move(panX, panY);
    await page.mouse.down();
    await page.mouse.move(panX + 180, panY, { steps: 12 });
    await page.mouse.up();
    await expect.poll(() => scrollPosition(scroller)).not.toBe(0);

    await resetScroll(scroller);
    const heading = firstRegion.getByRole("heading", { name: first.name });
    await heading.hover();
    await page.mouse.wheel(0, 180);
    await expect.poll(() => scrollPosition(scroller)).not.toBe(0);

    await resetScroll(scroller);
    const handle = firstRegion.getByRole("button", {
      name: `Reorder ${first.name} column`,
      exact: true,
    });
    const reorderResponsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}/columns/reorder` &&
        response.request().method() === "POST",
    );
    await dragWithMouse(page, handle, secondRegion);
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

test.describe("touch board scrolling", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("scrolls natively from column header space while keeping the handle drag-safe", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Touch board scroll");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      await addExtraColumns(page, boardId);
      const detail = await getBoardDetail(page.request, boardId);
      const [first] = detail.columns;
      if (!first) throw new Error("Expected default columns");

      await page.goto(`/boards/${boardId}`);
      await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();
      const scroller = page.getByRole("group", { name: "Board columns" });
      const firstRegion = page.getByRole("region", { name: `${first.name} column`, exact: true });
      const heading = firstRegion.getByRole("heading", { name: first.name });
      const handle = firstRegion.getByRole("button", {
        name: `Reorder ${first.name} column`,
        exact: true,
      });
      await expect(handle).toHaveCSS("touch-action", "none");
      await expect(heading).not.toHaveCSS("touch-action", "none");

      const box = await heading.boundingBox();
      if (!box) throw new Error("Missing column heading geometry");
      const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await touchSwipe(page, start, { x: start.x - 160, y: start.y });
      await expect.poll(() => scrollPosition(scroller), { timeout: 10_000 }).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
