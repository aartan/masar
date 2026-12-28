import { expect, test, type Page } from "@playwright/test";

import { emitSyncStatus, installDesktopBridge } from "./helpers";

/**
 * Sign-in on a fresh device: the main process reports `initialSync` through
 * the bridge, the renderer gates the app, and the gate lifts (or is dismissed)
 * as the status stream evolves. The bridge mock is the browser stand-in for
 * the Electron preload. Assertions avoid the shared e2e database's content
 * (other specs create projects), so "the app is usable again" is proven by a
 * click reaching the sidebar's Create project button.
 */

const syncingGate = (page: Page) =>
  page.locator('[role="status"]').filter({ hasText: "Syncing your workspace" });

const errorGate = (page: Page) =>
  page.locator('[role="alert"]').filter({ hasText: "Couldn't sync your workspace" });

/** Opens the create-project dialog; only succeeds once the gate is gone. */
async function expectAppUsable(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: "Create a project" }),
  ).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
}

test.describe("initial sync on sign-in", () => {
  test("gates the app while syncing and lifts when the sync completes", async ({ page }) => {
    await installDesktopBridge(page, { syncPhase: "syncing", initialSync: true });
    await page.goto("/");

    const gate = syncingGate(page);
    await expect(gate).toBeVisible();

    // The gate covers the whole window, so no app content is presented.
    const viewport = page.viewportSize();
    const box = await gate.boundingBox();
    expect(box).not.toBeNull();
    // Subpixel rounding on fractional device-pixel ratios can nudge the
    // measured box by a fraction of a CSS pixel.
    expect(Math.abs(box!.width - viewport!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(box!.height - viewport!.height)).toBeLessThanOrEqual(1);

    await emitSyncStatus(page, "idle", { initialSync: false });

    await expect(syncingGate(page)).toHaveCount(0);
    await expectAppUsable(page);
  });

  test("offers an escape hatch after a delay and never re-gates after dismissal", async ({
    page,
  }) => {
    await page.clock.install();
    await installDesktopBridge(page, { syncPhase: "syncing", initialSync: true });
    await page.goto("/");

    await expect(syncingGate(page)).toBeVisible();

    // The escape hatch must not appear immediately — quick syncs never show it.
    await expect(page.getByRole("button", { name: "Start using Masar now" })).toHaveCount(0);

    await page.clock.fastForward(10_000);
    await page.getByRole("button", { name: "Start using Masar now" }).click();

    await expect(syncingGate(page)).toHaveCount(0);
    await expectAppUsable(page);

    // The main process cleared the flag, so even a reload never re-gates.
    await page.reload();
    await expect(syncingGate(page)).toHaveCount(0);
    await expectAppUsable(page);
  });

  test("shows an error with retry and continue-anyway actions", async ({ page }) => {
    await installDesktopBridge(page, {
      syncPhase: "error",
      initialSync: true,
      lastError: "You are offline. Local changes are saved and will sync later.",
    });
    await page.goto("/");

    const gate = errorGate(page);
    await expect(gate).toBeVisible();
    await expect(gate).toContainText(
      "You are offline. Local changes are saved and will sync later.",
    );

    // Continue anyway dismisses the gate without stopping anything.
    await gate.getByRole("button", { name: "Continue anyway" }).click();
    await expect(errorGate(page)).toHaveCount(0);
    await expectAppUsable(page);
  });

  test("stays up across a preliminary idle until the download truly completes", async ({
    page,
  }) => {
    await installDesktopBridge(page, { syncPhase: "syncing", initialSync: true });
    await page.goto("/");

    await expect(syncingGate(page)).toBeVisible();

    // A preliminary cycle can end while data is still pending: the main
    // process keeps the flag set and the gate must not lift into the empty
    // workspace.
    await emitSyncStatus(page, "idle", { initialSync: true });
    await expect(syncingGate(page)).toBeVisible();

    // The following cycle finishes the download and the gate lifts with data.
    await emitSyncStatus(page, "syncing", { initialSync: true });
    await emitSyncStatus(page, "idle", { initialSync: false });
    await expect(syncingGate(page)).toHaveCount(0);
    await expectAppUsable(page);
  });

  test("retrying from the error state re-enters syncing and completes", async ({ page }) => {
    await installDesktopBridge(page, {
      syncPhase: "error",
      initialSync: true,
      lastError: "You are offline. Local changes are saved and will sync later.",
    });
    // The real engine broadcasts `syncing` when a retry cycle starts.
    await page.addInitScript(() => {
      const testWindow = window as unknown as {
        masarDesktop: {
          syncNow: () => Promise<unknown>;
          dismissInitialSync: () => Promise<void>;
        };
        __masarEmitSync?: (phase: string, initialSync?: boolean, lastError?: string | null) => void;
      };
      const originalSyncNow = testWindow.masarDesktop.syncNow;
      testWindow.masarDesktop.syncNow = async () => {
        testWindow.__masarEmitSync?.("syncing", true, null);
        return originalSyncNow();
      };
    });
    await page.goto("/");

    await errorGate(page).getByRole("button", { name: "Retry" }).click();
    await expect(syncingGate(page)).toBeVisible();

    await emitSyncStatus(page, "idle", { initialSync: false });
    await expect(syncingGate(page)).toHaveCount(0);
    await expectAppUsable(page);
  });
});
