import { eq, inArray } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import { projectInvites, projectMemberships } from "@/db/schema";
import { ApiError } from "@/lib/api";
import {
  collaborationClientFromEnv,
  type CollaboratorRole,
  type InviteRole,
} from "@/lib/server/premium-collaboration";

/**
 * Local membership cache for premium mirrors. Membership is
 * server-authoritative; these tables are refreshed from the premium API and
 * exist so role gating, shared badges and collaborator identities keep
 * working offline. The free local workspace never populates them.
 */

export interface CachedMember {
  projectId: string;
  userId: string;
  role: CollaboratorRole;
  name: string;
  email: string;
}

export interface CachedInvite {
  id: string;
  projectId: string;
  projectName: string;
  email: string;
  role: InviteRole;
  inviterName: string;
  expiresAt: number | null;
}

/** The workspace user's own premium account id, when serving a mirror. */
export function workspaceUserId(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.MASAR_SYNC_USER_ID?.trim() || null;
}

export async function refreshProjectMembers(
  database: AppDatabase,
  projectId: string,
): Promise<CachedMember[]> {
  const client = collaborationClientFromEnv();
  if (!client) throw new ApiError("Sign in to manage project members.", 401);
  const members = await client.listMembers(projectId);
  await database.transaction(async (tx) => {
    await tx.delete(projectMemberships).where(eq(projectMemberships.projectId, projectId));
    for (const member of members) {
      await tx.insert(projectMemberships).values({
        projectId,
        userId: member.userId,
        role: member.role,
        name: member.name,
        email: member.email,
        joinedAt: new Date(member.joinedAt),
      });
    }
  });
  return cachedMembers(database, projectId);
}

export async function cachedMembers(
  database: AppDatabase,
  projectId: string,
): Promise<CachedMember[]> {
  const rows = await database
    .select()
    .from(projectMemberships)
    .where(eq(projectMemberships.projectId, projectId));
  return rows.map((row) => ({
    projectId: row.projectId,
    userId: row.userId,
    role: row.role as CollaboratorRole,
    name: row.name,
    email: row.email,
  }));
}

/** Project ids the workspace user is currently a member of (cached). */
export async function cachedSharedProjectIds(database: AppDatabase): Promise<string[]> {
  const rows = await database
    .select({ projectId: projectMemberships.projectId })
    .from(projectMemberships)
    .groupBy(projectMemberships.projectId);
  return rows.map((row) => row.projectId);
}

/** The workspace user's role in a project, or null when not a member. */
export async function workspaceRole(
  database: AppDatabase,
  projectId: string,
): Promise<CollaboratorRole | null> {
  const userId = workspaceUserId();
  if (!userId) return null;
  const [row] = await database
    .select({ role: projectMemberships.role })
    .from(projectMemberships)
    .where(eq(projectMemberships.projectId, projectId) && eq(projectMemberships.userId, userId))
    .limit(1);
  return (row?.role as CollaboratorRole | undefined) ?? null;
}

/**
 * Local enforcement of the viewer role. The premium API is the authority;
 * this gate stops the UI from corrupting local state before a push is
 * rejected. `commentsOnly` passes comments through — viewers may comment.
 */
export async function assertMemberWritable(
  database: AppDatabase,
  projectId: string,
  commentsOnly = false,
): Promise<void> {
  if (commentsOnly) return;
  const role = await workspaceRole(database, projectId);
  if (role === "viewer") {
    throw new ApiError("Viewers can view and comment on this project, but not edit it.", 403);
  }
}

export async function refreshInvites(database: AppDatabase): Promise<CachedInvite[]> {
  const client = collaborationClientFromEnv();
  if (!client) throw new ApiError("Sign in to see project invitations.", 401);
  const invites = await client.listInvites();
  await database.transaction(async (tx) => {
    await tx.delete(projectInvites);
    for (const invite of invites) {
      await tx.insert(projectInvites).values({
        id: invite.id,
        projectId: invite.projectId,
        projectName: invite.projectName,
        email: invite.email,
        role: invite.role,
        inviterName: invite.inviterName,
        expiresAt: new Date(invite.expiresAt),
      });
    }
  });
  return cachedInvites(database);
}

export async function cachedInvites(database: AppDatabase): Promise<CachedInvite[]> {
  const rows = await database.select().from(projectInvites);
  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectName,
    email: row.email,
    role: row.role as InviteRole,
    inviterName: row.inviterName,
    expiresAt: row.expiresAt?.getTime() ?? null,
  }));
}

export async function acceptInvite(database: AppDatabase, inviteId: string): Promise<void> {
  const client = collaborationClientFromEnv();
  if (!client) throw new ApiError("Sign in to accept project invitations.", 401);
  await client.acceptInvite(inviteId);
  await database.delete(projectInvites).where(eq(projectInvites.id, inviteId));
}

export async function declineInvite(database: AppDatabase, inviteId: string): Promise<void> {
  const client = collaborationClientFromEnv();
  if (!client) throw new ApiError("Sign in to decline project invitations.", 401);
  await client.declineInvite(inviteId);
  await database.delete(projectInvites).where(eq(projectInvites.id, inviteId));
}

/** Drop the local cache for a project (after removal/leave/deletion). */
export async function forgetProject(database: AppDatabase, projectId: string): Promise<void> {
  await database.delete(projectMemberships).where(eq(projectMemberships.projectId, projectId));
  await database.delete(projectInvites).where(inArray(projectInvites.projectId, [projectId]));
}
