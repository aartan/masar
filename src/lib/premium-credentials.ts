import type { PremiumCredentials, PremiumRegistration } from "./premium-types";

export function requireTrimmedString(
  value: unknown,
  field: string,
  max = 200,
): string {
  if (typeof value !== "string") throw new Error(`${field} is required.`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} is required.`);
  if (trimmed.length > max) throw new Error(`${field} is too long.`);
  return trimmed;
}

function requirePassword(value: unknown): string {
  if (typeof value !== "string") throw new Error("Password is required.");
  const canonical = value.trim();
  if (!canonical) throw new Error("Password is required.");
  if (value.length > 1024 || canonical.length > 128) {
    throw new Error("Password is too long.");
  }
  return value;
}

export function parseEmail(value: unknown): string {
  const email = requireTrimmedString(value, "Email", 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Enter a valid email address.");
  }
  return email;
}

export function parseCredentials(input: unknown): PremiumCredentials {
  if (!input || typeof input !== "object") throw new Error("Invalid credentials.");
  const record = input as Record<string, unknown>;
  return {
    email: parseEmail(record.email),
    password: requirePassword(record.password),
  };
}

export function parseRegistration(input: unknown): PremiumRegistration {
  const credentials = parseCredentials(input);
  const record = input as Record<string, unknown>;
  return {
    ...credentials,
    name: requireTrimmedString(record.name, "Name", 80),
  };
}
