import { serve } from "@hono/node-server";

import { getLocalUser } from "@/lib/server/desktop";
import {
  ensureSampleWorkspace,
  isSampleSeedingEnabled,
} from "@/lib/server/sample";
import { createLocalApp } from "./app";

const port = Number(process.env.PORT ?? 4782);
const hostname = process.env.HOSTNAME?.trim() || "127.0.0.1";
const staticDir = process.env.MASAR_STATIC_DIR?.trim() || undefined;
const app = createLocalApp({ staticDir });

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error(`Invalid PORT: ${process.env.PORT}`);
}

/**
 * Fresh installations open with a sample project so every feature can be
 * explored before real work exists. Runs before the server accepts requests,
 * so the first workspace read already includes the sample. Premium sync
 * mirrors are skipped (MASAR_SYNC_SCOPE), and failure is never fatal: the
 * workspace simply starts empty.
 */
async function seedSampleWorkspace(): Promise<void> {
  if (!isSampleSeedingEnabled()) return;
  try {
    const user = await getLocalUser();
    const seeded = await ensureSampleWorkspace(user.id);
    if (seeded) {
      console.log("[masar] seeded the sample project for a fresh workspace");
    }
  } catch (error) {
    console.warn(
      `[masar] sample project seeding skipped: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

let server: ReturnType<typeof serve> | null = null;
let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[masar] local server shutting down (${signal})`);
  server?.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3_000).unref();
};

void (async () => {
  await seedSampleWorkspace();
  server = serve({ fetch: app.fetch, hostname, port }, (info) => {
    console.log(
      `[masar] local server listening on http://${hostname}:${info.port}${
        staticDir ? ` (renderer: ${staticDir})` : ""
      }`,
    );
  });
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
})();
