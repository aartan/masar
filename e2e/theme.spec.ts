import { expect, test } from "@playwright/test";

import { collectPageErrors } from "./helpers";

/**
 * Covers the theme provider: explicit themes persist across reloads, and the
 * system preference follows `prefers-color-scheme` changes live (the provider
 * subscribes with useSyncExternalStore).
 */
test("explicit theme selection persists across reloads", async ({ page }) => {
  const errors = collectPageErrors(page);

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  const sidebar = page.locator("aside").first();
  await sidebar.getByRole("button", { name: "Settings menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Appearance" }).hover();
  await page.getByRole("menuitemradio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.keyboard.press("Escape");

  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);

  expect(errors).toEqual([]);
});

test("system theme follows the OS preference and reacts live", async ({ page }) => {
  const errors = collectPageErrors(page);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  const sidebar = page.locator("aside").first();
  await sidebar.getByRole("button", { name: "Settings menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Appearance" }).hover();
  await page.getByRole("menuitemradio", { name: "System" }).click();
  await page.keyboard.press("Escape");

  await expect(page.locator("html")).toHaveClass(/dark/);

  // Changing the OS preference must update the resolved theme without a
  // reload, via the matchMedia subscription.
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);

  expect(errors).toEqual([]);
});
