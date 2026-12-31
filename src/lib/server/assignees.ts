import { and, eq } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import { projectMemberships, projectUserProfiles } from "@/db/schema";
import { ApiError } from "@/lib/api";
import type { TaskAssignee } from "@/lib/types";
import { cachedMembers } from "./collaboration";
import { collaborationClientFromEnv, type CollaborationClient } from "./premium-collaboration";

/** Resolve an assignment id against active membership and cached identity. */
export async function resolveTaskAssignee(
  database: AppDatabase,
  projectId: string | null,
  assigneeId: string | null,
): Promise<TaskAssignee | null> {
  if (!assigneeId) return null;

  if (projectId) {
    const [member] = await database
      .select({ name: projectMemberships.name })
      .from(projectMemberships)
      .where(
        and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.userId, assigneeId)),
      )
      .limit(1);
    if (member) {
      return { id: assigneeId, name: member.name || "Unknown user", status: "active" };
    }

    const [profile] = await database
      .select({ name: projectUserProfiles.name, deleted: projectUserProfiles.deleted })
      .from(projectUserProfiles)
      .where(
        and(
          eq(projectUserProfiles.projectId, projectId),
          eq(projectUserProfiles.userId, assigneeId),
        ),
      )
      .limit(1);
    if (profile?.deleted) return { id: assigneeId, name: "Deleted user", status: "deleted" };
    if (profile?.name) return { id: assigneeId, name: profile.name, status: "former" };

    // The task may have just moved from another project (or arrived through
    // sync) before this project's directory has refreshed. The same account's
    // cached identity still gives a useful former/deleted label.
    const [known] = await database
      .select({ name: projectUserProfiles.name, deleted: projectUserProfiles.deleted })
      .from(projectUserProfiles)
      .where(eq(projectUserProfiles.userId, assigneeId))
      .limit(1);
    if (known?.deleted) return { id: assigneeId, name: "Deleted user", status: "deleted" };
    if (known?.name) return { id: assigneeId, name: known.name, status: "former" };
  }

  return { id: assigneeId, name: "Unknown user", status: "unknown" };
}

/** New assignments require active membership in the task's current project. */
export async function assertAssigneeEligible(
  database: AppDatabase,
  projectId: string | null,
  assigneeId: string,
): Promise<void> {
  if (!projectId) {
    throw new ApiError("Assignees must be active collaborators on this project.", 409);
  }
  const [member] = await database
    .select({ userId: projectMemberships.userId })
    .from(projectMemberships)
    .where(
      and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.userId, assigneeId)),
    )
    .limit(1);
  if (!member) {
    throw new ApiError("Assignees must be active collaborators on this project.", 409);
  }
}

/**
 * Replace the local identity snapshot for a project from the authoritative
 * directory. Active membership still lives in `project_memberships`; this
 * cache supplies names for former assignees and id-only tombstones for deleted
 * accounts. A failed refresh leaves the previous snapshot usable offline.
 */
export async function refreshProjectAssignmentDirectory(
  database: AppDatabase,
  projectId: string,
  clientOverride?: CollaborationClient,
): Promise<void> {
  const client = clientOverride ?? collaborationClientFromEnv();
  if (!client) return;
  const identities = await client.listAssignmentDirectory(projectId);
  await database.transaction(async (tx) => {
    await tx.delete(projectUserProfiles).where(eq(projectUserProfiles.projectId, projectId));
    if (identities.length === 0) return;
    const now = new Date();
    await tx.insert(projectUserProfiles).values(
      identities.map((identity) => ({
        projectId,
        userId: identity.userId,
        name: identity.status === "deleted" ? null : identity.name,
        deleted: identity.status === "deleted",
        updatedAt: now,
      })),
    );
  });
}

/** Active collaborators selectable for a task in the current project. */
export async function listProjectAssignees(
  database: AppDatabase,
  projectId: string,
  currentUserId: string | null,
) {
  const members = await cachedMembers(database, projectId);
  const current = currentUserId
    ? members.find((member) => member.userId === currentUserId)
    : undefined;
  const activeIds = new Set(members.map((member) => member.userId));
  const profiles = await database
    .select({
      userId: projectUserProfiles.userId,
      name: projectUserProfiles.name,
      deleted: projectUserProfiles.deleted,
    })
    .from(projectUserProfiles)
    .where(eq(projectUserProfiles.projectId, projectId));
  return {
    shared: members.length > 0,
    currentUserId,
    canAssign: current?.role === "owner" || current?.role === "editor",
    candidates: members.map((member) => ({
      userId: member.userId,
      name: member.name || "Unknown user",
      role: member.role,
    })),
    identities: [
      ...members.map((member) => ({
        userId: member.userId,
        name: member.name || "Unknown user",
        status: "active" as const,
      })),
      ...profiles
        .filter((profile) => !activeIds.has(profile.userId))
        .map((profile) => ({
          userId: profile.userId,
          name: profile.deleted ? null : profile.name,
          status: profile.deleted ? ("deleted" as const) : ("former" as const),
        })),
    ],
  };
}
