import { and, eq, inArray, ne } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import {
  projectInvites,
  projectMemberships,
  projectUserProfiles,
  projects,
  sharedProjects,
} from "@/db/schema";
import { ApiError } from "@/lib/api";
import { toLocalImagePath } from "@/lib/server/images";
import {
  collaborationClientFromEnv,
  collaborationEnabled,
  type CollaborationClient,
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
  /** Local proxy path to the member's profile picture, or null. */
  imageUrl: string | null;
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

/**
 * Refresh membership and assignment identities from one authoritative premium
 * snapshot. Concurrent triggers for the same project share one remote request,
 * and both caches update in the same local transaction.
 */
const inFlightSnapshots = new Map<string, Promise<CachedMember[]>>();

export function refreshProjectMembers(
  database: AppDatabase,
  projectId: string,
  clientOverride?: CollaborationClient,
): Promise<CachedMember[]> {
  const client = clientOverride ?? collaborationClientFromEnv();
  if (!client) {
    return Promise.reject(new ApiError("Sign in to manage project members.", 401));
  }
  const existing = inFlightSnapshots.get(projectId);
  if (existing) return existing;
  const run = (async () => {
    const snapshot = await client.listAssignmentDirectory(projectId);
    await database.transaction(async (tx) => {
      await tx.delete(projectMemberships).where(eq(projectMemberships.projectId, projectId));
      for (const member of snapshot.members) {
        await tx.insert(projectMemberships).values({
          projectId,
          userId: member.userId,
          role: member.role,
          name: member.name,
          email: member.email,
          joinedAt: new Date(member.joinedAt),
        });
      }
      await tx.delete(projectUserProfiles).where(eq(projectUserProfiles.projectId, projectId));
      if (snapshot.identities.length > 0) {
        const now = new Date();
        await tx.insert(projectUserProfiles).values(
          snapshot.identities.map((identity) => ({
            projectId,
            userId: identity.userId,
            name: identity.status === "deleted" ? null : identity.name,
            imageUrl: identity.status === "deleted" ? null : toLocalImagePath(identity.imageUrl),
            deleted: identity.status === "deleted",
            updatedAt: now,
          })),
        );
      }
    });
    return cachedMembers(database, projectId);
  })().finally(() => {
    inFlightSnapshots.delete(projectId);
  });
  inFlightSnapshots.set(projectId, run);
  return run;
}

export async function cachedMembers(
  database: AppDatabase,
  projectId: string,
): Promise<CachedMember[]> {
  const rows = await database
    .select({
      projectId: projectMemberships.projectId,
      userId: projectMemberships.userId,
      role: projectMemberships.role,
      name: projectMemberships.name,
      email: projectMemberships.email,
      imageUrl: projectUserProfiles.imageUrl,
    })
    .from(projectMemberships)
    .leftJoin(
      projectUserProfiles,
      and(
        eq(projectUserProfiles.projectId, projectMemberships.projectId),
        eq(projectUserProfiles.userId, projectMemberships.userId),
      ),
    )
    .where(eq(projectMemberships.projectId, projectId));
  return rows.map((row) => ({
    projectId: row.projectId,
    userId: row.userId,
    role: row.role as CollaboratorRole,
    name: row.name,
    email: row.email,
    imageUrl: row.imageUrl ?? null,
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

/** Whether a project has at least one active non-owner member (cached). */
export async function isProjectShared(database: AppDatabase, projectId: string): Promise<boolean> {
  const [row] = await database
    .select({ userId: projectMemberships.userId })
    .from(projectMemberships)
    .where(and(eq(projectMemberships.projectId, projectId), ne(projectMemberships.role, "owner")))
    .limit(1);
  return Boolean(row);
}

/** Project ids with at least one active non-owner member (cached). */
export async function cachedCollaboratorProjectIds(database: AppDatabase): Promise<string[]> {
  const rows = await database
    .select({ projectId: projectMemberships.projectId })
    .from(projectMemberships)
    .where(ne(projectMemberships.role, "owner"))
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
    .where(and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.userId, userId)))
    .limit(1);
  return (row?.role as CollaboratorRole | undefined) ?? null;
}

/**
 * Resolve the workspace user's role in a project, consulting the premium API
 * when the local cache is empty (first render after acceptance, before any
 * refresh). The result is cached, so later resolutions — including offline —
 * use the local copy. `resolved` is false only when the authoritative lookup
 * failed (unreachable API, or the project has not been pushed yet); callers
 * must treat unresolved permissions as read-only.
 */
export async function resolveProjectRole(
  database: AppDatabase,
  projectId: string,
  clientOverride?: CollaborationClient,
): Promise<{ role: CollaboratorRole | null; resolved: boolean }> {
  const cached = await workspaceRole(database, projectId);
  if (cached) return { role: cached, resolved: true };
  const cachedRows = await database
    .select({ userId: projectMemberships.userId })
    .from(projectMemberships)
    .where(eq(projectMemberships.projectId, projectId))
    .limit(1);
  if (cachedRows.length > 0) return { role: null, resolved: true };

  const client = clientOverride ?? collaborationClientFromEnv();
  if (!client || (clientOverride === undefined && !collaborationEnabled())) {
    // The free local workspace has no shared projects: unshared by
    // definition, and fully resolved.
    return { role: null, resolved: true };
  }

  try {
    await refreshProjectMembers(database, projectId, client);
    return { role: await workspaceRole(database, projectId), resolved: true };
  } catch {
    return { role: null, resolved: false };
  }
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

/**
 * Project management (rename, archive, restore, delete, collaborator
 * management) is owner-only for shared projects, mirroring the premium
 * API's authoritative `mayMutate` contract so a member's rejected push can
 * never corrupt local state first. Unshared local projects have no
 * membership rows: the workspace user is the owner by definition.
 */
export async function assertProjectManagementAllowed(
  database: AppDatabase,
  projectId: string,
): Promise<void> {
  const role = await workspaceRole(database, projectId);
  if (role === null || role === "owner") return;
  throw new ApiError("Only the project owner can rename, archive or delete a shared project.", 403);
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

export async function acceptInvite(
  database: AppDatabase,
  inviteId: string,
  clientOverride?: CollaborationClient,
): Promise<void> {
  const client = clientOverride ?? collaborationClientFromEnv();
  if (!client) throw new ApiError("Sign in to accept project invitations.", 401);
  const [invite] = await database
    .select({
      projectId: projectInvites.projectId,
      projectName: projectInvites.projectName,
    })
    .from(projectInvites)
    .where(eq(projectInvites.id, inviteId))
    .limit(1);
  await client.acceptInvite(inviteId);
  // Populate the membership cache immediately so permission resolution never
  // starts from an unknown state on the first render after acceptance.
  if (invite?.projectId) {
    try {
      await refreshProjectMembers(database, invite.projectId, client);
    } catch {
      // Cache population is best-effort: the role endpoint's authoritative
      // fallback resolves it on first use.
    }
    // Keep the display metadata for the sidebar's pending entry: the invite
    // row is deleted below and the project's entities may take another sync
    // cycle to appear locally.
    await database
      .insert(sharedProjects)
      .values({ projectId: invite.projectId, name: invite.projectName })
      .onConflictDoUpdate({
        target: sharedProjects.projectId,
        set: { name: invite.projectName },
      });
  }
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
  await database.delete(projectUserProfiles).where(eq(projectUserProfiles.projectId, projectId));
  await database.delete(projectInvites).where(inArray(projectInvites.projectId, [projectId]));
  await database.delete(sharedProjects).where(eq(sharedProjects.projectId, projectId));
}

/**
 * Drop one member's cached row after a successful server-side removal. The
 * premium round-trip already committed; refetching the whole member list
 * would add a second slow request for no information.
 */
export async function forgetMember(
  database: AppDatabase,
  projectId: string,
  userId: string,
): Promise<void> {
  // Retain the display identity so tasks assigned to this person keep showing
  // their name (with the former-collaborator warning) after they leave.
  const [member] = await database
    .select({ name: projectMemberships.name })
    .from(projectMemberships)
    .where(and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.userId, userId)))
    .limit(1);
  if (member) {
    await database
      .insert(projectUserProfiles)
      .values({ projectId, userId, name: member.name, deleted: false })
      .onConflictDoUpdate({
        target: [projectUserProfiles.projectId, projectUserProfiles.userId],
        set: { name: member.name, deleted: false, updatedAt: new Date() },
      });
  }
  await database
    .delete(projectMemberships)
    .where(and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.userId, userId)));
}

export interface PendingSharedProject {
  projectId: string;
  name: string;
}

export interface SharedProjectRole {
  projectId: string;
  role: CollaboratorRole;
}

/** The workspace user's cached role for every shared project (one query). */
export async function cachedProjectRoles(database: AppDatabase): Promise<SharedProjectRole[]> {
  const userId = workspaceUserId();
  if (!userId) return [];
  const rows = await database
    .select({ projectId: projectMemberships.projectId, role: projectMemberships.role })
    .from(projectMemberships)
    .where(eq(projectMemberships.userId, userId));
  return rows.map((row) => ({
    projectId: row.projectId,
    role: row.role as CollaboratorRole,
  }));
}

/**
 * Shared memberships whose project entities have not replicated into the
 * local workspace yet. The sidebar merges these with local projects so an
 * accepted invitation is visible immediately, marked as synchronising —
 * without waiting for the first pull and without live premium calls.
 */
export async function pendingSharedProjects(
  database: AppDatabase,
): Promise<PendingSharedProject[]> {
  const membershipIds = await cachedSharedProjectIds(database);
  if (membershipIds.length === 0) return [];
  const localRows = await database
    .select({ id: projects.id })
    .from(projects)
    .where(inArray(projects.id, membershipIds));
  const localIds = new Set(localRows.map((row) => row.id));
  const pendingIds = membershipIds.filter((id) => !localIds.has(id));
  if (pendingIds.length === 0) return [];
  const rows = await database
    .select({ projectId: sharedProjects.projectId, name: sharedProjects.name })
    .from(sharedProjects)
    .where(inArray(sharedProjects.projectId, pendingIds));
  const names = new Map(rows.map((row) => [row.projectId, row.name]));
  return pendingIds.map((projectId) => ({
    projectId,
    name: names.get(projectId) || "Shared project",
  }));
}
