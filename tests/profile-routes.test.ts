import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getDb } from "@/db";
import { getLocalUser } from "@/lib/server/desktop";
import { createLocalApp } from "@/server/app";
import { PNG_BYTES } from "./helpers/image-fixtures";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const API_URL = "https://sync.example.test";
const TOKEN = "premium-session-token";

const PROFILE = {
  id: "profile-user-1",
  name: "Profile User",
  email: "profile@example.test",
  imageUrl: "/v1/images/avatar-1",
};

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

beforeEach(() => {
  process.env.MASAR_SYNC_SCOPE = "profile-test-user";
  process.env.MASAR_API_URL = API_URL;
  process.env.MASAR_SYNC_TOKEN = TOKEN;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.MASAR_SYNC_SCOPE;
  delete process.env.MASAR_API_URL;
  delete process.env.MASAR_SYNC_TOKEN;
});

function request(path: string, init: RequestInit = {}) {
  return app.request(`http://localhost${path}`, init);
}

function avatarBody(
  file = new File([new Uint8Array(PNG_BYTES)], "pixel.png", { type: "image/png" }),
): FormData {
  const form = new FormData();
  form.append("file", file);
  return form;
}

function stubFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) =>
    handler(String(input), init),
  );
  vi.stubGlobal("fetch", mock);
  return mock;
}

describe("profile avatar proxy routes", () => {
  it("uploads an avatar with the premium session token", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    stubFetch((url, init) => {
      calls.push({ url, init });
      return Response.json({ profile: PROFILE }, { status: 201 });
    });

    const response = await request("/api/profile/avatar", {
      method: "POST",
      body: avatarBody(),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ profile: PROFILE });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${API_URL}/v1/profile/avatar`);
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toMatchObject({
      Authorization: `Bearer ${TOKEN}`,
    });
    expect(calls[0]?.init.headers).toHaveProperty("Idempotency-Key");

    const form = calls[0]?.init.body as FormData;
    expect(form.get("file")).toBeInstanceOf(File);
  });

  it("derives a stable fallback key when the caller omits it", async () => {
    const keys: string[] = [];
    stubFetch((_url, init) => {
      keys.push((init.headers as Record<string, string>)["Idempotency-Key"] ?? "");
      return Response.json({ profile: PROFILE }, { status: 201 });
    });

    const first = await request("/api/profile/avatar", {
      method: "POST",
      body: avatarBody(),
    });
    const second = await request("/api/profile/avatar", {
      method: "POST",
      body: avatarBody(),
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it("forwards the upload attempt idempotency key", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    stubFetch((url, init) => {
      calls.push({ url, init });
      return Response.json({ profile: PROFILE }, { status: 201 });
    });

    const response = await request("/api/profile/avatar", {
      method: "POST",
      headers: { "Idempotency-Key": "attempt-key-1" },
      body: avatarBody(),
    });

    expect(response.status).toBe(201);
    expect(calls[0]?.init.headers).toMatchObject({
      "Idempotency-Key": "attempt-key-1",
    });
  });

  it("rejects an oversized idempotency key before calling the premium API", async () => {
    const fetchMock = stubFetch(() => Response.json({}));

    const response = await request("/api/profile/avatar", {
      method: "POST",
      headers: { "Idempotency-Key": "x".repeat(201) },
      body: avatarBody(),
    });

    expect(response.status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("removes an avatar", async () => {
    const calls: string[] = [];
    stubFetch((url, init) => {
      calls.push(`${init.method} ${url}`);
      return Response.json({ profile: { ...PROFILE, imageUrl: null } });
    });

    const response = await request("/api/profile/avatar", { method: "DELETE" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      profile: { ...PROFILE, imageUrl: null },
    });
    expect(calls).toEqual([`DELETE ${API_URL}/v1/profile/avatar`]);
  });

  it("responds 409 when premium storage is not configured", async () => {
    const fetchMock = stubFetch(() => Response.json({}));
    delete process.env.MASAR_API_URL;
    delete process.env.MASAR_SYNC_TOKEN;

    const upload = await request("/api/profile/avatar", {
      method: "POST",
      body: avatarBody(),
    });
    expect(upload.status).toBe(409);
    expect(await upload.json()).toMatchObject({
      error: expect.stringContaining("premium sync"),
    });

    const remove = await request("/api/profile/avatar", { method: "DELETE" });
    expect(remove.status).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a request without a file before calling the premium API", async () => {
    const fetchMock = stubFetch(() => Response.json({}));

    const response = await request("/api/profile/avatar", {
      method: "POST",
      body: new FormData(),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("file"),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects oversized avatars before calling the premium API", async () => {
    const fetchMock = stubFetch(() => Response.json({}));

    const response = await request("/api/profile/avatar", {
      method: "POST",
      body: avatarBody(
        new File([new Uint8Array(5.5 * 1024 * 1024)], "huge.png", {
          type: "image/png",
        }),
      ),
    });

    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-image uploads before calling the premium API", async () => {
    const fetchMock = stubFetch(() => Response.json({}));

    const spoofed = await request("/api/profile/avatar", {
      method: "POST",
      body: avatarBody(new File(["not really a png"], "pixel.png", { type: "image/png" })),
    });
    expect(spoofed.status).toBe(422);

    const html = await request("/api/profile/avatar", {
      method: "POST",
      body: avatarBody(new File(["<html></html>"], "photo.png", { type: "text/html" })),
    });
    expect(html.status).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces premium API errors with their status", async () => {
    stubFetch(() =>
      Response.json(
        { error: "An active subscription is required.", code: "subscription_required" },
        { status: 402 },
      ),
    );

    const response = await request("/api/profile/avatar", {
      method: "POST",
      body: avatarBody(),
    });

    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({
      error: "An active subscription is required.",
    });
  });
});
