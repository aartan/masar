import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createLocalApp } from "@/server/app";
import { getDb } from "@/db";
import { projectMemberships } from "@/db/schema";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import { workspaceRole } from "@/lib/server/collaboration";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const ME = "premium-user-123";

const { listAssignmentDirectoryMock, ApiError } = await vi.hoisted(async () => {
  const { ApiError } = await import("@/lib/api");
  return { listAssignmentDirectoryMock: vi.fn(), ApiError };
});

vi.mock("@/lib/server/premium-collaboration", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/server/premium-collaboration")>();
  return {
    ...original,
    collaborationEnabled: () => true,
    collaborationClientFromEnv: () => ({ listAssignmentDirectory: listAssignmentDirectoryMock }),
  };
});

let test: TestDatabase;
let app: ReturnType<typeof createLocalApp>;

function member(role: "editor" | "viewer") {
  return {
    userId: ME,
    name: "Ada Lovelace",
    email: "ada@example.test",
    role,
    joinedAt: new Date("2026-06-01T12:00:00.000Z").toISOString(),
  };
}

function snapshot(members: Array<ReturnType<typeof member>>) {
  return {
    members,
    identities: members.map((item) => ({
      userId: item.userId,
      name: item.name,
      status: "active" as const,
      imageUrl: null,
    })),
  };
}

async function seedMembership(role: "editor" | "viewer", projectId = "project-1") {
  await test.db.insert(projectMemberships).values({
    projectId,
    userId: ME,
    role,
    name: "Ada Lovelace",
    email: "ada@example.test",
  });
}

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  process.env.MASAR_SYNC_USER_ID = ME;
  getDb();
  await getLocalUser();
  app = createLocalApp();
});

afterAll(async () => {
  await test.close();
  delete process.env.DATABASE_URL;
  delete process.env.MASAR_SYNC_USER_ID;
});

beforeEach(async () => {
  listAssignmentDirectoryMock.mockReset();
  await test.db.delete(projectMemberships);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function refresh(projectId = "project-1") {
  return app.request(`http://localhost/api/projects/${projectId}/members/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
  });
}

describe("membership refresh route", () => {
  it("refreshes a readonly membership to editor (promotion)", async () => {
    await seedMembership("viewer");
    listAssignmentDirectoryMock.mockResolvedValue(snapshot([member("editor")]));

    const response = await refresh();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { role: string | null; resolved: boolean };
    expect(body).toEqual({ role: "editor", resolved: true });
    expect(await workspaceRole(test.db, "project-1")).toBe("editor");
  });

  it("refreshes an editor membership to viewer (demotion)", async () => {
    await seedMembership("editor");
    listAssignmentDirectoryMock.mockResolvedValue(snapshot([member("viewer")]));

    const response = await refresh();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { role: string | null; resolved: boolean };
    expect(body).toEqual({ role: "viewer", resolved: true });
    expect(await workspaceRole(test.db, "project-1")).toBe("viewer");
  });

  it("drops the cache and resolves read-only when the premium API 404s", async () => {
    await seedMembership("editor");
    listAssignmentDirectoryMock.mockRejectedValue(new ApiError("Project not found.", 404));

    const response = await refresh();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { role: string | null; resolved: boolean };
    // A removed member must never have editing re-enabled: unresolved renders
    // read-only (and the local gate stays conservative until the tombstone).
    expect(body).toEqual({ role: null, resolved: false });
    expect(await workspaceRole(test.db, "project-1")).toBeNull();
    const rows = await test.db.select().from(projectMemberships);
    expect(rows).toHaveLength(0);
  });

  it("keeps the cached role when the premium API is unreachable", async () => {
    await seedMembership("editor");
    listAssignmentDirectoryMock.mockRejectedValue(
      new ApiError("Could not reach the collaboration service.", 502),
    );

    const response = await refresh();
    expect(response.status).toBe(502);
    // The cache is untouched: the previous known state stands.
    expect(await workspaceRole(test.db, "project-1")).toBe("editor");
  });

  it("serves the assignment directory from cache without calling premium", async () => {
    await seedMembership("editor");

    const response = await app.request("http://localhost/api/projects/project-1/assignees");

    expect(response.status).toBe(200);
    expect(listAssignmentDirectoryMock).not.toHaveBeenCalled();
    const body = (await response.json()) as {
      shared: boolean;
      candidates: Array<{ userId: string }>;
    };
    expect(body.shared).toBe(true);
    expect(body.candidates).toEqual([expect.objectContaining({ userId: ME })]);
  });

  it("flips the local write gate after a demotion refresh", async () => {
    // Editor can create content...
    const { createProject } = await import("@/lib/server/projects");
    const { createBoard } = await import("@/lib/server/boards");
    const { createColumn } = await import("@/lib/server/columns");
    const { createTask, updateTask } = await import("@/lib/server/tasks");
    const project = await createProject({ name: "Gated" }, LOCAL_USER_ID, test.db);
    await seedMembership("editor", project.id);
    const board = await createBoard(
      { name: "Board", projectId: project.id },
      LOCAL_USER_ID,
      test.db,
    );
    const column = await createColumn(board.id, { name: "To do" }, LOCAL_USER_ID, test.db);
    const task = await createTask(
      board.id,
      { columnId: column.id, title: "Track me" },
      LOCAL_USER_ID,
      test.db,
    );

    // ...until the authoritative refresh demotes them to viewer.
    listAssignmentDirectoryMock.mockResolvedValue(snapshot([member("viewer")]));
    await refresh(project.id);
    await expect(
      updateTask(task.id, { title: "Nope" }, LOCAL_USER_ID, test.db),
    ).rejects.toMatchObject({ status: 403 });
  });
});
