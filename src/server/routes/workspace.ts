import { Hono } from "hono";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";

import { getDb } from "@/db";
import { projectUserProfiles } from "@/db/schema";
import { handleRouteError, jsonOk } from "@/lib/api";
import { requireApiUser } from "@/lib/server/auth";
import { getSyncUserIdentity } from "@/lib/server/desktop";
import { imageStorageEnabled, toLocalImagePath } from "@/lib/server/images";
import { premiumProfileClient } from "@/lib/server/profile";
import { pendingChangesQuerySchema } from "@/sync/contract";
import { getSyncState, listPendingChanges } from "@/sync/outbox";

export const workspaceRoutes = new Hono();

const CURRENT_PROFILE_LOOKUP_TIMEOUT_MS = 3_000;

/**
 * Current account image for the shell identity. The premium profile is
 * authoritative; an offline lookup falls back to the copy already cached for
 * shared-project directories, and a successful response with no image means
 * the picture was removed.
 */
async function loadCurrentProfileImageUrl(userId: string): Promise<string | null> {
  const client = premiumProfileClient();
  if (client) {
    try {
      const profile = await client.getProfile({ timeoutMs: CURRENT_PROFILE_LOOKUP_TIMEOUT_MS });
      if (profile.id === userId) return toLocalImagePath(profile.imageUrl);
    } catch {
      // Keep the workspace identity available offline and during API trouble.
    }
  }

  const [cached] = await getDb()
    .select({ imageUrl: projectUserProfiles.imageUrl })
    .from(projectUserProfiles)
    .where(
      and(
        eq(projectUserProfiles.userId, userId),
        eq(projectUserProfiles.deleted, false),
        isNotNull(projectUserProfiles.imageUrl),
      ),
    )
    .orderBy(desc(projectUserProfiles.updatedAt))
    .limit(1);
  return toLocalImagePath(cached?.imageUrl);
}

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
    const syncIdentity = getSyncUserIdentity();
    const syncName = process.env.MASAR_SYNC_USER_NAME?.trim();
    const syncEmail = process.env.MASAR_SYNC_USER_EMAIL?.trim();
    const syncUserId = syncIdentity?.id ?? process.env.MASAR_SYNC_SCOPE?.trim();
    // The same capability the image proxy and whiteboard saves use, so the
    // renderer can tell an expected local fallback from a failed cloud upload.
    const imageStorage = imageStorageEnabled();
    if (syncName || syncUserId) {
      // The local API is serving a premium sync mirror: report the premium
      // account so the UI can distinguish the cloud workspace from local.
      const id = syncUserId ?? user.id;
      return jsonOk({
        user: {
          id,
          name: syncName || syncIdentity?.name || user.name,
          email: syncEmail || "",
          imageUrl: await loadCurrentProfileImageUrl(id),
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
        imageUrl: null,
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
