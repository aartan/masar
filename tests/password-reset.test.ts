import { afterEach, describe, expect, it, vi } from "vitest";

import { PremiumApiClient, rateLimitMessage } from "../desktop/src/premium/client";
import type { PremiumApiError } from "../desktop/src/premium/client";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PremiumApiClient.requestPasswordReset", () => {
  it("posts the email without an Authorization header", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            message:
              "If an account exists for that email, we've sent password reset instructions.",
          }),
          {
            status: 202,
            headers: { "content-type": "application/json" },
          },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    // Even a client that already holds a session token must not send it: the
    // request endpoint is intentionally unauthenticated.
    const client = new PremiumApiClient("http://127.0.0.1:8787", "session-token");
    await expect(
      client.requestPasswordReset("person@example.test"),
    ).resolves.toEqual({
      message:
        "If an account exists for that email, we've sent password reset instructions.",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      "http://127.0.0.1:8787/v1/auth/password-reset/request",
    );
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(JSON.parse(String(init?.body))).toEqual({
      email: "person@example.test",
    });
  });

  it("surfaces the API error message and code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: "Password reset is not available right now. Please try again later.",
            code: "password_reset_unavailable",
          }),
          {
            status: 503,
            headers: { "content-type": "application/json" },
          },
        ),
      ),
    );

    const client = new PremiumApiClient("http://127.0.0.1:8787");
    await expect(
      client.requestPasswordReset("person@example.test"),
    ).rejects.toMatchObject({
      name: "PremiumApiError",
      status: 503,
      code: "password_reset_unavailable",
      message:
        "Password reset is not available right now. Please try again later.",
    } satisfies Partial<PremiumApiError>);
  });

  it("maps network failures to a connection message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    const client = new PremiumApiClient("http://127.0.0.1:8787");
    await expect(
      client.requestPasswordReset("person@example.test"),
    ).rejects.toMatchObject({
      name: "PremiumApiError",
      status: 0,
      message:
        "Could not reach the sync server. Check your connection and API address.",
    } satisfies Partial<PremiumApiError>);
  });
});

describe("rate-limited requests", () => {
  function stub429(headers: Record<string, string>, body: string | null) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 429, headers })),
    );
  }

  it("reports the Retry-After wait even when the edge sends no body", async () => {
    stub429({ "retry-after": "120" }, null);

    await expect(
      new PremiumApiClient("http://127.0.0.1:8787").login("a@example.test", "pw"),
    ).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      message: "Too many attempts. Try again in about 2 minutes.",
    } satisfies Partial<PremiumApiError>);
  });

  it("prefers the wait time over the API's generic message but keeps its code", async () => {
    stub429(
      { "retry-after": "30", "content-type": "application/json" },
      JSON.stringify({
        error: "Too many attempts. Please try again later.",
        code: "rate_limited",
      }),
    );

    await expect(
      new PremiumApiClient("http://127.0.0.1:8787").login("a@example.test", "pw"),
    ).rejects.toMatchObject({
      code: "rate_limited",
      message: "Too many attempts. Try again in about 1 minute.",
    });
  });

  it("falls back to a generic wait without a usable Retry-After", async () => {
    stub429({}, "<html>Too Many Requests</html>");

    await expect(
      new PremiumApiClient("http://127.0.0.1:8787").login("a@example.test", "pw"),
    ).rejects.toMatchObject({
      message: "Too many attempts. Please wait a few minutes and try again.",
    });
  });

  it("reads HTTP-date Retry-After values", () => {
    const now = Date.parse("2026-12-21T10:00:00Z");
    expect(rateLimitMessage("Mon, 21 Dec 2026 10:10:00 GMT", now)).toBe(
      "Too many attempts. Try again in about 10 minutes.",
    );
    expect(rateLimitMessage("Mon, 21 Dec 2026 09:00:00 GMT", now)).toBe(
      "Too many attempts. Please wait a few minutes and try again.",
    );
  });
});
