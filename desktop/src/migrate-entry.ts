// Unlike scripts/migrate.ts, this reads the migrations folder from
// MASAR_MIGRATIONS_DIR because a packaged app's working directory is not the
// repo root. Exit code 0 means migrations applied cleanly.
import { createClient } from "@libsql/client";

import { migrateDatabase } from "../../src/db/migrate";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  const migrationsFolder = process.env.MASAR_MIGRATIONS_DIR;

  if (!url) throw new Error("DATABASE_URL is not set");
  if (!migrationsFolder) throw new Error("MASAR_MIGRATIONS_DIR is not set");

  const client = createClient({ url });
  try {
    await migrateDatabase(client, migrationsFolder);
    console.log("migrations applied");
  } finally {
    client.close();
  }
}

main()
  .then(() => {
    // Electron's utilityProcess keeps the child alive on its IPC channel even
    // after the event loop drains, so exit explicitly to signal completion.
    process.exit(0);
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
