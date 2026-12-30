import { Hono } from "hono";
import { sql } from "drizzle-orm";

import { getDb } from "@/db";
import { handleRouteError, jsonOk } from "@/lib/api";
import { requireApiUser } from "@/lib/server/auth";
import { imageStorageEnabled } from "@/lib/server/images";
import { pendingChangesQuerySchema } from "@/sync/contract";
import { getSyncState, listPendingChanges } from "@/sync/outbox";

export const workspaceRoutes = new Hono();

workspaceRoutes.get("/health", async () => {
  try {
    await getDb().run(sql`select 1`);
    return jsonOk({ status: "ok", database: "connected" });
  } catch (error) {
    return handleRouteError(error);
  }
});

workspaceRoutes.get("/me", async (_c) => {
  try {
    const user = await requireApiUser();
    const syncName = process.env.MASAR_SYNC_USER_NAME?.trim();
    const syncEmail = process.env.MASAR_SYNC_USER_EMAIL?.trim();
    // The same capability the image proxy and whiteboard saves use, so the
    // renderer can tell an expected local fallback from a failed cloud upload.
    const imageStorage = imageStorageEnabled();
    if (syncName) {
      // The local API is serving a premium sync mirror: report the premium
      // account so the UI can distinguish the cloud workspace from local.
      return jsonOk({
        user: {
          id: user.id,
          name: syncName,
          email: syncEmail || "",
          premium: true,
          imageStorage,
        },
      });
    }
    return jsonOk({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        imageStorage,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

workspaceRoutes.get("/sync/state", async (_c) => {
  try {
    return jsonOk({ state: await getSyncState() });
  } catch (error) {
    return handleRouteError(error);
  }
});

workspaceRoutes.get("/sync/pending", async (c) => {
  try {
    const query = pendingChangesQuerySchema.parse(c.req.query());
    return jsonOk({ changes: await listPendingChanges(query.after, query.limit) });
  } catch (error) {
    return handleRouteError(error);
  }
});
