import { describe, expect, it } from "vitest";

import { validateNoteLinkUrl } from "@/lib/note-link";

describe("validateNoteLinkUrl", () => {
  it("accepts http and https URLs with a host", () => {
    expect(validateNoteLinkUrl("https://example.com")).toEqual({
      ok: true,
      url: "https://example.com",
    });
    expect(validateNoteLinkUrl("http://example.com/path?q=1")).toEqual({
      ok: true,
      url: "http://example.com/path?q=1",
    });
  });

  it("prefixes bare web addresses with https", () => {
    expect(validateNoteLinkUrl("example.com")).toEqual({
      ok: true,
      url: "https://example.com",
    });
    expect(validateNoteLinkUrl("sub.example.com/page")).toEqual({
      ok: true,
      url: "https://sub.example.com/page",
    });
  });

  it("accepts hosts with a port", () => {
    expect(validateNoteLinkUrl("https://example.com:8080/path")).toEqual({
      ok: true,
      url: "https://example.com:8080/path",
    });
    expect(validateNoteLinkUrl("http://localhost:3000")).toEqual({
      ok: true,
      url: "http://localhost:3000",
    });
    expect(validateNoteLinkUrl("localhost:3000/docs")).toEqual({
      ok: true,
      url: "https://localhost:3000/docs",
    });
    expect(validateNoteLinkUrl("192.168.1.10:8080")).toEqual({
      ok: true,
      url: "https://192.168.1.10:8080",
    });
  });

  it("does not mistake a scheme followed by digits for a host and port", () => {
    expect(validateNoteLinkUrl("javascript:1").ok).toBe(false);
  });

  it("accepts mailto and tel links", () => {
    expect(validateNoteLinkUrl("mailto:user@example.com")).toEqual({
      ok: true,
      url: "mailto:user@example.com",
    });
    expect(validateNoteLinkUrl("tel:+15551234567")).toEqual({
      ok: true,
      url: "tel:+15551234567",
    });
    expect(validateNoteLinkUrl("tel:(555) 123-4567")).toEqual({
      ok: true,
      url: "tel:(555)123-4567",
    });
  });

  it("rejects disallowed protocols outright", () => {
    expect(validateNoteLinkUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateNoteLinkUrl("data:text/html,x").ok).toBe(false);
    expect(validateNoteLinkUrl("file:///etc/passwd").ok).toBe(false);
  });

  it("rejects empty and whitespace input", () => {
    expect(validateNoteLinkUrl("")).toEqual({ ok: false, message: "Enter a link." });
    expect(validateNoteLinkUrl("   ").ok).toBe(false);
  });

  it("rejects values with internal whitespace", () => {
    expect(validateNoteLinkUrl("https://exa mple.com").ok).toBe(false);
  });

  it("rejects incomplete web addresses", () => {
    expect(validateNoteLinkUrl("https://").ok).toBe(false);
    expect(validateNoteLinkUrl("foo").ok).toBe(false);
    expect(validateNoteLinkUrl("foo.").ok).toBe(false);
    expect(validateNoteLinkUrl("https://example.com:").ok).toBe(false);
  });

  it("rejects incomplete mailto and tel links", () => {
    expect(validateNoteLinkUrl("mailto:").ok).toBe(false);
    expect(validateNoteLinkUrl("mailto:not-an-email").ok).toBe(false);
    expect(validateNoteLinkUrl("tel:").ok).toBe(false);
    expect(validateNoteLinkUrl("tel:abc").ok).toBe(false);
  });

  it("rejects javascript-ish schemes regardless of casing", () => {
    expect(validateNoteLinkUrl("JAVASCRIPT:alert(1)").ok).toBe(false);
    expect(validateNoteLinkUrl("JaVaScRiPt:alert(1)").ok).toBe(false);
  });
});
