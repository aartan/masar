import { and, eq, sql } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import { projectMemberships, projectUserProfiles } from "@/db/schema";
import { ApiError } from "@/lib/api";
import type { ProjectAssignmentDirectory, TaskAssignee } from "@/lib/types";
import { cachedMembers } from "./collaboration";

interface AssigneeRef {
  projectId: string | null;
  assigneeId: string;
}

interface IdentityRow {
  kind: "member" | "profile" | "any_profile";
  project_id: string;
  user_id: string;
  name: string | null;
  deleted: number | boolean;
  image_url: string | null;
}

interface ProjectProfile {
  name: string | null;
  imageUrl: string | null;
  deleted: boolean;
}

export function assigneeLookupKey(projectId: string | null, userId: string): string {
  return `${projectId ?? ""}\u0000${userId}`;
}

function deletedFlag(value: number | boolean): boolean {
  return value === true || Number(value) === 1;
}

/**
 * Resolve many assignees in one set-based identity query. Project membership
 * supplies active status; the profile cache supplies former/deleted status and
 * optional images. The final branch keeps cross-project moves and freshly
 * synced tasks useful even before their destination directory refreshes.
 */
export async function resolveTaskAssignees(
  database: AppDatabase,
  refs: AssigneeRef[],
): Promise<Map<string, TaskAssignee>> {
  const uniqueRefs = new Map<string, AssigneeRef>();
  for (const ref of refs) {
    if (!ref.assigneeId) continue;
    uniqueRefs.set(assigneeLookupKey(ref.projectId, ref.assigneeId), ref);
  }
  if (uniqueRefs.size === 0) return new Map();

  const projectIds = [
    ...new Set(
      [...uniqueRefs.values()]
        .map((ref) => ref.projectId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const userIds = [...new Set([...uniqueRefs.values()].map((ref) => ref.assigneeId))];
  const projectCondition = () =>
    projectIds.length > 0
      ? sql`project_id in (${sql.join(
          projectIds.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql`0 = 1`;
  const userList = sql.join(
    userIds.map((id) => sql`${id}`),
    sql`, `,
  );

  const rows = await database.all<IdentityRow>(sql`
    select 'member' as kind, project_id, user_id, name, 0 as deleted, null as image_url
    from project_memberships
    where ${projectCondition()}
    union all
    select 'profile' as kind, project_id, user_id, name, deleted, image_url
    from project_user_profiles
    where ${projectCondition()}
    union all
    select 'any_profile' as kind, '' as project_id, user_id, name, deleted, image_url
    from project_user_profiles
    where user_id in (${userList})
  `);

  const activeMembers = new Map<string, string>();
  const projectProfiles = new Map<string, ProjectProfile>();
  const anyProfiles = new Map<string, ProjectProfile>();

  for (const row of rows) {
    const key = assigneeLookupKey(row.project_id, row.user_id);
    if (row.kind === "member") {
      activeMembers.set(key, row.name ?? "");
    } else if (row.kind === "profile") {
      projectProfiles.set(key, {
        name: row.name,
        imageUrl: row.image_url,
        deleted: deletedFlag(row.deleted),
      });
    } else {
      const current = anyProfiles.get(row.user_id);
      anyProfiles.set(row.user_id, {
        name: current?.name ?? row.name,
        imageUrl: current?.imageUrl ?? row.image_url,
        deleted: Boolean(current?.deleted) || deletedFlag(row.deleted),
      });
    }
  }

  const resolved = new Map<string, TaskAssignee>();
  for (const [key, ref] of uniqueRefs) {
    const activeName = activeMembers.get(key);
    if (activeName !== undefined) {
      const profile = projectProfiles.get(key) ?? anyProfiles.get(ref.assigneeId);
      resolved.set(key, {
        id: ref.assigneeId,
        name: activeName || "Unknown user",
        status: "active",
        imageUrl: profile?.deleted ? null : (profile?.imageUrl ?? null),
      });
      continue;
    }

    const profile = projectProfiles.get(key) ?? anyProfiles.get(ref.assigneeId);
    if (profile?.deleted) {
      resolved.set(key, {
        id: ref.assigneeId,
        name: "Deleted user",
        status: "deleted",
        imageUrl: null,
      });
    } else if (profile?.name) {
      resolved.set(key, {
        id: ref.assigneeId,
        name: profile.name,
        status: "former",
        imageUrl: profile.imageUrl,
      });
    } else {
      resolved.set(key, {
        id: ref.assigneeId,
        name: "Unknown user",
        status: "unknown",
        imageUrl: null,
      });
    }
  }
  return resolved;
}

/** Resolve one assignment id through the same batch identity loader. */
export async function resolveTaskAssignee(
  database: AppDatabase,
  projectId: string | null,
  assigneeId: string | null,
): Promise<TaskAssignee | null> {
  if (!assigneeId) return null;
  const resolved = await resolveTaskAssignees(database, [{ projectId, assigneeId }]);
  return (
    resolved.get(assigneeLookupKey(projectId, assigneeId)) ?? {
      id: assigneeId,
      name: "Unknown user",
      status: "unknown",
      imageUrl: null,
    }
  );
}

async function assertActiveProjectMember(
  database: AppDatabase,
  projectId: string | null,
  userId: string,
  message: string,
): Promise<void> {
  if (!projectId) {
    throw new ApiError(message, 409);
  }
  const [member] = await database
    .select({ userId: projectMemberships.userId })
    .from(projectMemberships)
    .where(and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.userId, userId)))
    .limit(1);
  if (!member) {
    throw new ApiError(message, 409);
  }
}

/** New assignments require active membership in the task's current project. */
export async function assertAssigneeEligible(
  database: AppDatabase,
  projectId: string | null,
  assigneeId: string,
): Promise<void> {
  await assertActiveProjectMember(
    database,
    projectId,
    assigneeId,
    "Assignees must be active collaborators on this project.",
  );
}

/** New owners require active membership in the task's current project. */
export async function assertOwnerEligible(
  database: AppDatabase,
  projectId: string | null,
  ownerId: string,
): Promise<void> {
  await assertActiveProjectMember(
    database,
    projectId,
    ownerId,
    "Owners must be active collaborators on this project.",
  );
}

/** Active collaborators and cached identities for a task's project. */
export async function listProjectAssignees(
  database: AppDatabase,
  projectId: string,
  currentUserId: string | null,
): Promise<ProjectAssignmentDirectory> {
  const members = await cachedMembers(database, projectId);
  const current = currentUserId
    ? members.find((member) => member.userId === currentUserId)
    : undefined;
  const activeIds = new Set(members.map((member) => member.userId));
  const profiles = await database
    .select({
      userId: projectUserProfiles.userId,
      name: projectUserProfiles.name,
      imageUrl: projectUserProfiles.imageUrl,
      deleted: projectUserProfiles.deleted,
    })
    .from(projectUserProfiles)
    .where(eq(projectUserProfiles.projectId, projectId));
  const profileById = new Map(profiles.map((profile) => [profile.userId, profile]));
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
      ...members.map((member) => {
        const profile = profileById.get(member.userId);
        return {
          userId: member.userId,
          name: member.name || "Unknown user",
          status: "active" as const,
          imageUrl: profile?.imageUrl ?? null,
        };
      }),
      ...profiles
        .filter((profile) => !activeIds.has(profile.userId))
        .map((profile) => ({
          userId: profile.userId,
          name: profile.deleted ? null : profile.name,
          status: profile.deleted ? ("deleted" as const) : ("former" as const),
          imageUrl: profile.deleted ? null : profile.imageUrl,
        })),
    ],
  };
}
