import { expect, test, type Page } from "@playwright/test";

const GENERIC_MESSAGE =
  "If an account exists for that email, we've sent password reset instructions.";

const disconnectedStatus = {
  connected: false,
  user: null,
  entitlement: null,
  subscription: null,
  billingConfigured: false,
  error: null,
};

type TestWindow = Window & {
  masarDesktop?: unknown;
  __resetEmail?: string;
};

async function installFakeBridge(
  page: Page,
  options: { fail?: boolean; delayMs?: number } = {},
) {
  await page.addInitScript(
    ({ status, message, fail, delayMs }) => {
      const testWindow = window as TestWindow;
      testWindow.masarDesktop = {
        initialTheme: "system",
        setTheme: async (theme: string) => theme,
        getState: async () => ({
          isDesktop: true as const,
          mode: "local" as const,
          version: "test",
        }),
        getPremiumStatus: async () => status,
        login: async () => status,
        register: async () => status,
        requestPasswordReset: async (email: string) => {
          testWindow.__resetEmail = email;
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          if (fail) {
            throw new Error(
              "Could not reach the sync server. Check your connection and API address.",
            );
          }
          return { message };
        },
        logout: async () => status,
        deleteAccount: async () => ({ status, cleanupWarning: null }),
        startCheckout: async () => ({ url: "https://example.test" }),
        openPortal: async () => ({ url: "https://example.test" }),
        refreshBilling: async () => status,
        syncNow: async () => ({
          phase: "disconnected",
          lastSyncedAt: null,
          pendingChanges: 0,
          lastError: null,
          lastConflictCount: 0,
          skippedChanges: 0,
        }),
        getSyncStatus: async () => ({
          phase: "disconnected",
          lastSyncedAt: null,
          pendingChanges: 0,
          lastError: null,
          lastConflictCount: 0,
          skippedChanges: 0,
        }),
        importLocalWorkspace: async () => ({ boards: 0, tasks: 0 }),
        notifyDataChanged: async () => undefined,
        onSyncStatus: () => () => undefined,
        onNavigate: () => () => undefined,
      };
    },
    {
      status: disconnectedStatus,
      message: GENERIC_MESSAGE,
      fail: options.fail ?? false,
      delayMs: options.delayMs ?? 0,
    },
  );
}

test("forgot password appears on sign in only and returns to sign in", async ({
  page,
}) => {
  await installFakeBridge(page);
  await page.goto("/account");

  const cardTitle = (name: string) =>
    page.locator('[data-slot="card-title"]', { hasText: name });
  const forgot = page.getByRole("button", { name: "Forgot password?" });
  await expect(cardTitle("Sign in")).toBeVisible();
  await expect(forgot).toBeVisible();

  await page.getByRole("button", { name: "Register" }).click();
  await expect(cardTitle("Create an account")).toBeVisible();
  await expect(forgot).toHaveCount(0);

  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(cardTitle("Sign in")).toBeVisible();
  await forgot.click();
  await expect(cardTitle("Reset password")).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();

  await page.getByRole("button", { name: "Back to sign in" }).click();
  await expect(cardTitle("Sign in")).toBeVisible();
});

test("requesting a reset shows a loading state and the generic confirmation", async ({
  page,
}) => {
  await installFakeBridge(page, { delayMs: 400 });
  await page.goto("/account");

  await expect(page.getByRole("button", { name: "Forgot password?" })).toBeVisible();
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await page.getByLabel("Email").fill("person@example.test");

  const submit = page.getByRole("button", { name: "Send reset link" });
  await submit.click();
  await expect(submit).toBeDisabled();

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
  await expect(
    page.locator('[data-slot="card-title"]', { hasText: "Sign in" }),
  ).toBeVisible();
});

test("request errors are shown without leaving the reset form", async ({
  page,
}) => {
  await installFakeBridge(page, { fail: true });
  await page.goto("/account");

  await expect(page.getByRole("button", { name: "Forgot password?" })).toBeVisible();
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await page.getByLabel("Email").fill("person@example.test");
  await page.getByRole("button", { name: "Send reset link" }).click();

  await expect(page.getByRole("alert")).toContainText(
    "Could not reach the sync server",
  );
  await expect(
    page.locator('[data-slot="card-title"]', { hasText: "Reset password" }),
  ).toBeVisible();
  await expect(page.getByText("Check your email")).toHaveCount(0);
});
