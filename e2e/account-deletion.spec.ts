import { expect, test, type Page } from "@playwright/test";

import { DISCONNECTED_PREMIUM_STATUS, installDesktopBridge } from "./helpers";

const connectedStatus = {
  connected: true,
  user: {
    id: "user-delete-test",
    name: "Test User",
    email: "delete@example.test",
  },
  entitlement: {
    entitled: true,
    reason: "active",
    status: "active",
    currentPeriodEnd: null,
    trialEnd: null,
    cancelAtPeriodEnd: false,
  },
  subscription: null,
  billingConfigured: true,
  error: null,
};

type TestWindow = Window & {
  masarDesktop?: Record<string, unknown>;
  __deleteConfirmation?: string;
  __releaseDelete?: () => void;
};

async function installAccountBridge(page: Page, failDeletion = false) {
  await installDesktopBridge(page, {
    premiumStatus: connectedStatus,
    syncPhase: "disconnected",
  });
  await page.addInitScript(
    ({ disconnected, shouldFail }) => {
      const testWindow = window as TestWindow;
      testWindow.masarDesktop!.deleteAccount = async (confirmation: string) => {
        testWindow.__deleteConfirmation = confirmation;
        if (shouldFail) {
          throw new Error("The account could not be deleted. Try again.");
        }
        return { status: disconnected, cleanupWarning: null };
      };
    },
    { disconnected: DISCONNECTED_PREMIUM_STATUS, shouldFail: failDeletion },
  );
}

test("account settings links to the dedicated deletion view and cancel returns", async ({
  page,
}) => {
  await installAccountBridge(page);
  await page.goto("/account");

  await expect(page.getByText("Danger zone")).toHaveCount(0);
  await expect(
    page.getByText("Permanently remove your account and synced data."),
  ).toBeVisible();

  await page.getByRole("link", { name: "Delete account", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/delete$/);
  await expect(
    page.getByRole("heading", { name: "Delete account", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("This action is permanent")).toBeVisible();
  await expect(
    page.getByText("Your offline local workspace is not affected."),
  ).toBeVisible();

  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/\/account$/);
});

test("deletion requires the exact DELETE phrase and reports success", async ({
  page,
}) => {
  await installAccountBridge(page);
  await page.goto("/account/delete");

  const confirmButton = page.getByRole("button", {
    name: "Delete account permanently",
  });
  await expect(confirmButton).toBeDisabled();

  const input = page.getByLabel(/type DELETE to confirm/i);
  await input.fill("delete");
  await expect(confirmButton).toBeDisabled();

  await input.fill("DELETE");
  await expect(confirmButton).toBeEnabled();
  await confirmButton.click();

  const deletedTitle = page
    .getByRole("main")
    .locator('[data-slot="card-title"]', { hasText: /^Account deleted$/ });
  await expect(deletedTitle).toBeVisible();
  await expect(
    page.getByText(/Your offline local workspace is still available/),
  ).toBeVisible();

  const confirmation = await page.evaluate(
    () => (window as TestWindow).__deleteConfirmation,
  );
  expect(confirmation).toBe("DELETE");
});

test("deletion errors stay visible on the dedicated view", async ({ page }) => {
  await installAccountBridge(page, true);
  await page.goto("/account/delete");

  await page.getByLabel(/type DELETE to confirm/i).fill("DELETE");
  await page.getByRole("button", { name: "Delete account permanently" }).click();

  await expect(page.getByRole("alert")).toContainText(
    "The account could not be deleted",
  );
  await expect(page.getByText("This action is permanent")).toBeVisible();
});

test("deletion view explains browser-only and disconnected account states", async ({
  page,
}) => {
  await page.goto("/account/delete");

  await expect(
    page.getByText("Account deletion is available in the Masar desktop application."),
  ).toBeVisible();
  await expect(
    page.getByLabel(/type DELETE to confirm/i),
  ).toHaveCount(0);

  await page.getByRole("link", { name: "Back to account settings" }).click();
  await expect(page).toHaveURL(/\/account$/);

  await installDesktopBridge(page);
  await page.goto("/account/delete");

  await expect(
    page.getByText(/No premium account is connected/),
  ).toBeVisible();
  await expect(
    page.getByLabel(/type DELETE to confirm/i),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Back to account settings" }),
  ).toBeVisible();
});

test("deletion shows progress and a cleanup warning after succeeding", async ({
  page,
}) => {
  const warning = "Local cached files could not be removed. Delete them manually.";
  await installDesktopBridge(page, {
    premiumStatus: connectedStatus,
    syncPhase: "disconnected",
  });
  await page.addInitScript(
    ({ status, cleanupWarning }) => {
      const testWindow = window as TestWindow;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      testWindow.__releaseDelete = release;
      testWindow.masarDesktop!.deleteAccount = async (confirmation: string) => {
        testWindow.__deleteConfirmation = confirmation;
        await gate;
        return { status, cleanupWarning };
      };
    },
    { status: DISCONNECTED_PREMIUM_STATUS, cleanupWarning: warning },
  );
  await page.goto("/account/delete");

  const input = page.getByLabel(/type DELETE to confirm/i);
  await input.fill("DELETE");
  await page.getByRole("button", { name: "Delete account permanently" }).click();

  await expect(
    page.getByRole("button", { name: /Deleting account/ }),
  ).toBeDisabled();
  await expect(input).toBeDisabled();

  await page.evaluate(() => (window as TestWindow).__releaseDelete?.());

  await expect(
    page
      .getByRole("main")
      .locator('[data-slot="card-title"]', { hasText: /^Account deleted$/ }),
  ).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    warning,
  );
  await expect(
    page.getByRole("link", { name: "Back to account settings" }),
  ).toBeVisible();
});
