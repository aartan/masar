import { expect, test, type Page } from "@playwright/test";

import { installDesktopBridge } from "./helpers";

const GENERIC_MESSAGE =
  "If an account exists for that email, we've sent password reset instructions.";

type TestWindow = Window & {
  masarDesktop?: Record<string, unknown>;
  __resetEmail?: string;
  __releaseReset?: () => void;
};

async function installResetBridge(
  page: Page,
  options: { fail?: boolean; gated?: boolean } = {},
) {
  await installDesktopBridge(page, { syncPhase: "disconnected" });
  await page.addInitScript(
    ({ message, fail, gated }) => {
      const testWindow = window as TestWindow;
      const release = gated
        ? new Promise<void>((resolve) => {
            testWindow.__releaseReset = resolve;
          })
        : Promise.resolve();
      testWindow.masarDesktop!.requestPasswordReset = async (email: string) => {
        testWindow.__resetEmail = email;
        await release;
        if (fail) {
          throw new Error(
            "Could not reach the sync server. Check your connection and API address.",
          );
        }
        return { message };
      };
    },
    {
      message: GENERIC_MESSAGE,
      fail: options.fail ?? false,
      gated: options.gated ?? false,
    },
  );
}

// CardTitle renders a div, not a heading, so there is no role to query.
function cardTitle(page: Page, name: string) {
  return page.locator('[data-slot="card-title"]', { hasText: name });
}

test("forgot password appears on sign in only and returns to sign in", async ({
  page,
}) => {
  await installResetBridge(page);
  await page.goto("/account");

  const forgot = page.getByRole("button", { name: "Forgot password?" });
  await expect(cardTitle(page, "Sign in")).toBeVisible();
  await expect(forgot).toBeVisible();

  await page.getByRole("button", { name: "Register" }).click();
  await expect(cardTitle(page, "Create an account")).toBeVisible();
  await expect(forgot).toHaveCount(0);

  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(cardTitle(page, "Sign in")).toBeVisible();
  await forgot.click();
  await expect(cardTitle(page, "Reset password")).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();

  await page.getByRole("button", { name: "Back to sign in" }).click();
  await expect(cardTitle(page, "Sign in")).toBeVisible();
});

test("requesting a reset shows a loading state and the generic confirmation", async ({
  page,
}) => {
  await installResetBridge(page, { gated: true });
  await page.goto("/account");

  await expect(page.getByRole("button", { name: "Forgot password?" })).toBeVisible();
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await page.getByLabel("Email").fill("person@example.test");

  const submit = page.getByRole("button", { name: "Send reset link" });
  await submit.click();
  await expect(submit).toBeDisabled();
  await page.evaluate(() => (window as TestWindow).__releaseReset?.());

  const status = page.getByRole("status").filter({ hasText: "Check your email" });
  await expect(status).toContainText("Check your email");
  await expect(status).toContainText(GENERIC_MESSAGE);
  await expect(
    status.getByText(/The link expires after a short time/),
  ).toBeVisible();

  const requested = await page.evaluate(
    () => (window as TestWindow).__resetEmail,
  );
  expect(requested).toBe("person@example.test");

  await page.getByRole("button", { name: "Back to sign in" }).click();
  await expect(cardTitle(page, "Sign in")).toBeVisible();
});

test("request errors are shown without leaving the reset form", async ({
  page,
}) => {
  await installResetBridge(page, { fail: true });
  await page.goto("/account");

  await expect(page.getByRole("button", { name: "Forgot password?" })).toBeVisible();
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await page.getByLabel("Email").fill("person@example.test");
  await page.getByRole("button", { name: "Send reset link" }).click();

  await expect(page.getByRole("alert")).toContainText(
    "Could not reach the sync server",
  );
  await expect(cardTitle(page, "Reset password")).toBeVisible();
  await expect(page.getByText("Check your email")).toHaveCount(0);
});
