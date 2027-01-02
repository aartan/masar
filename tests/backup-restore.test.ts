import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { exportWorkspace } from "@/backup/export";
import { parseBackup, type BackupFile } from "@/backup/format";
import { restoreWorkspace } from "@/backup/restore";
import { boards, comments, projects, taskDrafts, tasks } from "@/db/schema";
import { getDb } from "@/db";
import { getLocalUser } from "@/lib/server/desktop";
import { deriveTaskCode } from "@/lib/server/task-codes";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";
import { makeBackup } from "./helpers/backup-fixtures";

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
  // `restoreWorkspace` uses the module-level database singleton; bind it to
  // the test database before the first call.
  process.env.DATABASE_URL = test.url;
  getDb();
  await getLocalUser();
});

afterAll(async () => {
  await test.close();
  delete process.env.DATABASE_URL;
});

beforeEach(async () => {
  await test.client.execute("delete from sync_changes");
  await test.client.execute("delete from sync_conflicts");
  await test.client.execute("delete from sync_entity_revisions");
  await test.client.execute("delete from sync_state");
  await test.client.execute("delete from task_dependencies");
  await test.client.execute("delete from task_labels");
  await test.client.execute("delete from comments");
  await test.client.execute("delete from subtasks");
  await test.client.execute("delete from task_images");
  await test.client.execute("delete from tasks");
  await test.client.execute("delete from labels");
  await test.client.execute("delete from columns");
  await test.client.execute("delete from notes");
  await test.client.execute("delete from whiteboards");
  await test.client.execute("delete from boards");
  await test.client.execute("delete from folders");
  await test.client.execute("delete from projects");
});

describe("restoreWorkspace", () => {
  it("restores every table with ids, relationships and timestamps intact", async () => {
    await restoreWorkspace(parseBackup(makeBackup()));

    const [project] = await test.db.select().from(projects).where(eq(projects.id, "project-1"));
    expect(project).toMatchObject({
      id: "project-1",
      name: "Project",
      description: "A project",
      position: 0,
      archived: false,
      archivedAt: null,
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });

    const [board] = await test.db.select().from(boards).where(eq(boards.id, "board-1"));
    expect(board).toMatchObject({
      projectId: "project-1",
      type: "kanban",
      name: "Board",
      createdAt: new Date(1_000),
    });

    const [task] = await test.db.select().from(tasks).where(eq(tasks.id, "task-1"));
    expect(task).toMatchObject({
      boardId: "board-1",
      columnId: "column-1",
      title: "Task",
      complexity: "M",
      dueDate: "2026-12-31",
      completedAt: null,
      createdAt: new Date(1_000),
    });

    const folder = await test.client.execute(
      "select parent_id, project_id from folders where id = 'folder-1'",
    );
    expect(folder.rows[0]).toMatchObject({ parent_id: null, project_id: "project-1" });
    const link = await test.client.execute(
      "select task_id, label_id from task_labels where task_id = 'task-1'",
    );
    expect(link.rows).toHaveLength(1);
    const whiteboard = await test.client.execute(
      "select scene, updated_at from whiteboards where board_id = 'board-wb'",
    );
    expect(whiteboard.rows[0]).toMatchObject({ scene: "{}", updated_at: 2_000 });
  });

  it("preserves historical assignee ids through a backup round-trip", async () => {
    const backup = parseBackup(makeBackup());
    backup.workspace.tasks[0]!.assignee_id = "deleted-remote-user";
    await restoreWorkspace(backup);

    const [task] = await test.db.select().from(tasks).where(eq(tasks.id, "task-1"));
    expect(task?.assigneeId).toBe("deleted-remote-user");
    const reExported = parseBackup(await exportWorkspace(test.client));
    expect(reExported.workspace.tasks[0]?.assignee_id).toBe("deleted-remote-user");
  });

  it("preserves historical owner ids through a backup round-trip", async () => {
    const backup = parseBackup(makeBackup());
    backup.workspace.tasks[0]!.owner_id = "deleted-remote-owner";
    await restoreWorkspace(backup);

    const [task] = await test.db.select().from(tasks).where(eq(tasks.id, "task-1"));
    expect(task?.ownerId).toBe("deleted-remote-owner");
    const reExported = parseBackup(await exportWorkspace(test.client));
    expect(reExported.workspace.tasks[0]?.owner_id).toBe("deleted-remote-owner");
  });

  it("round-trips the edited marker and treats old backups without it as unedited", async () => {
    const backup = parseBackup(makeBackup());
    backup.workspace.comments[0]!.edited = true;
    await restoreWorkspace(backup);

    const [restored] = await test.db.select().from(comments).where(eq(comments.id, "comment-1"));
    expect(restored?.edited).toBe(true);
    const reExported = parseBackup(await exportWorkspace(test.client));
    expect(reExported.workspace.comments[0]?.edited).toBe(true);

    await restoreWorkspace(parseBackup(makeBackup()));
    const [legacy] = await test.db.select().from(comments).where(eq(comments.id, "comment-1"));
    expect(legacy?.edited).toBe(false);
  });

  it("flattens nested comment replies from older backups onto their root", async () => {
    const backup = makeBackup();
    const template = backup.workspace.comments[0]!;
    backup.workspace.comments = [
      { ...template, id: "root-comment", body: "Root" },
      { ...template, id: "reply-1", parent_id: "root-comment", body: "Reply" },
      { ...template, id: "reply-2", parent_id: "reply-1", body: "Nested", edited: true },
    ];
    await restoreWorkspace(parseBackup(backup));

    const rows = await test.db.select().from(comments);
    const parentOf = new Map(rows.map((row) => [row.id, row.parentId]));
    expect(parentOf.get("root-comment")).toBeNull();
    expect(parentOf.get("reply-1")).toBe("root-comment");
    expect(parentOf.get("reply-2")).toBe("root-comment");
    const nested = rows.find((row) => row.id === "reply-2");
    expect(nested?.body).toBe("Nested");
    expect(nested?.edited).toBe(true);
  });

  it("restores old backups without owner_id as unowned", async () => {
    const legacy = makeBackup();
    const legacyWorkspace = {
      ...legacy.workspace,
      tasks: legacy.workspace.tasks.map(({ owner_id: _ownerId, ...rest }) => rest),
    };
    await restoreWorkspace(parseBackup({ ...legacy, workspace: legacyWorkspace }));

    const [task] = await test.db.select().from(tasks).where(eq(tasks.id, "task-1"));
    expect(task?.ownerId).toBeNull();
  });

  it("derives deterministic codes when restoring a pre-feature backup without them", async () => {
    const legacy = makeBackup();
    const legacyWorkspace = {
      ...legacy.workspace,
      tasks: legacy.workspace.tasks.map(({ code: _code, ...rest }) => rest),
    };
    await restoreWorkspace(parseBackup({ ...legacy, workspace: legacyWorkspace }));

    const [task] = await test.db.select().from(tasks).where(eq(tasks.id, "task-1"));
    expect(task?.code).toBe(deriveTaskCode("task-1"));

    // A restored legacy workspace re-exports as a valid new-format backup.
    const reExported = parseBackup(await exportWorkspace(test.client));
    expect(reExported.workspace.tasks[0]?.code).toBe(deriveTaskCode("task-1"));
  });

  it("round-trips: exporting a restored workspace yields the same backup", async () => {
    const original = parseBackup(makeBackup());
    await restoreWorkspace(original);
    const reExported = parseBackup(await exportWorkspace(test.client));
    expect(reExported.workspace).toEqual(original.workspace);
  });

  it("never exports local task drafts and clears them on restore", async () => {
    await restoreWorkspace(parseBackup(makeBackup()));
    await test.db.insert(taskDrafts).values({
      id: "draft-1",
      boardId: "board-1",
      columnId: "column-1",
      title: "Local only",
    });

    const exported = await exportWorkspace(test.client);
    expect("task_drafts" in exported.workspace).toBe(false);

    await restoreWorkspace(parseBackup(makeBackup()));
    const remaining = await test.client.execute("select id from task_drafts");
    expect(remaining.rows).toEqual([]);
  });

  it("restores dependency edges with both tasks intact", async () => {
    const withEdges = makeBackup({
      workspace: {
        tasks: [
          {
            id: "task-1",
            board_id: "board-1",
            column_id: "column-1",
            title: "First",
            description: null,
            priority: "none",
            complexity: null,
            due_date: null,
            assignee: null,
            position: 0,
            completed_at: null,
            created_at: 1_000,
            updated_at: 2_000,
          },
          {
            id: "task-2",
            board_id: "board-1",
            column_id: "column-1",
            title: "Second",
            description: null,
            priority: "none",
            complexity: null,
            due_date: null,
            assignee: null,
            position: 1,
            completed_at: null,
            created_at: 1_000,
            updated_at: 2_000,
          },
        ],
        task_dependencies: [{ task_id: "task-2", depends_on_task_id: "task-1" }],
      },
    });
    await restoreWorkspace(parseBackup(withEdges));

    const edges = await test.client.execute(
      "select task_id, depends_on_task_id from task_dependencies",
    );
    expect(edges.rows).toEqual([{ task_id: "task-2", depends_on_task_id: "task-1" }]);

    const reExported = parseBackup(await exportWorkspace(test.client));
    expect(reExported.workspace.task_dependencies).toEqual([
      { task_id: "task-2", depends_on_task_id: "task-1" },
    ]);
  });

  it("replaces existing workspace data instead of merging", async () => {
    await test.db.insert(projects).values({
      id: "old-project",
      ownerId: "local-user",
      name: "Old",
      position: 0,
      archived: false,
      createdAt: new Date(500),
      updatedAt: new Date(600),
    });

    await restoreWorkspace(parseBackup(makeBackup()));

    const remaining = await test.client.execute("select id from projects order by id");
    expect(remaining.rows).toEqual([{ id: "project-1" }]);
  });

  it("suppresses sync triggers: no outbox rows are queued by the restore", async () => {
    await restoreWorkspace(parseBackup(makeBackup()));
    const pending = await test.client.execute("select count(*) as count from sync_changes");
    expect(Number(pending.rows[0]?.count ?? 0)).toBe(0);
  });

  it("offline restore removes the sync state row", async () => {
    await test.client.execute(
      "insert into sync_state (id, device_id, remote_user_id, last_revision, bootstrapped, applying) values (1, 'dev-old', 'user-old', 7, 1, 0)",
    );
    await restoreWorkspace(parseBackup(makeBackup()));
    const state = await test.client.execute("select * from sync_state where id = 1");
    expect(state.rows).toHaveLength(0);
  });

  it("online restore keeps the device binding and seeds revisions from the server", async () => {
    await test.client.execute(
      "insert into sync_state (id, device_id, remote_user_id, last_revision, bootstrapped, applying) values (1, 'dev-1', 'user-1', 7, 1, 0)",
    );
    await restoreWorkspace(parseBackup(makeBackup()), {
      revisions: {
        workspaceRevision: 42,
        entities: [
          { entityType: "project", entityId: "project-1", revision: 11 },
          { entityType: "task", entityId: "task-1", revision: 19 },
          { entityType: "task", entityId: "task-gone", revision: 20 },
        ],
      },
    });

    const state = await test.client.execute("select * from sync_state where id = 1");
    expect(state.rows[0]).toMatchObject({
      device_id: "dev-1",
      remote_user_id: "user-1",
      last_revision: 42,
      bootstrapped: 1,
      applying: 0,
    });

    const revisions = await test.client.execute(
      "select entity_type, entity_id, revision from sync_entity_revisions order by entity_type, entity_id",
    );
    expect(revisions.rows).toEqual([
      { entity_type: "project", entity_id: "project-1", revision: 11 },
      { entity_type: "task", entity_id: "task-1", revision: 19 },
      { entity_type: "task", entity_id: "task-gone", revision: 20 },
    ]);

    const pending = await test.client.execute("select count(*) as count from sync_changes");
    expect(Number(pending.rows[0]?.count ?? 0)).toBe(0);
  });

  it("clears pre-existing outbox rows and conflicts", async () => {
    await test.client.execute(
      "insert into sync_changes (entity_type, entity_id, deleted, data, updated_at) values ('project', 'project-1', 0, '{}', 1000)",
    );
    await test.client.execute(
      `insert into sync_conflicts
         (id, entity_type, entity_id, local_data, local_deleted, local_updated_at,
          cloud_data, cloud_deleted, cloud_updated_at, winning_revision, created_at)
       values ('c-1', 'project', 'project-1', '{}', 0, 1000, '{}', 0, 1000, 1, 1000)`,
    );
    await restoreWorkspace(parseBackup(makeBackup()));
    const pending = await test.client.execute("select count(*) as count from sync_changes");
    expect(Number(pending.rows[0]?.count ?? 0)).toBe(0);
    const conflicts = await test.client.execute("select count(*) as count from sync_conflicts");
    expect(Number(conflicts.rows[0]?.count ?? 0)).toBe(0);
  });

  it("rolls back completely when an insert fails", async () => {
    await restoreWorkspace(parseBackup(makeBackup()));

    const corrupt = makeBackup();
    corrupt.workspace.projects.push({ ...corrupt.workspace.projects[0]! });
    await expect(restoreWorkspace(corrupt as BackupFile)).rejects.toThrow();

    // The previous workspace is untouched.
    const [project] = await test.db.select().from(projects).where(eq(projects.id, "project-1"));
    expect(project?.name).toBe("Project");
    const count = await test.client.execute("select count(*) as count from projects");
    expect(Number(count.rows[0]?.count ?? 0)).toBe(1);
  });

  it("restores nested folders so children land after their parents", async () => {
    const backup = makeBackup();
    backup.workspace.folders = [
      {
        id: "folder-child",
        project_id: "project-1",
        parent_id: "folder-parent",
        name: "Child",
        position: 0,
        created_at: 1_000,
        updated_at: 2_000,
      },
      {
        id: "folder-parent",
        project_id: "project-1",
        parent_id: null,
        name: "Parent",
        position: 0,
        created_at: 1_000,
        updated_at: 2_000,
      },
    ];
    await restoreWorkspace(parseBackup(backup));
    const rows = await test.client.execute("select id, parent_id from folders order by rowid");
    expect(rows.rows).toEqual([
      { id: "folder-parent", parent_id: null },
      { id: "folder-child", parent_id: "folder-parent" },
    ]);
  });
});
