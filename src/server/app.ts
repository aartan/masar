import { readFileSync } from "node:fs";
import path from "node:path";

import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { handleRouteError } from "@/lib/api";
import { maxBackupBytes } from "@/backup/format";
import { boardRoutes } from "./routes/boards";
import { backupRoutes } from "./routes/backup";
import { collaborationRoutes } from "./routes/collaboration";
import { folderRoutes } from "./routes/folders";
import { imageRoutes } from "./routes/images";
import { profileRoutes } from "./routes/profile";
import { projectRoutes } from "./routes/projects";
import { syncRoutes } from "./routes/sync";
import { taskRoutes } from "./routes/tasks";
import { workspaceRoutes } from "./routes/workspace";
import { isBlockedWrite } from "./restore-guard";

export interface LocalAppOptions {
  /** Absolute directory containing the built SPA. Omit during Vite development. */
  staticDir?: string;
}

export function createLocalApp(options: LocalAppOptions = {}): Hono {
  const app = new Hono();

  app.use(
    "*",
    bodyLimit({
      // Backup restores can carry free-workspace images embedded as data URLs,
      // so they are allowed to be considerably larger than ordinary bodies.
      maxSize: Math.max(32 * 1024 * 1024, maxBackupBytes()),
      onError: (c) => c.json({ error: "The request is too large." }, 413),
    }),
  );

  // While a workspace restore is replacing the local database, user-facing
  // edits are refused so they cannot be silently wiped by the replacement.
  app.use("*", async (c, next) => {
    if (isBlockedWrite(c.req.method, new URL(c.req.url).pathname)) {
      return c.json(
        {
          error: "The workspace is being restored. Edits are temporarily unavailable.",
          code: "restore_in_progress",
        },
        503,
      );
    }
    await next();
  });

  const indexHtml = options.staticDir
    ? readFileSync(path.join(options.staticDir, "index.html"), "utf8")
    : null;

  app.route("/api", workspaceRoutes);
  app.route("/api", projectRoutes);
  app.route("/api", boardRoutes);
  app.route("/api", folderRoutes);
  app.route("/api", imageRoutes);
  app.route("/api", profileRoutes);
  app.route("/api", taskRoutes);
  app.route("/api", backupRoutes);
  app.route("/api", syncRoutes);
  app.route("/api", collaborationRoutes);

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

  if (options.staticDir && indexHtml) {
    app.use("*", serveStatic({ root: options.staticDir }));
    app.get("*", (c) => c.html(indexHtml));
  } else {
    app.get("/", (c) =>
      c.html(
        "<h1>Masar local API</h1><p>The Vite renderer is served separately during development.</p>",
      ),
    );
  }

  app.onError((error, _c) => handleRouteError(error));

  return app;
}
