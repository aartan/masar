import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { eq } from "drizzle-orm";

import { projectInvites, projectMemberships, projects, sharedProjects } from "@/db/schema";
import { getDb } from "@/db";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import {
  acceptInvite,
  cachedProjectRoles,
  forgetProject,
  pendingSharedProjects,
} from "@/lib/server/collaboration";
import { createProject } from "@/lib/server/projects";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";
import type { CollaborationClient, RemoteMember } from "@/lib/server/premium-collaboration";

const ME = "premium-user-123";

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  getDb();
  await getLocalUser();
});

afterAll(async () => {
  await test.close();
});

beforeEach(async () => {
  process.env.MASAR_SYNC_USER_ID = ME;
  await test.db.delete(sharedProjects);
  await test.db.delete(projectMemberships);
  await test.db.delete(projectInvites);
  await test.db.delete(projects);
});

function fakeClient(members: RemoteMember[]): CollaborationClient {
  return {
    capabilities: vi.fn(async () => ({ collaboration: true })),
    listMembers: vi.fn(async () => members),
    listAssignmentDirectory: vi.fn(async () => ({ members: [], identities: [] })),
    invite: vi.fn(async () => undefined),
    cancelInvite: vi.fn(async () => undefined),
    resendInvite: vi.fn(async () => undefined),
    changeRole: vi.fn(async () => undefined),
    removeMember: vi.fn(async () => undefined),
    transfer: vi.fn(async () => undefined),
    listInvites: vi.fn(async () => []),
    listNotifications: vi.fn(async () => []),
    acceptInvite: vi.fn(async () => undefined),
    declineInvite: vi.fn(async () => undefined),
  };
}

const OWNER_ID = "owner-user";

describe("pending shared projects", () => {
  it("captures the invitation name for the sidebar on acceptance", async () => {
    const project = await createProject({ name: "Seed" }, LOCAL_USER_ID, test.db);
    const inviteId = "invite-1";
    await test.db.insert(projectInvites).values({
      id: inviteId,
      projectId: project.id,
      projectName: "Team Alpha",
      email: "ada@example.test",
      role: "editor",
      inviterName: "Owner",
    });
    const client = fakeClient([
      {
        userId: OWNER_ID,
        name: "Owner",
        email: "owner@example.test",
        role: "owner",
        joinedAt: new Date().toISOString(),
      },
      {
        userId: ME,
        name: "Ada Lovelace",
        email: "ada@example.test",
        role: "editor",
        joinedAt: new Date().toISOString(),
      },
    ]);

    await acceptInvite(test.db, inviteId, client);

    // The invite row is gone but its project name survives for the sidebar.
    expect((await test.db.select().from(projectInvites)).length).toBe(0);
    const captured = await test.db
      .select()
      .from(sharedProjects)
      .where(eq(sharedProjects.projectId, project.id));
    expect(captured).toHaveLength(1);
    expect(captured[0]!.name).toBe("Team Alpha");
  });

  it("drops the pending entry when the project is forgotten", async () => {
    const project = await createProject({ name: "Seed" }, LOCAL_USER_ID, test.db);
    await test.db.insert(sharedProjects).values({
      projectId: project.id,
      name: "Team Alpha",
    });

    await forgetProject(test.db, project.id);

    expect(
      (await test.db.select().from(sharedProjects).where(eq(sharedProjects.projectId, project.id)))
        .length,
    ).toBe(0);
  });

  it("lists memberships without a local copy, with their display names", async () => {
    const replicated = await createProject({ name: "Replicated" }, LOCAL_USER_ID, test.db);
    const pendingId = "pending-project";
    await test.db.insert(projectMemberships).values([
      {
        projectId: replicated.id,
        userId: ME,
        role: "editor",
        name: "Ada",
        email: "ada@example.test",
      },
      {
        projectId: pendingId,
        userId: ME,
        role: "editor",
        name: "Ada",
        email: "ada@example.test",
      },
    ]);
    await test.db.insert(sharedProjects).values([
      { projectId: pendingId, name: "Team Beta" },
      { projectId: replicated.id, name: "Team Alpha" },
    ]);

    const pending = await pendingSharedProjects(test.db);

    // The replicated project has a local row and is not pending; the other
    // one appears with the captured name.
    expect(pending).toEqual([{ projectId: pendingId, name: "Team Beta" }]);
  });

  it("is empty for a workspace without shared memberships", async () => {
    await createProject({ name: "Local" }, LOCAL_USER_ID, test.db);
    expect(await pendingSharedProjects(test.db)).toEqual([]);
  });

  it("returns the workspace user's role for every shared project", async () => {
    const first = await createProject({ name: "First" }, LOCAL_USER_ID, test.db);
    await test.db.insert(projectMemberships).values([
      { projectId: first.id, userId: ME, role: "editor", name: "Ada", email: "ada@example.test" },
      {
        projectId: first.id,
        userId: "other-user",
        role: "owner",
        name: "Other",
        email: "other@example.test",
      },
      {
        projectId: "viewer-project",
        userId: ME,
        role: "viewer",
        name: "Ada",
        email: "ada@example.test",
      },
    ]);

    const roles = await cachedProjectRoles(test.db);

    expect(roles).toEqual([
      { projectId: first.id, role: "editor" },
      { projectId: "viewer-project", role: "viewer" },
    ]);
  });
});
