import { describe, expect, it } from "vitest";

import { rateLimitMessage, retryAfterSeconds } from "../desktop/src/premium/client";

const now = Date.parse("2026-12-29T12:00:00.000Z");

describe("premium client retry-after handling", () => {
  it("parses delta-seconds retry-after headers", () => {
    expect(retryAfterSeconds("120", now)).toBe(120);
    expect(retryAfterSeconds("0", now)).toBe(0);
  });

  it("parses HTTP-date retry-after headers", () => {
    expect(retryAfterSeconds("Wed, 30 Dec 2026 12:00:00 GMT", now)).toBe(86_400);
  });

  it("returns null for missing or malformed headers", () => {
    expect(retryAfterSeconds(null, now)).toBeNull();
    expect(retryAfterSeconds("", now)).toBeNull();
    expect(retryAfterSeconds("garbage", now)).toBeNull();
  });

  it("clamps past dates to null so callers never wait forever", () => {
    expect(retryAfterSeconds("Mon, 01 Jan 2020 00:00:00 GMT", now)).toBeNull();
  });

  it("still formats a human message", () => {
    expect(rateLimitMessage("120", now)).toContain("2 minutes");
    expect(rateLimitMessage(null, now)).toContain("few minutes");
  });
});
