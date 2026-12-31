import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getDb } from "@/db";
import { projectUserProfiles } from "@/db/schema";
import { getLocalUser } from "@/lib/server/desktop";
import { createLocalApp } from "@/server/app";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const PREMIUM_USER_ID = "premium-user-1";

let test: TestDatabase;
let app: ReturnType<typeof createLocalApp>;

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  getDb();
  await getLocalUser();
  app = createLocalApp();
});

afterAll(async () => {
  await test.close();
  delete process.env.DATABASE_URL;
});

beforeEach(async () => {
  await test.db.delete(projectUserProfiles);
  process.env.MASAR_SYNC_SCOPE = PREMIUM_USER_ID;
  process.env.MASAR_SYNC_USER_ID = PREMIUM_USER_ID;
  process.env.MASAR_SYNC_USER_NAME = "Premium Person";
  process.env.MASAR_SYNC_USER_EMAIL = "premium@example.test";
  process.env.MASAR_API_URL = "https://sync.example.test";
  process.env.MASAR_SYNC_TOKEN = "premium-session-token";
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.MASAR_SYNC_SCOPE;
  delete process.env.MASAR_SYNC_USER_ID;
  delete process.env.MASAR_SYNC_USER_NAME;
  delete process.env.MASAR_SYNC_USER_EMAIL;
  delete process.env.MASAR_API_URL;
  delete process.env.MASAR_SYNC_TOKEN;
});

function stubProfileFetch(imageUrl: string | null) {
  const mock = vi.fn(async () =>
    Response.json({
      user: {
        id: PREMIUM_USER_ID,
        name: "Premium Person",
        email: "premium@example.test",
        imageUrl,
      },
    }),
  );
  vi.stubGlobal("fetch", mock);
  return mock;
}

describe("GET /api/me current profile identity", () => {
  it("returns the premium account id and its current profile image", async () => {
    stubProfileFetch("/v1/images/avatar-1");

    const response = await app.request("http://localhost/api/me");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      user: {
        id: PREMIUM_USER_ID,
        imageUrl: "/api/images/avatar-1",
      },
    });
  });

  it("falls back to the cached profile image when the premium lookup fails", async () => {
    await test.db.insert(projectUserProfiles).values({
      projectId: "shared-project",
      userId: PREMIUM_USER_ID,
      name: "Premium Person",
      imageUrl: "/api/images/cached-avatar",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    const response = await app.request("http://localhost/api/me");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      user: {
        id: PREMIUM_USER_ID,
        imageUrl: "/api/images/cached-avatar",
      },
    });
  });

  it("treats a successful empty premium profile as a removed picture", async () => {
    await test.db.insert(projectUserProfiles).values({
      projectId: "shared-project",
      userId: PREMIUM_USER_ID,
      name: "Premium Person",
      imageUrl: "/api/images/cached-avatar",
    });
    stubProfileFetch(null);

    const response = await app.request("http://localhost/api/me");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      user: {
        id: PREMIUM_USER_ID,
        imageUrl: null,
      },
    });
  });

  it("keeps the local workspace identity free of a profile image", async () => {
    delete process.env.MASAR_SYNC_SCOPE;
    delete process.env.MASAR_SYNC_USER_ID;
    delete process.env.MASAR_SYNC_USER_NAME;
    delete process.env.MASAR_SYNC_USER_EMAIL;
    delete process.env.MASAR_API_URL;
    delete process.env.MASAR_SYNC_TOKEN;

    const response = await app.request("http://localhost/api/me");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      user: {
        id: "local-user",
        imageUrl: null,
      },
    });
  });
});
