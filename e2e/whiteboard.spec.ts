import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createGate,
  createProject,
  deleteBoard,
  deleteProject,
  dropFiles,
  PNG,
  uniqueName,
} from "./helpers";

test("shows image storage feedback while a whiteboard scene saves", async ({
  page,
}) => {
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
        const response = await page.request.get(
          `/api/boards/${boardId}/scene`,
        );
        const body = (await response.json()) as {
          scene: { scene: string };
        };
        const scene = JSON.parse(body.scene.scene || "{}") as {
          files?: Record<string, { dataURL?: unknown }>;
        };
        return Object.values(scene.files ?? {}).some(
          (file) =>
            typeof file.dataURL === "string" &&
            file.dataURL.startsWith("data:image/"),
        );
      })
      .toBe(true);
  } finally {
    if (boardId) await deleteBoard(page.request, boardId);
  }
});

test("opens a whiteboard from the sidebar, autosaves drawings and renames it", async ({
  page,
}) => {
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
    await expect(
      page.getByText(whiteboardDescription, { exact: true }),
    ).toBeVisible();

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
          const sceneResponse = await page.request.get(
            `/api/boards/${whiteboard.id}/scene`,
          );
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
    await expect(
      page.getByText(whiteboardDescription, { exact: true }),
    ).toBeVisible();

    const renamed = `${whiteboardName} renamed`;
    await page
      .getByRole("button", { name: "Whiteboard settings" })
      .click();
    const settings = page.getByRole("dialog");
    await settings.getByLabel("Name").fill(renamed);
    await settings.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("heading", { name: renamed })).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await deleteProject(page.request, project.id);
  }
});
