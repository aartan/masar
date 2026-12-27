import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createTask,
  deleteBoard,
  getBoardDetail,
  uniqueName,
} from "./helpers";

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
