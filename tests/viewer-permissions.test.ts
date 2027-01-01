import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { eq } from "drizzle-orm";

import { boards, projectInvites, projectMemberships } from "@/db/schema";
import { getClient, getDb } from "@/db";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import { acceptInvite, resolveProjectRole, workspaceRole } from "@/lib/server/collaboration";
import type { CollaborationClient, RemoteMember } from "@/lib/server/premium-collaboration";
import { createProject } from "@/lib/server/projects";
import { boardReadOnly, canManageProject } from "@/lib/viewer-readonly";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const ME = "premium-user-123";
const OWNER_ID = "owner-user-456";

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  getDb();
  await getLocalUser();
});

beforeEach(async () => {
  await test.db.delete(boards);
  await test.db.delete(projectMemberships);
  await test.db.delete(projectInvites);
  await getClient().execute("delete from projects");
});

afterEach(async () => {
  delete process.env.MASAR_SYNC_USER_ID;
  delete process.env.MASAR_SYNC_USER_NAME;
  delete process.env.MASAR_SYNC_SCOPE;
  delete process.env.MASAR_API_URL;
  delete process.env.MASAR_SYNC_TOKEN;
  vi.restoreAllMocks();
});

function fakeClient(members: RemoteMember[]): CollaborationClient & {
  getListCalls(): number;
} {
  let listCalls = 0;
  return {
    capabilities: vi.fn(async () => ({ collaboration: true })),
    listMembers: vi.fn(async () => members),
    listAssignmentDirectory: vi.fn(async () => {
      listCalls += 1;
      return {
        members,
        identities: members.map((item) => ({
          userId: item.userId,
          name: item.name,
          status: "active" as const,
          imageUrl: null,
        })),
      };
    }),
    invite: vi.fn(async () => undefined),
    cancelInvite: vi.fn(async () => undefined),
    resendInvite: vi.fn(async () => undefined),
    changeRole: vi.fn(async () => undefined),
    removeMember: vi.fn(async () => undefined),
    transfer: vi.fn(async () => undefined),
    listInvites: vi.fn(async () => []),
    listNotifications: vi.fn(async () => ({ notifications: [] })),
    applyNotificationState: vi.fn(async () => undefined),
    acceptInvite: vi.fn(async () => undefined),
    declineInvite: vi.fn(async () => undefined),
    getListCalls: () => listCalls,
  };
}

describe("viewer permission resolution", () => {
  it("resolves an unknown role from the premium API and caches it", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    process.env.MASAR_SYNC_USER_NAME = "Ada Lovelace";
    const { project } = await seedProject();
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
        role: "viewer",
        joinedAt: new Date().toISOString(),
      },
    ]);

    expect(await workspaceRole(test.db, project.id)).toBeNull();

    const result = await resolveProjectRole(test.db, project.id, client);
    expect(result).toEqual({ role: "viewer", resolved: true });
    // The authoritative result is cached for subsequent (offline) resolution.
    expect(await workspaceRole(test.db, project.id)).toBe("viewer");
    expect(client.getListCalls()).toBe(1);
  });

  it("uses the cached role without another API call", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project } = await seedProject();
    const client = fakeClient([]);
    await test.db.insert(projectMemberships).values({
      projectId: project.id,
      userId: ME,
      role: "editor",
      name: "Ada",
      email: "ada@example.test",
    });

    const result = await resolveProjectRole(test.db, project.id, client);
    expect(result).toEqual({ role: "editor", resolved: true });
    expect(client.getListCalls()).toBe(0);
  });

  it("treats unshared (owner) projects as resolved and editable", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project } = await seedProject();
    // The premium API's pre-sharing fallback reports the workspace owner as
    // the sole member of an unshared project.
    const client = fakeClient([
      {
        userId: ME,
        name: "Ada Lovelace",
        email: "ada@example.test",
        role: "owner",
        joinedAt: new Date().toISOString(),
      },
    ]);

    const result = await resolveProjectRole(test.db, project.id, client);
    expect(result).toEqual({ role: "owner", resolved: true });
    expect(client.getListCalls()).toBe(1);
    expect(await workspaceRole(test.db, project.id)).toBe("owner");
  });

  it("resolves the role for the requested project across multiple memberships", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project: sharedProject } = await seedProject();
    const ownProject = await createProject({ name: "Own project" }, LOCAL_USER_ID, test.db);
    await test.db.insert(projectMemberships).values([
      {
        projectId: sharedProject.id,
        userId: ME,
        role: "editor",
        name: "Ada Lovelace",
        email: "ada@example.test",
      },
      {
        projectId: ownProject.id,
        userId: ME,
        role: "owner",
        name: "Ada Lovelace",
        email: "ada@example.test",
      },
    ]);

    expect(await workspaceRole(test.db, sharedProject.id)).toBe("editor");
    expect(await workspaceRole(test.db, ownProject.id)).toBe("owner");
  });

  it("populates the membership cache when an invitation is accepted", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project } = await seedProject();
    const inviteId = "invite-1";
    await test.db.insert(projectInvites).values({
      id: inviteId,
      projectId: project.id,
      projectName: project.name,
      email: "ada@example.test",
      role: "viewer",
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
        role: "viewer",
        joinedAt: new Date().toISOString(),
      },
    ]);

    await acceptInvite(test.db, inviteId, client);

    // The cache is ready immediately, before any sync refresh.
    expect(await workspaceRole(test.db, project.id)).toBe("viewer");
    // The pending invite row is consumed.
    expect(
      (await test.db.select().from(projectInvites).where(eq(projectInvites.id, inviteId))).length,
    ).toBe(0);
  });
});

describe("boardReadOnly", () => {
  it("defaults unresolved permission state to read-only", () => {
    expect(boardReadOnly({ archived: false, role: null, resolved: false })).toBe(true);
  });

  it("keeps viewers read-only with comments allowed", () => {
    expect(boardReadOnly({ archived: false, role: "viewer", resolved: true })).toBe(true);
  });

  it("allows editors and owners", () => {
    expect(boardReadOnly({ archived: false, role: "editor", resolved: true })).toBe(false);
    expect(boardReadOnly({ archived: false, role: "owner", resolved: true })).toBe(false);
  });

  it("allows resolved unshared projects", () => {
    expect(boardReadOnly({ archived: false, role: null, resolved: true })).toBe(false);
  });

  it("keeps archived projects read-only regardless of role", () => {
    expect(boardReadOnly({ archived: true, role: "editor", resolved: true })).toBe(true);
  });
});

describe("canManageProject", () => {
  it("grants management only to a settled owner or a resolved unshared project", () => {
    expect(canManageProject("owner", true)).toBe(true);
    expect(canManageProject("editor", true)).toBe(false);
    expect(canManageProject("viewer", true)).toBe(false);
    expect(canManageProject(null, true)).toBe(true);
  });

  it("never grants management while the role is unresolved", () => {
    expect(canManageProject(null, false)).toBe(false);
    expect(canManageProject(undefined, false)).toBe(false);
    expect(canManageProject(undefined, true)).toBe(false);
  });
});

async function seedProject() {
  const project = await createProject({ name: "Shared" }, LOCAL_USER_ID, test.db);
  return { project };
}
