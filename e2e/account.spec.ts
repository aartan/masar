import { expect, test, type Page } from "@playwright/test";

import { DISCONNECTED_PREMIUM_STATUS, installDesktopBridge, PNG } from "./helpers";

const ACTIVE_STATUS = {
  connected: true,
  user: {
    id: "user-ada",
    name: "Ada Lovelace",
    email: "ada@example.test",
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

const REGISTERED_STATUS = {
  ...ACTIVE_STATUS,
  user: {
    id: "user-new",
    name: "New Person",
    email: "new@example.test",
  },
};

const EXPIRED_STATUS = {
  connected: true,
  user: {
    id: "user-grace",
    name: "Grace Hopper",
    email: "grace@example.test",
  },
  entitlement: {
    entitled: false,
    reason: "expired",
    status: "canceled",
    currentPeriodEnd: "2026-10-01T00:00:00.000Z",
    trialEnd: null,
    cancelAtPeriodEnd: false,
  },
  subscription: {
    planName: "Masar Pro",
    amount: 1200,
    currency: "usd",
    interval: "month",
    status: "canceled",
    currentPeriodEnd: "2026-10-01T00:00:00.000Z",
    trialStart: null,
    trialEnd: null,
    cancelAtPeriodEnd: false,
    canceledAt: "2026-09-30T00:00:00.000Z",
  },
  billingConfigured: true,
  error: null,
};

type TestWindow = Window & {
  masarDesktop?: Record<string, unknown>;
  __accountCalls?: {
    login: Array<{ email: string; password: string }>;
    register: Array<{ name: string; email: string; password: string }>;
    logout: number;
    sync: number;
    importCount: number;
    refreshCount: number;
    checkoutCount: number;
    portalCount: number;
  };
};

function heading(page: Page, name: string | RegExp, level: 2 | 3) {
  return page.getByRole("heading", { name, level, exact: true });
}

test("validates sign in, signs in through the bridge and signs out", async ({ page }) => {
  await installDesktopBridge(page);
  await page.addInitScript(
    ({ connected, disconnected }) => {
      const testWindow = window as TestWindow;
      const calls = {
        login: [] as Array<{ email: string; password: string }>,
        register: [] as Array<{ name: string; email: string; password: string }>,
        logout: 0,
        sync: 0,
        importCount: 0,
        refreshCount: 0,
        checkoutCount: 0,
        portalCount: 0,
      };
      testWindow.__accountCalls = calls;
      testWindow.masarDesktop!.login = async (credentials: { email: string; password: string }) => {
        calls.login.push(credentials);
        return connected;
      };
      testWindow.masarDesktop!.logout = async () => {
        calls.logout += 1;
        return disconnected;
      };
      testWindow.masarDesktop!.syncNow = async () => {
        calls.sync += 1;
        return { phase: "idle" };
      };
    },
    { connected: ACTIVE_STATUS, disconnected: DISCONNECTED_PREMIUM_STATUS },
  );

  await page.goto("/account");
  await expect(heading(page, "Sign in", 3)).toBeVisible();

  const form = page.locator("form").filter({ has: page.locator("#account-email") });
  const submit = form.getByRole("button", { name: "Sign in", exact: true });

  await submit.click();
  await expect(page.getByRole("alert")).toContainText(
    "Enter a valid email and a password of at least 8 characters.",
  );
  expect((await page.evaluate(() => (window as TestWindow).__accountCalls?.login))?.length).toBe(0);

  await page.getByLabel("Email").fill("ada@example.test");
  await page.getByLabel("Password").fill("short");
  await submit.click();
  await expect(page.getByRole("alert")).toContainText(
    "Enter a valid email and a password of at least 8 characters.",
  );

  await page.getByLabel("Password").fill("correct-horse");
  await submit.click();

  await expect(heading(page, "Ada Lovelace", 3)).toBeVisible();
  await expect(page.getByText("ada@example.test", { exact: true })).toBeVisible();
  await expect(heading(page, "Account", 2)).toBeVisible();
  await expect(heading(page, "Import & Export", 2)).toBeVisible();
  await expect(heading(page, "Delete account", 2)).toBeVisible();
  await expect(page.getByRole("link", { name: "Delete account" })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as TestWindow).__accountCalls?.sync ?? 0))
    .toBe(1);

  const calls = await page.evaluate(() => (window as TestWindow).__accountCalls);
  expect(calls?.login).toEqual([{ email: "ada@example.test", password: "correct-horse" }]);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(heading(page, "Account", 2)).toBeVisible();
  const signInDescription =
    "Sign in to sync your workspace across devices and access your cloud subscription.";
  const registerDescription =
    "Create an account to enable cloud sync and access your workspace across devices.";
  await expect(page.getByText(signInDescription)).toBeVisible();
  await page.getByRole("button", { name: "Register", exact: true }).click();
  await expect(page.getByText(registerDescription)).toBeVisible();
  await expect(page.getByText(signInDescription)).toHaveCount(0);
  await expect(heading(page, "Delete account", 2)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Delete account" })).toHaveCount(0);
  expect(await page.evaluate(() => (window as TestWindow).__accountCalls?.logout)).toBe(1);
});

test("registers a new account after validating name and password", async ({ page }) => {
  await installDesktopBridge(page);
  await page.addInitScript((registered) => {
    const testWindow = window as TestWindow;
    const calls = {
      login: [] as Array<{ email: string; password: string }>,
      register: [] as Array<{ name: string; email: string; password: string }>,
      logout: 0,
      sync: 0,
      importCount: 0,
      refreshCount: 0,
      checkoutCount: 0,
      portalCount: 0,
    };
    testWindow.__accountCalls = calls;
    testWindow.masarDesktop!.register = async (credentials: {
      name: string;
      email: string;
      password: string;
    }) => {
      calls.register.push(credentials);
      return registered;
    };
    testWindow.masarDesktop!.syncNow = async () => {
      calls.sync += 1;
      return { phase: "idle" };
    };
  }, REGISTERED_STATUS);

  await page.goto("/account");
  await page.getByRole("button", { name: "Register", exact: true }).click();
  await expect(heading(page, "Create an account", 3)).toBeVisible();

  const form = page.locator("form").filter({ has: page.locator("#account-email") });
  const submit = form.getByRole("button", {
    name: "Create account",
    exact: true,
  });

  await page.getByLabel("Email").fill("new@example.test");
  await page.getByLabel("Password").fill("long-enough");
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("Enter your name.");

  await page.getByLabel("Name").fill("New Person");
  await page.getByLabel("Password").fill("short");
  await submit.click();
  await expect(page.getByRole("alert")).toContainText(
    "Enter a valid email and a password of at least 8 characters.",
  );
  expect((await page.evaluate(() => (window as TestWindow).__accountCalls?.register))?.length).toBe(
    0,
  );

  await page.getByLabel("Password").fill("long-enough");
  await submit.click();

  await expect(heading(page, "New Person", 3)).toBeVisible();
  await expect(page.getByText("new@example.test", { exact: true })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as TestWindow).__accountCalls?.sync ?? 0))
    .toBe(1);
  expect(await page.evaluate(() => (window as TestWindow).__accountCalls?.register)).toEqual([
    {
      name: "New Person",
      email: "new@example.test",
      password: "long-enough",
    },
  ]);
});

test("imports local work, refreshes status and opens billing actions", async ({ page }) => {
  await installDesktopBridge(page, { premiumStatus: EXPIRED_STATUS });
  await page.addInitScript((expired) => {
    const testWindow = window as TestWindow;
    const calls = {
      login: [] as Array<{ email: string; password: string }>,
      register: [] as Array<{ name: string; email: string; password: string }>,
      logout: 0,
      sync: 0,
      importCount: 0,
      refreshCount: 0,
      checkoutCount: 0,
      portalCount: 0,
    };
    testWindow.__accountCalls = calls;
    testWindow.masarDesktop!.importLocalWorkspace = async () => {
      calls.importCount += 1;
      return calls.importCount === 1 ? { boards: 0, tasks: 0 } : { boards: 2, tasks: 5 };
    };
    testWindow.masarDesktop!.refreshBilling = async () => {
      calls.refreshCount += 1;
      return expired;
    };
    testWindow.masarDesktop!.startCheckout = async () => {
      calls.checkoutCount += 1;
      return { url: "https://example.test/checkout" };
    };
    testWindow.masarDesktop!.openPortal = async () => {
      calls.portalCount += 1;
      return { url: "https://example.test/portal" };
    };
  }, EXPIRED_STATUS);

  await page.goto("/account");
  await expect(heading(page, "Grace Hopper", 3)).toBeVisible();
  await expect(page.getByText("Your subscription ended on October 1, 2026.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage billing" })).toBeVisible();

  await page.getByRole("button", { name: "Import local workspace" }).click();
  await expect(page.getByRole("status")).toContainText("There is no local workspace to import");

  await page.getByRole("button", { name: "Import local workspace" }).click();
  await expect(page.getByText("Local workspace imported")).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);

  await page.getByRole("button", { name: "Refresh status" }).click();
  await expect(page.getByText("Account status refreshed")).toBeVisible();

  await page.getByRole("button", { name: "Manage billing" }).click();
  await expect(page.getByRole("status")).toContainText("Finish billing in your browser");

  await page.getByRole("button", { name: "Subscribe" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as TestWindow).__accountCalls))
    .toMatchObject({
      importCount: 2,
      refreshCount: 1,
      checkoutCount: 1,
      portalCount: 1,
    });
  await expect(heading(page, "Grace Hopper", 3)).toBeVisible();
});

test("shows the deleted notice and removes the query string", async ({ page }) => {
  await installDesktopBridge(page);
  await page.goto("/account?deleted=1");

  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole("status")).toContainText(
    "Your Masar account and all synced data were permanently deleted.",
  );
  await expect(heading(page, "Sign in", 3)).toBeVisible();
});

test("removes and re-uploads a profile picture across navigation and reload", async ({ page }) => {
  const status = {
    ...ACTIVE_STATUS,
    user: {
      ...ACTIVE_STATUS.user,
      imageUrl: "/v1/images/avatar-0",
    },
  };
  await installDesktopBridge(page, { premiumStatus: status });
  // Mirror the main process refreshing the stored session snapshot from
  // /v1/auth/me (served by the local /api/me proxy in this browser stand-in).
  await page.addInitScript(() => {
    const bridge = (
      window as unknown as {
        masarDesktop?: {
          getPremiumStatus?: () => Promise<{
            user?: Record<string, unknown>;
            [key: string]: unknown;
          }>;
        };
      }
    ).masarDesktop;
    if (!bridge?.getPremiumStatus) return;
    const original = bridge.getPremiumStatus.bind(bridge);
    bridge.getPremiumStatus = async () => {
      const current = await original();
      try {
        const body = (await fetch("/api/me").then((response) => response.json())) as {
          user?: { id?: string; name?: string; email?: string; imageUrl?: string | null };
        };
        if (!body.user?.id) return current;
        const imageUrl =
          typeof body.user.imageUrl === "string"
            ? body.user.imageUrl.replace(/^\/api\/images\//, "/v1/images/")
            : null;
        return {
          ...current,
          user: {
            ...current.user,
            id: body.user.id,
            name: body.user.name,
            email: body.user.email,
            imageUrl,
          },
        };
      } catch {
        return current;
      }
    };
  });

  let currentImageId: string | null = "avatar-0";
  let uploadVersion = 0;
  const uploadKeys: string[] = [];

  await page.route("**/api/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "user-ada",
          name: "Ada Lovelace",
          email: "ada@example.test",
          imageUrl: currentImageId ? `/api/images/${currentImageId}` : null,
          imageStorage: true,
        },
      }),
    }),
  );
  await page.route("**/api/profile/avatar", async (route) => {
    const method = route.request().method();
    const profileBase = {
      id: "user-ada",
      name: "Ada Lovelace",
      email: "ada@example.test",
    };
    if (method === "POST") {
      uploadKeys.push(route.request().headers()["idempotency-key"] ?? "");
      uploadVersion += 1;
      currentImageId = `avatar-${uploadVersion}`;
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          profile: { ...profileBase, imageUrl: `/v1/images/${currentImageId}` },
        }),
      });
      return;
    }
    if (method === "DELETE") {
      currentImageId = null;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ profile: { ...profileBase, imageUrl: null } }),
      });
      return;
    }
    await route.continue();
  });
  await page.route(/\/api\/images\/avatar-\d+$/, (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG }),
  );

  await page.goto("/account");

  const settingsAvatar = page.locator('main button[aria-label*="profile picture"] img');
  const sidebarAvatar = page.locator(
    '#workspace-sidebar [role="img"][aria-label="Ada Lovelace"] img',
  );
  await expect(settingsAvatar).toHaveAttribute("src", "/api/images/avatar-0");
  await expect(sidebarAvatar).toHaveAttribute("src", "/api/images/avatar-0");

  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove picture" }).click();
  await expect(settingsAvatar).toHaveCount(0);
  await expect(sidebarAvatar).toHaveCount(0);
  await expect(
    page.locator(
      '#workspace-sidebar [role="img"][aria-label="Ada Lovelace"] [data-slot="avatar-fallback"]',
    ),
  ).toHaveText("AL");

  const [firstChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Upload profile picture" }).click(),
  ]);
  await firstChooser.setFiles({ name: "avatar.png", mimeType: "image/png", buffer: PNG });
  await page.getByRole("button", { name: "Save picture" }).click();
  await expect(settingsAvatar).toHaveAttribute("src", "/api/images/avatar-1");
  await expect(sidebarAvatar).toHaveAttribute("src", "/api/images/avatar-1");
  expect(uploadKeys).toHaveLength(1);
  expect(uploadKeys[0]).toBeTruthy();

  await page.getByRole("link", { name: "Overview" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(sidebarAvatar).toHaveAttribute("src", "/api/images/avatar-1");
  await page.getByRole("button", { name: "Settings menu" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(settingsAvatar).toHaveAttribute("src", "/api/images/avatar-1");
  await expect(sidebarAvatar).toHaveAttribute("src", "/api/images/avatar-1");

  await page.reload();
  await expect(settingsAvatar).toHaveAttribute("src", "/api/images/avatar-1");
  await expect(sidebarAvatar).toHaveAttribute("src", "/api/images/avatar-1");

  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove picture" }).click();
  await expect(settingsAvatar).toHaveCount(0);
  const [secondChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Upload profile picture" }).click(),
  ]);
  await secondChooser.setFiles({ name: "avatar.png", mimeType: "image/png", buffer: PNG });
  await page.getByRole("button", { name: "Save picture" }).click();
  await expect(settingsAvatar).toHaveAttribute("src", "/api/images/avatar-2");
  await expect(sidebarAvatar).toHaveAttribute("src", "/api/images/avatar-2");
  expect(uploadKeys).toHaveLength(2);
  expect(uploadKeys[1]).toBeTruthy();
  expect(uploadKeys[1]).not.toBe(uploadKeys[0]);
});

test("opens the profile picture picker from the avatar by mouse and keyboard", async ({ page }) => {
  await installDesktopBridge(page, { premiumStatus: ACTIVE_STATUS });
  await page.goto("/account");

  const trigger = page.getByRole("button", { name: "Upload profile picture" });
  await expect(trigger).toBeVisible();
  await expect(page.getByText("Changes sync automatically while you're signed in.")).toHaveCount(0);
  await expect(page.getByText(/JPG, PNG or WebP/)).toHaveCount(0);

  const [mouseChooser] = await Promise.all([page.waitForEvent("filechooser"), trigger.click()]);
  await mouseChooser.setFiles({
    name: "avatar.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect(page.getByText("New picture selected.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Choose a different profile picture" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Cancel" }).click();

  const resetTrigger = page.getByRole("button", { name: "Upload profile picture" });
  await resetTrigger.focus();
  const [keyboardChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.keyboard.press("Enter"),
  ]);
  await keyboardChooser.setFiles({
    name: "avatar-2.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect(page.getByText("New picture selected.")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(resetTrigger).toBeVisible();

  const [invalidChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    resetTrigger.click(),
  ]);
  await invalidChooser.setFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not an image"),
  });
  await expect(page.getByRole("alert")).toContainText(
    "Only JPG, PNG and WebP images are accepted.",
  );
  await expect(page.getByText("New picture selected.")).toHaveCount(0);
});
