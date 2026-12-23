import { expect, test, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createGate,
  createProject,
  deleteBoard,
  deleteProject,
  dropFiles,
  installDesktopBridge,
  mockPremiumImageStorage,
  PNG,
  uniqueName,
} from "./helpers";

function sceneHasRectangleElement(scene: string): boolean {
  try {
    const parsed = JSON.parse(scene) as {
      elements?: Array<{ type?: string }>;
    };
    return (parsed.elements ?? []).some((element) => element.type === "rectangle");
  } catch {
    return false;
  }
}

async function drawRectangle(page: Page): Promise<void> {
  const canvas = page.locator(".excalidraw canvas.interactive").first();
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  // Excalidraw discards canvas input until its initial scene finishes loading.
  await expect(page.getByText("Saved", { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Could not measure the whiteboard canvas");
  await page.getByTitle("Rectangle — R or 2").click();
  // Draw to the right of the shape-properties panel overlaying the canvas.
  const startX = box.x + box.width * 0.55;
  const startY = box.y + box.height * 0.35;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 150, startY + 100, { steps: 8 });
  await page.mouse.up();
}

/** Bounding box of the pixels of an exact fill color on the static canvas. */
async function scanCanvasFill(
  page: Page,
  color: [number, number, number],
): Promise<{
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
} | null> {
  return page.evaluate((target) => {
    const canvasElement = document.querySelector<HTMLCanvasElement>(".excalidraw canvas.static");
    if (!canvasElement) return null;
    const ctx = canvasElement.getContext("2d");
    if (!ctx) return null;
    const { width, height } = canvasElement;
    const data = ctx.getImageData(0, 0, width, height).data;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        if (data[i] === target[0] && data[i + 1] === target[1] && data[i + 2] === target[2]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    return { minX, minY, maxX, maxY, width, height };
  }, color);
}

test("shows image storage feedback while a whiteboard scene saves", async ({ page }) => {
  const boardName = uniqueName("E2E Whiteboard Upload");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName, {
      type: "whiteboard",
    });
    boardId = board.id;

    // Hold the scene save so the in-progress dock is observable. The free
    // workspace has no R2 credentials, so the image settles as a local copy.
    const saveGate = createGate();
    await page.route("**/api/boards/*/scene", async (route) => {
      if (route.request().method() === "PUT") await saveGate.wait;
      await route.continue();
    });

    await page.goto(`/boards/${boardId}`);
    const whiteboard = page.locator(".masar-whiteboard");
    await expect(whiteboard).toBeVisible();
    await expect(whiteboard.locator("canvas").first()).toBeVisible();

    const canvas = whiteboard.locator("canvas").first();
    const box = await canvas.boundingBox();
    if (!box) throw new Error("Could not measure the whiteboard canvas");
    await dropFiles(page, canvas, [{ name: "canvas.png", buffer: PNG }], {
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
    });

    await expect(page.getByText(/Saving 1 image/)).toBeVisible();
    saveGate.release();
    await expect(page.getByText(/Stored on this device/)).toBeVisible();

    await expect
      .poll(async () => {
        const response = await page.request.get(`/api/boards/${boardId}/scene`);
        const body = (await response.json()) as {
          scene: { scene: string };
        };
        const scene = JSON.parse(body.scene.scene || "{}") as {
          files?: Record<string, { dataURL?: unknown }>;
        };
        return Object.values(scene.files ?? {}).some(
          (file) => typeof file.dataURL === "string" && file.dataURL.startsWith("data:image/"),
        );
      })
      .toBe(true);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("opens a whiteboard from the sidebar, autosaves drawings and renames it", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Whiteboard project"));
  const whiteboardName = uniqueName("Canvas");
  const whiteboardDescription = uniqueName("Whiteboard description");

  try {
    const whiteboard = await createBoard(page.request, whiteboardName, {
      projectId: project.id,
      type: "whiteboard",
      description: whiteboardDescription,
    });

    await page.goto("/");
    const sidebar = page.locator("aside").first();

    const whiteboardLink = sidebar.getByRole("link", {
      name: new RegExp(whiteboardName),
    });
    await whiteboardLink.click();
    await expect(page).toHaveURL(new RegExp(`/boards/${whiteboard.id}$`));
    await expect(page.locator(".excalidraw")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(whiteboardDescription, { exact: true })).toBeVisible();

    const canvas = page.locator(".excalidraw canvas.interactive").first();
    const box = await canvas.boundingBox();
    if (!box) throw new Error("Could not measure the whiteboard canvas");
    await page.getByTitle("Rectangle — R or 2").click();
    await page.mouse.move(box.x + 160, box.y + 140);
    await page.mouse.down();
    await page.mouse.move(box.x + 300, box.y + 240, { steps: 8 });
    await page.mouse.up();

    await expect
      .poll(
        async () => {
          const sceneResponse = await page.request.get(`/api/boards/${whiteboard.id}/scene`);
          if (!sceneResponse.ok()) return false;
          const sceneBody = (await sceneResponse.json()) as {
            scene: { scene: string };
          };
          return sceneBody.scene.scene.includes('"type":"rectangle"');
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    await page.reload();
    await expect(page.locator(".excalidraw")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(whiteboardDescription, { exact: true })).toBeVisible();

    const renamed = `${whiteboardName} renamed`;
    await page.getByRole("button", { name: "Whiteboard settings" }).click();
    const settings = page.getByRole("dialog");
    await settings.getByLabel("Name").fill(renamed);
    await settings.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("heading", { name: renamed })).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, project.id);
  }
});

test("centers an off-origin scene when the whiteboard opens", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Whiteboard centering"));
  const boardName = uniqueName("Centered canvas");
  let boardId: string | undefined;

  const contentCenters = async (): Promise<{
    contentCenterX: number;
    contentCenterY: number;
    canvasCenterX: number;
    canvasCenterY: number;
  } | null> => {
    const scan = await page.evaluate(() => {
      const canvasElement = document.querySelector<HTMLCanvasElement>(".excalidraw canvas.static");
      if (!canvasElement) return null;
      const ctx = canvasElement.getContext("2d");
      if (!ctx) return null;
      const { width, height } = canvasElement;
      const data = ctx.getImageData(0, 0, width, height).data;
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = (y * width + x) * 4;
          if (data[i] === 231 && data[i + 1] === 245 && data[i + 2] === 255) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) return null;
      return { width, height, minX, minY, maxX, maxY };
    });
    if (!scan) return null;
    return {
      contentCenterX: (scan.minX + scan.maxX) / 2,
      contentCenterY: (scan.minY + scan.maxY) / 2,
      canvasCenterX: scan.width / 2,
      canvasCenterY: scan.height / 2,
    };
  };

  try {
    const board = await createBoard(page.request, boardName, {
      projectId: project.id,
      type: "whiteboard",
    });
    boardId = board.id;

    // A rectangle far from the scene origin: Excalidraw's scroll-to-content
    // heuristic would settle on a skewed view, but the app centers the
    // content bounds when the board opens.
    const scene = JSON.stringify({
      elements: [
        {
          id: "off-origin-rect",
          type: "rectangle",
          x: 1200,
          y: 800,
          width: 200,
          height: 100,
          backgroundColor: "#e7f5ff",
        },
      ],
      appState: { scrollX: 0, scrollY: 0, zoom: { value: 1 } },
      files: {},
    });
    const saved = await page.request.put(`/api/boards/${boardId}/scene`, {
      data: { scene },
    });
    expect(saved.ok()).toBe(true);

    await page.goto(`/boards/${boardId}`);
    const canvas = page.locator(".excalidraw canvas.static");
    await expect(canvas).toBeVisible({ timeout: 15_000 });

    let centers: Awaited<ReturnType<typeof contentCenters>> = null;
    await expect
      .poll(async () => {
        centers = await contentCenters();
        return centers;
      })
      .not.toBeNull();
    expect(centers).not.toBeNull();

    expect(Math.abs(centers!.contentCenterX - centers!.canvasCenterX)).toBeLessThanOrEqual(12);
    expect(Math.abs(centers!.contentCenterY - centers!.canvasCenterY)).toBeLessThanOrEqual(12);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
    await deleteProject(page.request, project.id);
  }
});

test("fits overflowing content into the canvas by default", async ({ page }) => {
  const errors = collectPageErrors(page);
  const project = await createProject(page.request, uniqueName("Whiteboard fit"));
  const boardName = uniqueName("Fitted canvas");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName, {
      projectId: project.id,
      type: "whiteboard",
    });
    boardId = board.id;

    // Wider than the whiteboard canvas, so the default view must zoom out.
    const scene = JSON.stringify({
      elements: [
        {
          id: "wide-rect",
          type: "rectangle",
          x: 400,
          y: 300,
          width: 2000,
          height: 100,
          backgroundColor: "#e7f5ff",
        },
      ],
      appState: { scrollX: 0, scrollY: 0, zoom: { value: 1 } },
      files: {},
    });
    const saved = await page.request.put(`/api/boards/${boardId}/scene`, {
      data: { scene },
    });
    expect(saved.ok()).toBe(true);

    await page.goto(`/boards/${boardId}`);
    const canvas = page.locator(".excalidraw canvas.static");
    await expect(canvas).toBeVisible({ timeout: 15_000 });

    let rect: Awaited<ReturnType<typeof scanCanvasFill>> = null;
    await expect
      .poll(async () => {
        rect = await scanCanvasFill(page, [231, 245, 255]);
        return rect;
      })
      .not.toBeNull();

    // The whole rectangle is visible (no clipping) and centered.
    expect(rect!.minX).toBeGreaterThanOrEqual(0);
    expect(rect!.minY).toBeGreaterThanOrEqual(0);
    expect(rect!.maxX).toBeLessThanOrEqual(rect!.width);
    expect(rect!.maxY).toBeLessThanOrEqual(rect!.height);
    expect(Math.abs((rect!.minX + rect!.maxX) / 2 - rect!.width / 2)).toBeLessThanOrEqual(12);
    expect(Math.abs((rect!.minY + rect!.maxY) / 2 - rect!.height / 2)).toBeLessThanOrEqual(12);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
    await deleteProject(page.request, project.id);
  }
});

test("restores the saved viewport when Remember my view is on", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Remember my view");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName, {
      type: "whiteboard",
    });
    boardId = board.id;

    // A saved viewport: the rectangle is at scene (100,100) and the stored
    // scroll renders it at canvas (400,450) at zoom 1.
    const scene = JSON.stringify({
      elements: [
        {
          id: "remember-rect",
          type: "rectangle",
          x: 100,
          y: 100,
          width: 200,
          height: 100,
          backgroundColor: "#e7f5ff",
        },
      ],
      appState: { scrollX: 300, scrollY: 350, zoom: { value: 1 } },
      files: {},
    });
    const saved = await page.request.put(`/api/boards/${boardId}/scene`, {
      data: { scene },
    });
    expect(saved.ok()).toBe(true);

    await page.goto(`/boards/${boardId}`);
    const canvas = page.locator(".excalidraw canvas.static");
    await expect(canvas).toBeVisible({ timeout: 15_000 });

    // Enable the preference and wait for the patch to persist.
    await page.getByRole("button", { name: "Whiteboard view options" }).click();
    const preferenceUpdate = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}` &&
        response.request().method() === "PATCH",
    );
    await page.getByRole("menuitemcheckbox", { name: "Remember my view" }).click();
    await preferenceUpdate;

    await page.reload();
    await expect(page.locator(".excalidraw canvas.static")).toBeVisible({ timeout: 15_000 });

    let rect: Awaited<ReturnType<typeof scanCanvasFill>> = null;
    await expect
      .poll(async () => {
        rect = await scanCanvasFill(page, [231, 245, 255]);
        return rect;
      })
      .not.toBeNull();

    // The saved viewport wins: the rectangle renders at (400,450) at full
    // scale instead of being re-fitted into the center of the canvas.
    expect(Math.abs(rect!.minX - 400)).toBeLessThanOrEqual(8);
    expect(Math.abs(rect!.minY - 450)).toBeLessThanOrEqual(8);
    expect(Math.abs(rect!.maxX - rect!.minX - 200)).toBeLessThanOrEqual(10);
    expect(Math.abs(rect!.maxY - rect!.minY - 100)).toBeLessThanOrEqual(10);
    expect(Math.abs((rect!.minY + rect!.maxY) / 2 - rect!.height / 2)).toBeGreaterThan(20);

    // The preference persists across reloads.
    await page.getByRole("button", { name: "Whiteboard view options" }).click();
    await expect(page.getByRole("menuitemcheckbox", { name: "Remember my view" })).toHaveAttribute(
      "data-state",
      "checked",
    );
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("keeps the current viewport when sync applies a remote scene", async ({ page }) => {
  const errors = collectPageErrors(page);
  const boardName = uniqueName("Whiteboard sync viewport");
  let boardId: string | undefined;

  // updateScene applies raw elements without Excalidraw's restore defaults,
  // so synced elements must carry the full element shape.
  const rectElement = (
    id: string,
    x: number,
    y: number,
    width: number,
    height: number,
    backgroundColor: string,
  ): Record<string, unknown> => ({
    id,
    type: "rectangle",
    x,
    y,
    width,
    height,
    backgroundColor,
    angle: 0,
    strokeColor: "#1e1e1e",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    seed: 1,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: [],
    updated: 1,
    link: null,
    locked: false,
  });

  try {
    const board = await createBoard(page.request, boardName, {
      type: "whiteboard",
    });
    boardId = board.id;

    const localRect = rectElement("local-rect", 100, 100, 200, 100, "#e7f5ff");
    const scene = (appState: Record<string, unknown>, extra: unknown[] = []) =>
      JSON.stringify({
        elements: [localRect, ...extra],
        appState: { scrollX: 0, scrollY: 0, zoom: { value: 1 }, ...appState },
        files: {},
      });
    const saved = await page.request.put(`/api/boards/${boardId}/scene`, {
      data: { scene: scene({}) },
    });
    expect(saved.ok()).toBe(true);

    await installDesktopBridge(page);
    await page.goto(`/boards/${boardId}`);
    const canvas = page.locator(".excalidraw canvas.static");
    await expect(canvas).toBeVisible({ timeout: 15_000 });

    let before: Awaited<ReturnType<typeof scanCanvasFill>> = null;
    await expect
      .poll(async () => {
        before = await scanCanvasFill(page, [231, 245, 255]);
        return before;
      })
      .not.toBeNull();

    // The initial fitted scene is saved right after load; wait for that save
    // to drain so it cannot overwrite the remote scene below.
    await expect(page.getByText("Saved", { exact: true })).toBeVisible({ timeout: 15_000 });

    // A remote device saves the same rectangle with a wildly different
    // viewport plus a new element.
    const remoteSaved = await page.request.put(`/api/boards/${boardId}/scene`, {
      data: {
        scene: scene({ scrollX: 3000, scrollY: 2000, zoom: { value: 2 } }, [
          rectElement("remote-rect", 400, 400, 150, 80, "#d3f9d8"),
        ]),
      },
    });
    expect(remoteSaved.ok()).toBe(true);

    await page.evaluate(() => {
      const testWindow = window as unknown as { __masarEmitSync?: (phase: string) => void };
      testWindow.__masarEmitSync?.("syncing");
      testWindow.__masarEmitSync?.("idle");
    });

    // The new element appears…
    await expect
      .poll(async () => scanCanvasFill(page, [211, 249, 216]), { timeout: 15_000 })
      .not.toBeNull();

    // …and the current viewport is untouched.
    const after = await scanCanvasFill(page, [231, 245, 255]);
    expect(after).not.toBeNull();
    expect(Math.abs(after!.minX - before!.minX)).toBeLessThanOrEqual(2);
    expect(Math.abs(after!.minY - before!.minY)).toBeLessThanOrEqual(2);
    expect(Math.abs(after!.maxX - before!.maxX)).toBeLessThanOrEqual(2);
    expect(Math.abs(after!.maxY - before!.maxY)).toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("shows a load error and reloads the whiteboard scene", async ({ page }) => {
  const boardName = uniqueName("E2E Whiteboard Load Error");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName, {
      type: "whiteboard",
    });
    boardId = board.id;

    let sceneRequests = 0;
    await page.route(`**/api/boards/${boardId}/scene`, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      sceneRequests += 1;
      if (sceneRequests === 1) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Scene service unavailable" }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto(`/boards/${boardId}`);
    await expect(
      page.getByRole("heading", {
        name: "Could not load this whiteboard",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText("Scene service unavailable")).toBeVisible();

    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(page.locator(".excalidraw")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".masar-whiteboard canvas.interactive").first()).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: "Could not load this whiteboard",
        exact: true,
      }),
    ).toHaveCount(0);
    expect(sceneRequests).toBeGreaterThanOrEqual(2);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("shows a save error and retries the whiteboard save", async ({ page }) => {
  const boardName = uniqueName("E2E Whiteboard Save Retry");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName, {
      type: "whiteboard",
    });
    boardId = board.id;

    let saveAttempts = 0;
    await page.route(`**/api/boards/${boardId}/scene`, async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      const body = route.request().postDataJSON() as { scene?: string };
      if (!body.scene || !sceneHasRectangleElement(body.scene)) {
        await route.continue();
        return;
      }
      saveAttempts += 1;
      if (saveAttempts === 1) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Temporary save failure" }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto(`/boards/${boardId}`);
    await drawRectangle(page);

    const retry = page.getByRole("button", {
      name: "Couldn’t save — retry",
      exact: true,
    });
    await expect(retry).toBeVisible();
    await expect(retry).toHaveAttribute("title", "Temporary save failure");

    const retried = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/boards/${boardId}/scene` &&
        response.request().method() === "PUT" &&
        response.status() === 200,
    );
    await retry.click();
    expect((await retried).ok()).toBe(true);
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    expect(saveAttempts).toBeGreaterThanOrEqual(2);

    await expect
      .poll(async () => {
        const response = await page.request.get(`/api/boards/${boardId}/scene`);
        const body = (await response.json()) as {
          scene: { scene: string };
        };
        return sceneHasRectangleElement(body.scene.scene);
      })
      .toBe(true);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("shows the too-large status when a whiteboard save is rejected", async ({ page }) => {
  const boardName = uniqueName("E2E Whiteboard Too Large");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName, {
      type: "whiteboard",
    });
    boardId = board.id;

    await page.route(`**/api/boards/${boardId}/scene`, async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      const body = route.request().postDataJSON() as { scene?: string };
      if (!body.scene || !sceneHasRectangleElement(body.scene)) {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 413,
        contentType: "application/json",
        body: JSON.stringify({
          error: "This whiteboard is too large to save. Reduce the number or size of images.",
        }),
      });
    });

    await page.goto(`/boards/${boardId}`);
    await drawRectangle(page);

    await expect(
      page.getByText("Too large to save — reduce images", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Couldn’t save — retry", exact: true }),
    ).toHaveCount(0);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("rejects non-image whiteboard drops with a clear error", async ({ page }) => {
  const boardName = uniqueName("E2E Whiteboard Rejection");
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName, {
      type: "whiteboard",
    });
    boardId = board.id;

    await page.goto(`/boards/${boardId}`);
    const whiteboard = page.locator(".masar-whiteboard");
    await expect(whiteboard).toBeVisible();
    const canvas = whiteboard.locator("canvas").first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    if (!box) throw new Error("Could not measure the whiteboard canvas");

    await dropFiles(
      page,
      canvas,
      [
        {
          name: "notes.txt",
          buffer: Buffer.from("this is not an image"),
          mimeType: "text/plain",
        },
      ],
      {
        clientX: box.x + box.width / 2,
        clientY: box.y + box.height / 2,
      },
    );

    await expect(
      page.getByText("Only image files can be added to whiteboards", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText(/notes\.txt: choose .* images\./)).toBeVisible();

    await expect
      .poll(async () => {
        const response = await page.request.get(`/api/boards/${boardId}/scene`);
        const body = (await response.json()) as {
          scene: { scene: string };
        };
        const scene = JSON.parse(body.scene.scene || "{}") as {
          files?: Record<string, unknown>;
        };
        return Object.keys(scene.files ?? {}).length;
      })
      .toBe(0);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("surfaces a failed cloud upload and retries with a canonical scene", async ({ page }) => {
  const boardName = uniqueName("E2E Whiteboard Cloud Retry");
  const imageId = "image-e2e-whiteboard-retry";
  let boardId: string | undefined;

  try {
    const board = await createBoard(page.request, boardName, {
      type: "whiteboard",
    });
    boardId = board.id;

    await mockPremiumImageStorage(page, imageId, Promise.resolve());

    let putAttempts = 0;
    await page.route(`**/api/boards/${boardId}/scene`, async (route) => {
      const request = route.request();
      if (request.method() === "GET") {
        await route.continue();
        return;
      }
      if (request.method() !== "PUT") {
        await route.continue();
        return;
      }
      putAttempts += 1;
      if (putAttempts === 1) {
        // The server stores the embedded scene when cloud upload is
        // unavailable, which leaves the renderer's upload item retryable.
        await route.continue();
        return;
      }

      const payload = request.postDataJSON() as { scene?: string };
      const scene = JSON.parse(payload.scene ?? "{}") as {
        files?: Record<string, Record<string, unknown>>;
      };
      const files = Object.fromEntries(
        Object.entries(scene.files ?? {}).map(([fileId, file]) => [
          fileId,
          { ...file, dataURL: `masar://${imageId}` },
        ]),
      );
      const canonical = JSON.stringify({ ...scene, files });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          scene: {
            boardId,
            scene: canonical,
            updatedAt: new Date().toISOString(),
          },
        }),
      });
    });

    await page.goto(`/boards/${boardId}`);
    const whiteboard = page.locator(".masar-whiteboard");
    await expect(whiteboard).toBeVisible();
    const canvas = whiteboard.locator("canvas").first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    if (!box) throw new Error("Could not measure the whiteboard canvas");

    await dropFiles(page, canvas, [{ name: "cloud.png", buffer: PNG }], {
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
    });

    const failedDock = page.getByRole("status").filter({ hasText: "Couldn’t upload 1 image" });
    await expect(failedDock).toBeVisible({ timeout: 15_000 });
    await expect(
      failedDock.getByText("Cloud upload failed. Stored on this device.", {
        exact: true,
      }),
    ).toBeVisible();
    const retry = failedDock.getByRole("button", {
      name: "Retry",
      exact: true,
    });
    await expect(retry).toBeVisible();

    await expect
      .poll(async () => {
        const response = await page.request.get(`/api/boards/${boardId}/scene`);
        const body = (await response.json()) as {
          scene: { scene: string };
        };
        const scene = JSON.parse(body.scene.scene || "{}") as {
          files?: Record<string, { dataURL?: unknown }>;
        };
        return Object.values(scene.files ?? {}).some(
          (file) => typeof file.dataURL === "string" && file.dataURL.startsWith("data:image/"),
        );
      })
      .toBe(true);

    await retry.click();
    await expect(page.getByText("Uploaded to cloud storage", { exact: true })).toBeVisible();
    await expect(page.getByText("Couldn’t upload 1 image", { exact: true })).toHaveCount(0);
    expect(putAttempts).toBeGreaterThanOrEqual(2);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});
