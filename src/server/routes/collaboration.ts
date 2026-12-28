import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@/db";
import { workspaceMeta } from "@/db/schema";
import { ApiError, handleRouteError, jsonOk, parseJsonBody } from "@/lib/api";
import {
  acceptInvite,
  cachedInvites,
  cachedMembers,
  cachedProjectRoles,
  cachedSharedProjectIds,
  declineInvite,
  forgetMember,
  forgetProject,
  pendingSharedProjects,
  refreshInvites,
  refreshProjectMembers,
  resolveProjectRole,
  workspaceUserId,
} from "@/lib/server/collaboration";
import {
  collaborationClientFromEnv,
  collaborationEnabled,
  type InviteRole,
  type RemoteNotification,
} from "@/lib/server/premium-collaboration";

const NOTIFICATIONS_READ_KEY = "notifications:read";

/** Merge the device-local read state into the remote notification list. */
async function withReadState(
  database: ReturnType<typeof getDb>,
  notifications: RemoteNotification[],
): Promise<Array<RemoteNotification & { read: boolean }>> {
  const [row] = await database
    .select({ value: workspaceMeta.value })
    .from(workspaceMeta)
    .where(eq(workspaceMeta.key, NOTIFICATIONS_READ_KEY))
    .limit(1);
  const readIds = new Set<string>(row ? (JSON.parse(row.value) as string[]) : []);
  return notifications.map((notification) => ({
    ...notification,
    read: readIds.has(notification.id),
  }));
}

const inviteCreateSchema = z.object({
  email: z.string().trim().max(254).email("Enter a valid email address"),
  role: z.enum(["editor", "viewer"]),
});

const roleUpdateSchema = z.object({
  role: z.enum(["editor", "viewer"]),
});

const transferSchema = z.object({
  newOwnerUserId: z.string().trim().min(1).max(120),
});

/**
 * Collaboration proxy routes. The renderer never talks to the premium API
 * directly: these routes forward requests with the session token (the same
 * pattern as image storage) and refresh the local membership cache.
 * Everything returns 503 in the free local workspace.
 */
export const collaborationRoutes = new Hono();

function premiumClient() {
  if (!collaborationEnabled()) {
    throw new ApiError(
      "Collaboration is only available in the online workspace. Sign in to manage project members.",
      503,
    );
  }
  const client = collaborationClientFromEnv();
  if (!client) throw new ApiError("Could not reach the collaboration service.", 502);
  return client;
}

collaborationRoutes.get("/collaboration/status", async (_c) => {
  try {
    return jsonOk({ enabled: collaborationEnabled() });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.get("/projects/:projectId/role", async (c) => {
  try {
    const result = await resolveProjectRole(getDb(), c.req.param("projectId"));
    return jsonOk({ role: result.role, resolved: result.resolved });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.get("/projects/:projectId/members", async (c) => {
  try {
    const db = getDb();
    const projectId = c.req.param("projectId");
    return jsonOk({
      members: await refreshProjectMembers(db, projectId),
      currentUserId: workspaceUserId(),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.post("/projects/:projectId/invites", async (c) => {
  try {
    const client = premiumClient();
    const input = await parseJsonBody(c.req.raw, inviteCreateSchema);
    await client.invite(c.req.param("projectId"), input.email, input.role as InviteRole);
    return jsonOk({ ok: true }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.delete("/projects/:projectId/invites/:inviteId", async (c) => {
  try {
    const client = premiumClient();
    await client.cancelInvite(c.req.param("projectId"), c.req.param("inviteId"));
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.post("/projects/:projectId/invites/:inviteId/resend", async (c) => {
  try {
    const client = premiumClient();
    await client.resendInvite(c.req.param("projectId"), c.req.param("inviteId"));
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.patch("/projects/:projectId/members/:userId", async (c) => {
  try {
    const db = getDb();
    const client = premiumClient();
    const input = await parseJsonBody(c.req.raw, roleUpdateSchema);
    const projectId = c.req.param("projectId");
    await client.changeRole(projectId, c.req.param("userId"), input.role as InviteRole);
    return jsonOk({ members: await refreshProjectMembers(db, projectId) });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.delete("/projects/:projectId/members/:userId", async (c) => {
  try {
    const db = getDb();
    const client = premiumClient();
    const projectId = c.req.param("projectId");
    const removedUserId = c.req.param("userId");
    await client.removeMember(projectId, removedUserId);
    if (removedUserId === workspaceUserId()) {
      // Leaving: the authoritative project no longer replicates here and the
      // next pull removes the local copy. Drop the cache now.
      await forgetProject(db, projectId);
      return jsonOk({ ok: true, left: true });
    }
    // The server committed the removal; update the cache in place instead of
    // refetching the member list (a second slow premium round-trip).
    await forgetMember(db, projectId, removedUserId);
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.post("/projects/:projectId/transfer", async (c) => {
  try {
    const db = getDb();
    const client = premiumClient();
    const input = await parseJsonBody(c.req.raw, transferSchema);
    const projectId = c.req.param("projectId");
    await client.transfer(projectId, input.newOwnerUserId);
    return jsonOk({ members: await refreshProjectMembers(db, projectId) });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.get("/invites", async (_c) => {
  try {
    return jsonOk({ invites: await refreshInvites(getDb()) });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.post("/invites/:inviteId/accept", async (c) => {
  try {
    const db = getDb();
    await acceptInvite(db, c.req.param("inviteId"));
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.post("/invites/:inviteId/decline", async (c) => {
  try {
    await declineInvite(getDb(), c.req.param("inviteId"));
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.get("/shared-projects", async (_c) => {
  try {
    const db = getDb();
    return jsonOk({
      projectIds: await cachedSharedProjectIds(db),
      pendingProjects: await pendingSharedProjects(db),
      roles: await cachedProjectRoles(db),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

/** Notifications come from the premium API; read state is device-local. */
collaborationRoutes.get("/notifications", async (_c) => {
  try {
    const client = premiumClient();
    const notifications = await client.listNotifications();
    return jsonOk({ notifications: await withReadState(getDb(), notifications) });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.post("/notifications/read-all", async (_c) => {
  try {
    const client = premiumClient();
    const notifications = await client.listNotifications();
    const db = getDb();
    const readIds = new Set(notifications.map((notification) => notification.id));
    await db
      .insert(workspaceMeta)
      .values({ key: NOTIFICATIONS_READ_KEY, value: JSON.stringify([...readIds]) })
      .onConflictDoUpdate({
        target: workspaceMeta.key,
        set: { value: JSON.stringify([...readIds]) },
      });
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.post("/notifications/:notificationId/read", async (c) => {
  try {
    const db = getDb();
    const notificationId = c.req.param("notificationId");
    const [row] = await db
      .select({ value: workspaceMeta.value })
      .from(workspaceMeta)
      .where(eq(workspaceMeta.key, NOTIFICATIONS_READ_KEY))
      .limit(1);
    const readIds = new Set(row ? (JSON.parse(row.value) as string[]) : []);
    readIds.add(notificationId);
    await db
      .insert(workspaceMeta)
      .values({ key: NOTIFICATIONS_READ_KEY, value: JSON.stringify([...readIds]) })
      .onConflictDoUpdate({
        target: workspaceMeta.key,
        set: { value: JSON.stringify([...readIds]) },
      });
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.get("/invites/cached", async (_c) => {
  try {
    return jsonOk({ invites: await cachedInvites(getDb()) });
  } catch (error) {
    return handleRouteError(error);
  }
});

collaborationRoutes.get("/projects/:projectId/members/cached", async (c) => {
  try {
    return jsonOk({ members: await cachedMembers(getDb(), c.req.param("projectId")) });
  } catch (error) {
    return handleRouteError(error);
  }
});
