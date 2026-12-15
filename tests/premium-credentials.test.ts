import { describe, expect, it } from "vitest";

import {
  parseCredentials,
  parseEmail,
  parseRegistration,
} from "../src/lib/premium-credentials";

describe("desktop credential parsing", () => {
  it("forwards passwords exactly as typed", () => {
    const credentials = parseCredentials({
      email: "  User@Example.com  ",
      password: "  pässwörd-🔐  ",
    });
    expect(credentials).toEqual({
      email: "User@Example.com",
      password: "  pässwörd-🔐  ",
    });
  });

  it("preserves internal whitespace, case and Unicode", () => {
    const password = "  My  Correct Horse 🔐 Пароль  ";
    expect(
      parseCredentials({ email: "user@example.com", password }).password,
    ).toBe(password);
  });

  it("trims registration name and email but not password", () => {
    const password = "  padded secret  ";
    expect(
      parseRegistration({
        name: "  Reset Tester  ",
        email: "  TEST@Example.com ",
        password,
      }),
    ).toEqual({
      name: "Reset Tester",
      email: "TEST@Example.com",
      password,
    });
  });

  it("accepts a 128-character password with boundary padding", () => {
    const password = `  ${"a".repeat(128)}  `;
    expect(
      parseCredentials({ email: "user@example.com", password }).password,
    ).toBe(password);
  });

  it("rejects missing, non-string, blank and oversized passwords", () => {
    const email = "user@example.com";
    expect(() => parseCredentials({ email })).toThrow("Password is required.");
    expect(() => parseCredentials({ email, password: 12345 })).toThrow(
      "Password is required.",
    );
    expect(() =>
      parseCredentials({ email, password: "   \t\n  " }),
    ).toThrow("Password is required.");
    expect(() =>
      parseCredentials({ email, password: "a".repeat(129) }),
    ).toThrow("Password is too long.");
    expect(() =>
      parseCredentials({ email, password: ` ${"a".repeat(129)} ` }),
    ).toThrow("Password is too long.");
    expect(() =>
      parseCredentials({
        email,
        password: ` ${"a".repeat(128)}${" ".repeat(1_000)}`,
      }),
    ).toThrow("Password is too long.");
  });

  it("validates emails and input shapes", () => {
    expect(parseEmail("  user@example.com  ")).toBe("user@example.com");
    expect(() => parseEmail("not-an-email")).toThrow(
      "Enter a valid email address.",
    );
    expect(() => parseEmail("  ")).toThrow("Email is required.");
    expect(() => parseCredentials(null)).toThrow("Invalid credentials.");
    expect(() => parseCredentials("nope")).toThrow("Invalid credentials.");
  });
});
