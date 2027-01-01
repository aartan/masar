/**
 * Audit dev-DB setup: ensure the canonical local workspace user exists, then
 * seed deterministic sample data owned by it (the signed-out app renders only
 * boards owned by the local user). Idempotent; local data/app.db only.
 *
 * Usage:
 *   npm run audit:setup
 */
import "./load-env";

import { execSync } from "node:child_process";

import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";

import { resolveDatabaseConfig } from "../src/db/config";
import { users } from "../src/db/schema";

const LOCAL_USER = {
  id: "local-user",
  name: "Local workspace",
  email: "local@masar.app",
  emailVerified: true,
} as const;

const config = resolveDatabaseConfig();
const database = drizzle(createClient(config));

async function main() {
  await database.insert(users).values(LOCAL_USER).onConflictDoNothing();

  const seedArgs = ["tsx", "scripts/seed.ts", "--email", LOCAL_USER.email, "--force"];
  execSync(`npx ${seedArgs.join(" ")}`, { stdio: "inherit" });

  console.log("[audit-setup] Local workspace user ensured and sample data seeded.");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
