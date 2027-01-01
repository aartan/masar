import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import {
  boards,
  folders,
  labels,
  taskDependencies,
  taskLabels,
  tasks as tasksTable,
} from "@/db/schema";
import { getClient, getDb } from "@/db";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import { createBoard, getBoardDetail, updateBoard } from "@/lib/server/boards";
import { createFolder, deleteFolder } from "@/lib/server/folders";
import { createLabel } from "@/lib/server/labels";
import { saveWhiteboardScene } from "@/lib/server/whiteboards";
import { saveNoteContent, saveNoteDocument } from "@/lib/server/notes";
import { addTaskImage } from "@/lib/server/task-images";
import { createTask, reorderTasks } from "@/lib/server/tasks";
import { createSubtask } from "@/lib/server/subtasks";
import { createComment, listComments, updateComment } from "@/lib/server/comments";
import { deriveTaskCode } from "@/lib/server/task-codes";
import { updateProject } from "@/lib/server/projects";
import { applyRemoteChanges } from "@/sync/apply";
import {
  applyCloudConflict,
  keepLocalConflict,
  listSyncConflicts,
  recordSyncConflicts,
} from "@/sync/conflicts";
import { acknowledgeChanges, getSyncState, listPendingChanges, prepareSync } from "@/sync/outbox";
import type { BoardSummary } from "@/lib/types";
import { pngDataUrl } from "./helpers/image-fixtures";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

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
  await test.db.delete(boards);
  await test.db.delete(labels);
  const client = getClient();
  // Boards cascade-delete columns/tasks/whiteboards; clear the remaining
  // top-level tables and sync bookkeeping so each test starts clean.
  await client.execute("delete from folders");
  await client.execute("delete from projects");
  await client.execute("delete from sync_changes");
  await client.execute("delete from sync_entity_revisions");
  await client.execute("delete from sync_conflicts");
  await client.execute(
    "update sync_state set remote_user_id = null, last_revision = 0, last_synced_at = null, bootstrapped = 0, applying = 0 where id = 1",
  );
});

async function makeBoard(name = "Sync board") {
  const board = await createBoard({ name }, LOCAL_USER_ID, test.db);
  const detail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
  return { board, detail };
}

function boardData(board: BoardSummary, name: string, updatedAt: number) {
  return {
    id: board.id,
    owner_id: LOCAL_USER_ID,
    project_id: board.projectId,
    type: board.type,
    name,
    description: board.description,
    position: board.position,
    created_at: Date.parse(board.createdAt),
    updated_at: updatedAt,
  };
}

describe("local sync outbox", () => {
  it("bootstraps existing local data on first sync", async () => {
    const { board, detail } = await makeBoard("Existing work");
    const state = await prepareSync("remote-user-a");
    expect(state.bootstrapped).toBe(true);

    const pending = await listPendingChanges(0, 500);
    expect(
      pending.some((change) => change.entityType === "board" && change.entityId === board.id),
    ).toBe(true);
    expect(pending.filter((change) => change.entityType === "column")).toHaveLength(
      detail.columns.length,
    );
  });

  it("bootstraps folders parent-first with their spaces and folder assignments", async () => {
    const rootBoard = await createBoard({ name: "Root space" }, LOCAL_USER_ID, test.db);
    const projectId = rootBoard.projectId!;
    const parent = await createFolder({ projectId, name: "Parent" }, LOCAL_USER_ID, test.db);
    const child = await createFolder(
      { projectId, parentId: parent.id, name: "Child" },
      LOCAL_USER_ID,
      test.db,
    );
    const nestedBoard = await createBoard(
      { name: "Nested space", projectId, folderId: child.id },
      LOCAL_USER_ID,
      test.db,
    );

    await prepareSync("remote-user-a");
    const pending = await listPendingChanges(0, 500);
    const folderChanges = pending.filter((change) => change.entityType === "folder");
    expect(folderChanges.map((change) => change.entityId)).toEqual([parent.id, child.id]);
    expect(folderChanges[1]?.data).toMatchObject({
      id: child.id,
      project_id: projectId,
      parent_id: parent.id,
    });
    expect(
      pending.find((change) => change.entityType === "board" && change.entityId === nestedBoard.id)
        ?.data,
    ).toMatchObject({ project_id: projectId, folder_id: child.id });
  });

  it("records inserts, updates and deletes once sync is prepared", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Tracked");
    await updateBoard(board.id, { name: "Renamed" }, LOCAL_USER_ID, test.db);
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "A task", complexity: "L" },
      LOCAL_USER_ID,
      test.db,
    );

    let pending = await listPendingChanges(0, 500);
    expect(pending.filter((change) => change.entityType === "board")).toHaveLength(2);
    expect(
      pending.some((change) => change.entityType === "task" && change.entityId === task.id),
    ).toBe(true);
    expect(
      pending.find((change) => change.entityType === "task" && change.entityId === task.id)?.data,
    ).toMatchObject({ complexity: "L" });

    const last = pending[pending.length - 1]!;
    await acknowledgeChanges(last.id);
    pending = await listPendingChanges(0, 500);
    expect(pending).toHaveLength(0);
  });

  it("queues only the tasks affected by a reorder", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Reorder board");
    const [firstColumn, secondColumn, thirdColumn] = detail.columns;
    const first = await createTask(
      board.id,
      { columnId: firstColumn!.id, title: "First" },
      LOCAL_USER_ID,
      test.db,
    );
    const second = await createTask(
      board.id,
      { columnId: secondColumn!.id, title: "Second" },
      LOCAL_USER_ID,
      test.db,
    );
    const third = await createTask(
      board.id,
      { columnId: thirdColumn!.id, title: "Third" },
      LOCAL_USER_ID,
      test.db,
    );

    const allDetail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
    await getClient().execute("delete from sync_changes");

    await reorderTasks(
      board.id,
      {
        columns: allDetail.columns.map((column) => ({
          columnId: column.id,
          taskIds:
            column.id === firstColumn!.id
              ? []
              : column.id === secondColumn!.id
                ? [second.id, first.id]
                : column.id === thirdColumn!.id
                  ? [third.id]
                  : [],
        })),
      },
      LOCAL_USER_ID,
      test.db,
    );

    const pending = await listPendingChanges(0, 500);
    const taskChanges = pending.filter((change) => change.entityType === "task");
    expect(taskChanges).toHaveLength(1);
    expect(taskChanges[0]?.entityId).toBe(first.id);
  });

  it("applies remote changes without echoing them back", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();
    const result = await applyRemoteChanges(1, [
      {
        entityType: "board",
        entityId: "remote-board-1",
        deleted: false,
        data: {
          id: "remote-board-1",
          owner_id: "some-remote-user",
          name: "Remote board",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
    ]);

    expect(result.applied).toBe(1);
    const [row] = await test.db.select().from(boards).where(eq(boards.id, "remote-board-1"));
    expect(row?.name).toBe("Remote board");
    expect(row?.ownerId).toBe(LOCAL_USER_ID);
    expect(row?.projectId).toBeTruthy();
    // The board has no project in the legacy payload, so a default project is
    // synthesized and queued for creation. The board itself must not echo.
    const pending = await listPendingChanges(0, 500);
    expect(pending.filter((change) => change.entityType === "board")).toHaveLength(0);
    expect(pending.filter((change) => change.entityType === "project")).toHaveLength(1);
    const state = await getSyncState();
    expect(state.lastRevision).toBe(1);
  });

  it("applies incoming folders parent-first and links spaces to them", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();
    const remoteChange = (
      entityType: "project" | "folder" | "board",
      entityId: string,
      data: Record<string, unknown>,
    ) => ({
      entityType,
      entityId,
      deleted: false,
      data,
      updatedAt: new Date(now).toISOString(),
      revision: 1,
    });

    const result = await applyRemoteChanges(1, [
      // Deliberately child-first: the pull applies folders by depth.
      remoteChange("folder", "remote-child", {
        id: "remote-child",
        project_id: "remote-project",
        parent_id: "remote-parent",
        name: "Child",
        position: 0,
        created_at: now,
        updated_at: now,
      }),
      remoteChange("folder", "remote-parent", {
        id: "remote-parent",
        project_id: "remote-project",
        parent_id: null,
        name: "Parent",
        position: 0,
        created_at: now,
        updated_at: now,
      }),
      remoteChange("board", "remote-nested-board", {
        id: "remote-nested-board",
        project_id: "remote-project",
        folder_id: "remote-child",
        type: "kanban",
        name: "Nested remote space",
        description: null,
        position: 0,
        created_at: now,
        updated_at: now,
      }),
      remoteChange("project", "remote-project", {
        id: "remote-project",
        name: "Remote project",
        description: null,
        position: 0,
        archived: false,
        archived_at: null,
        created_at: now,
        updated_at: now,
      }),
    ]);

    expect(result.applied).toBe(4);
    expect(result.skipped).toHaveLength(0);
    const remoteFolders = await test.db.select().from(folders);
    expect(remoteFolders.find((folder) => folder.id === "remote-child")).toMatchObject({
      projectId: "remote-project",
      parentId: "remote-parent",
    });
    const [nested] = await test.db
      .select()
      .from(boards)
      .where(eq(boards.id, "remote-nested-board"));
    expect(nested).toMatchObject({
      projectId: "remote-project",
      folderId: "remote-child",
    });
    // Remote apply is suppressed, so nothing echoes back to the cloud.
    const pending = await listPendingChanges(0, 500);
    expect(pending.filter((change) => change.entityType === "folder")).toHaveLength(0);
    expect(pending.filter((change) => change.entityType === "board")).toHaveLength(0);
  });

  it("applies remote task size estimates", async () => {
    const { board, detail } = await makeBoard("Size board");
    await prepareSync("remote-user-a");
    const now = Date.now();

    const result = await applyRemoteChanges(1, [
      {
        entityType: "task",
        entityId: "remote-task-1",
        deleted: false,
        data: {
          id: "remote-task-1",
          board_id: board.id,
          column_id: detail.columns[0]!.id,
          title: "Remote estimated task",
          description: null,
          priority: "medium",
          complexity: "XL",
          due_date: null,
          assignee: null,
          position: 0,
          completed_at: null,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
    ]);

    expect(result.applied).toBe(1);
    const refreshed = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
    expect(refreshed.tasks.find((task) => task.id === "remote-task-1")).toMatchObject({
      complexity: "XL",
    });
  });

  it("keeps a newer local edit and queues it when an older remote change arrives", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();
    await applyRemoteChanges(1, [
      {
        entityType: "board",
        entityId: "remote-board-2",
        deleted: false,
        data: {
          id: "remote-board-2",
          name: "Remote original",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
    ]);
    await acknowledgeChanges(10_000);

    await updateBoard("remote-board-2", { name: "Local newer" }, LOCAL_USER_ID, test.db);
    await getClient().execute("delete from sync_changes");

    const older = new Date(now - 60_000).toISOString();
    const result = await applyRemoteChanges(2, [
      {
        entityType: "board",
        entityId: "remote-board-2",
        deleted: false,
        data: {
          id: "remote-board-2",
          name: "Remote older",
          description: null,
          position: 0,
          created_at: now - 60_000,
          updated_at: now - 60_000,
        },
        updatedAt: older,
        revision: 2,
      },
    ]);

    expect(result.skipped).toEqual([
      expect.objectContaining({ entityId: "remote-board-2", reason: "Local change is newer" }),
    ]);
    const [row] = await test.db.select().from(boards).where(eq(boards.id, "remote-board-2"));
    expect(row?.name).toBe("Local newer");
    const pending = await listPendingChanges(0, 10);
    expect(pending.some((change) => change.entityId === "remote-board-2")).toBe(true);
  });

  it("keeps an unsynced local edit even when the remote timestamp is newer", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();
    await applyRemoteChanges(1, [
      {
        entityType: "board",
        entityId: "remote-board-3",
        deleted: false,
        data: {
          id: "remote-board-3",
          name: "Remote original",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
    ]);
    await acknowledgeChanges(10_000);

    // An unsynced local edit queues an outbox row whose base revision is the
    // healed one from the pull above.
    await updateBoard("remote-board-3", { name: "Local unsynced" }, LOCAL_USER_ID, test.db);
    const pendingBefore = await listPendingChanges(0, 10);
    expect(pendingBefore.some((change) => change.entityId === "remote-board-3")).toBe(true);

    // The remote change claims a newer clock than the local edit. Clock
    // comparison alone would let it overwrite the unsynced edit; the pending
    // row must keep the base it was created against so the server can detect
    // whether the remote change was concurrent.
    const newer = new Date(now + 120_000).toISOString();
    const result = await applyRemoteChanges(2, [
      {
        entityType: "board",
        entityId: "remote-board-3",
        deleted: false,
        data: {
          id: "remote-board-3",
          name: "Remote newer clock",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now + 120_000,
        },
        updatedAt: newer,
        revision: 2,
      },
    ]);

    expect(result.skipped).toEqual([
      expect.objectContaining({ entityId: "remote-board-3", reason: "Local change is newer" }),
    ]);
    const [row] = await test.db.select().from(boards).where(eq(boards.id, "remote-board-3"));
    expect(row?.name).toBe("Local unsynced");
    // Skipping the remote change must not rewrite the pending edit's causal
    // base; otherwise a real cross-device change would be silently overwritten.
    const pending = await listPendingChanges(0, 10);
    const change = pending.find((item) => item.entityId === "remote-board-3");
    expect(change?.baseRevision).toBe(1);
  });

  it("records accepted push revisions atomically with the outbox ack", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Acked board");
    let pending = await listPendingChanges(0, 500);
    const last = pending[pending.length - 1]!;

    await acknowledgeChanges(last.id, [{ entityType: "board", entityId: board.id, revision: 9 }]);

    const revisions = await getClient().execute(
      "select revision from sync_entity_revisions where entity_type = 'board' and entity_id = ?",
      [board.id],
    );
    expect(Number(revisions.rows[0]?.revision)).toBe(9);

    pending = await listPendingChanges(0, 500);
    expect(pending.some((change) => change.entityId === board.id)).toBe(false);

    // Revisions only move forward: a replayed ack must not regress them.
    await acknowledgeChanges(10_000, [{ entityType: "board", entityId: board.id, revision: 5 }]);
    const after = await getClient().execute(
      "select revision from sync_entity_revisions where entity_type = 'board' and entity_id = ?",
      [board.id],
    );
    expect(Number(after.rows[0]?.revision)).toBe(9);
  });

  it("applies project and whiteboard entities and records their revisions", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();

    const result = await applyRemoteChanges(5, [
      {
        entityType: "project",
        entityId: "remote-project-1",
        deleted: false,
        data: {
          id: "remote-project-1",
          name: "Remote project",
          position: 0,
          archived: false,
          archived_at: null,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 4,
      },
      {
        entityType: "board",
        entityId: "remote-wb-board",
        deleted: false,
        data: {
          id: "remote-wb-board",
          project_id: "remote-project-1",
          type: "whiteboard",
          name: "Canvas",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 5,
      },
      {
        entityType: "whiteboard",
        entityId: "remote-wb-board",
        deleted: false,
        data: {
          id: "remote-wb-board",
          board_id: "remote-wb-board",
          scene: '{"elements":[{"id":"a"}]}',
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 6,
      },
    ]);

    expect(result.applied).toBe(3);
    expect(result.skipped).toEqual([]);

    const [board] = await test.db.select().from(boards).where(eq(boards.id, "remote-wb-board"));
    expect(board?.type).toBe("whiteboard");
    expect(board?.projectId).toBe("remote-project-1");

    const scene = await getClient().execute({
      sql: "select scene from whiteboards where board_id = ?",
      args: ["remote-wb-board"],
    });
    expect(String(scene.rows[0]?.scene)).toContain("elements");

    const revisions = await getClient().execute(
      "select entity_type, revision from sync_entity_revisions order by revision",
    );
    const byType = new Map(
      revisions.rows.map((row) => [String(row.entity_type), Number(row.revision)]),
    );
    expect(byType.get("project")).toBe(4);
    expect(byType.get("board")).toBe(5);
    expect(byType.get("whiteboard")).toBe(6);
  });

  it("applies note and whiteboard comments against their parent spaces", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();
    const noteCommentId = "remote-note-comment";
    const wbCommentId = "remote-wb-comment";

    const result = await applyRemoteChanges(9, [
      {
        entityType: "project",
        entityId: "remote-comment-project",
        deleted: false,
        data: {
          id: "remote-comment-project",
          name: "Comment project",
          position: 0,
          archived: false,
          archived_at: null,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
      {
        entityType: "board",
        entityId: "remote-note-board",
        deleted: false,
        data: {
          id: "remote-note-board",
          project_id: "remote-comment-project",
          type: "note",
          name: "Log",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 2,
      },
      {
        entityType: "note",
        entityId: "remote-note-board",
        deleted: false,
        data: {
          id: "remote-note-board",
          board_id: "remote-note-board",
          document: "[]",
          format: "rich",
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 3,
      },
      {
        entityType: "board",
        entityId: "remote-wb-board",
        deleted: false,
        data: {
          id: "remote-wb-board",
          project_id: "remote-comment-project",
          type: "whiteboard",
          name: "Canvas",
          description: null,
          position: 1,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 4,
      },
      {
        entityType: "whiteboard",
        entityId: "remote-wb-board",
        deleted: false,
        data: {
          id: "remote-wb-board",
          board_id: "remote-wb-board",
          scene: '{"elements":[]}',
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 5,
      },
      {
        entityType: "comment",
        entityId: noteCommentId,
        deleted: false,
        data: {
          id: noteCommentId,
          task_id: null,
          whiteboard_id: null,
          note_id: "remote-note-board",
          author: "Alice",
          author_id: "remote-user-a",
          parent_id: null,
          body: "First note comment",
          deleted: false,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 6,
      },
      {
        entityType: "comment",
        entityId: wbCommentId,
        deleted: false,
        data: {
          id: wbCommentId,
          task_id: null,
          whiteboard_id: "remote-wb-board",
          note_id: null,
          author: "Alice",
          author_id: "remote-user-a",
          parent_id: null,
          body: "Whiteboard comment",
          deleted: false,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 7,
      },
    ]);

    expect(result.applied).toBe(7);
    expect(result.skipped).toEqual([]);

    const noteComment = await getClient().execute({
      sql: "select note_id, whiteboard_id, body from comments where id = ?",
      args: [noteCommentId],
    });
    expect(noteComment.rows[0]?.note_id).toBe("remote-note-board");
    expect(noteComment.rows[0]?.whiteboard_id).toBeNull();
    expect(String(noteComment.rows[0]?.body)).toBe("First note comment");

    const wbComment = await getClient().execute({
      sql: "select note_id, whiteboard_id, body from comments where id = ?",
      args: [wbCommentId],
    });
    expect(wbComment.rows[0]?.whiteboard_id).toBe("remote-wb-board");
    expect(wbComment.rows[0]?.note_id).toBeNull();
  });

  it("queues comment flags as booleans in the outbox payload", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Comment flag contract");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Comment flags" },
      LOCAL_USER_ID,
      test.db,
    );
    const comment = await createComment(
      { taskId: task.id },
      { body: "Original" },
      LOCAL_USER_ID,
      test.db,
    );
    await updateComment(comment.id, { body: "Edited" }, LOCAL_USER_ID, test.db);

    const pending = await listPendingChanges(0, 500);
    const change = pending
      .filter((entry) => entry.entityType === "comment" && entry.entityId === comment.id)
      .at(-1);
    expect(change?.data.deleted).toBe(false);
    expect(change?.data.edited).toBe(true);
  });

  it("applies comment edited markers independently of server-stamped updated_at", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard();
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Comments" },
      LOCAL_USER_ID,
      test.db,
    );
    const created = Date.now() - 5_000;
    const stamped = Date.now();

    const added = await applyRemoteChanges(1, [
      {
        entityType: "comment",
        entityId: "remote-untouched-comment",
        deleted: false,
        data: {
          id: "remote-untouched-comment",
          task_id: task.id,
          whiteboard_id: null,
          note_id: null,
          author: "Alice",
          author_id: "remote-user-a",
          parent_id: null,
          body: "Untouched",
          deleted: false,
          edited: false,
          created_at: created,
          updated_at: stamped,
        },
        updatedAt: new Date(stamped).toISOString(),
        revision: 1,
      },
    ]);
    expect(added.applied).toBe(1);

    const [untouched] = await listComments(task.id, LOCAL_USER_ID, test.db);
    expect(untouched).toMatchObject({ body: "Untouched", edited: false });

    const revisedAt = stamped + 1_000;
    await applyRemoteChanges(2, [
      {
        entityType: "comment",
        entityId: "remote-untouched-comment",
        deleted: false,
        data: {
          id: "remote-untouched-comment",
          task_id: task.id,
          whiteboard_id: null,
          note_id: null,
          author: "Alice",
          author_id: "remote-user-a",
          parent_id: null,
          body: "Revised",
          deleted: false,
          edited: true,
          created_at: created,
          updated_at: revisedAt,
        },
        updatedAt: new Date(revisedAt).toISOString(),
        revision: 2,
      },
      {
        entityType: "comment",
        entityId: "remote-legacy-comment",
        deleted: false,
        data: {
          id: "remote-legacy-comment",
          task_id: task.id,
          whiteboard_id: null,
          note_id: null,
          author: "Bob",
          author_id: "remote-user-a",
          parent_id: null,
          body: "From an older client",
          deleted: false,
          created_at: created,
          updated_at: stamped,
        },
        updatedAt: new Date(stamped).toISOString(),
        revision: 3,
      },
    ]);

    const listed = await listComments(task.id, LOCAL_USER_ID, test.db);
    expect(listed.find((comment) => comment.id === "remote-untouched-comment")).toMatchObject({
      body: "Revised",
      edited: true,
    });
    // Older payloads omit the marker; they must default to unedited instead
    // of falling back to the timestamp comparison.
    expect(listed.find((comment) => comment.id === "remote-legacy-comment")?.edited).toBe(false);
  });

  it("applies a note and its comment from the same page without skipping", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();

    const result = await applyRemoteChanges(5, [
      {
        entityType: "project",
        entityId: "remote-order-project",
        deleted: false,
        data: {
          id: "remote-order-project",
          name: "Order project",
          position: 0,
          archived: false,
          archived_at: null,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
      {
        entityType: "board",
        entityId: "remote-order-note",
        deleted: false,
        data: {
          id: "remote-order-note",
          project_id: "remote-order-project",
          type: "note",
          name: "Log",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 2,
      },
      // The page's revision order interleaves the note and its comment; the
      // comment row applies only if the note upsert runs first.
      {
        entityType: "comment",
        entityId: "remote-order-comment",
        deleted: false,
        data: {
          id: "remote-order-comment",
          task_id: null,
          whiteboard_id: null,
          note_id: "remote-order-note",
          author: "Bob",
          author_id: "remote-user-a",
          parent_id: null,
          body: "Note first comment",
          deleted: false,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 3,
      },
      {
        entityType: "note",
        entityId: "remote-order-note",
        deleted: false,
        data: {
          id: "remote-order-note",
          board_id: "remote-order-note",
          document: "[]",
          format: "rich",
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 4,
      },
    ]);

    expect(result.applied).toBe(4);
    expect(result.skipped).toEqual([]);
  });

  it("compacts repeated offline edits to the newest state per entity", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Compact me");
    await updateBoard(board.id, { name: "Compact 2" }, LOCAL_USER_ID, test.db);
    await updateBoard(board.id, { name: "Compact 3" }, LOCAL_USER_ID, test.db);

    let pending = await listPendingChanges(0, 500);
    expect(pending.filter((change) => change.entityId === board.id)).toHaveLength(3);

    await prepareSync("remote-user-a");
    pending = await listPendingChanges(0, 500);
    const boardChanges = pending.filter((change) => change.entityId === board.id);
    expect(boardChanges).toHaveLength(1);
    expect(boardChanges[0]?.data.name).toBe("Compact 3");
  });

  it("coalesces repeated whiteboard snapshots in the outbox", async () => {
    await prepareSync("remote-user-a");
    const board = await createBoard({ name: "Canvas", type: "whiteboard" }, LOCAL_USER_ID, test.db);

    await saveWhiteboardScene(board.id, '{"elements":[{"id":"one"}]}', LOCAL_USER_ID, test.db);
    await saveWhiteboardScene(board.id, '{"elements":[{"id":"two"}]}', LOCAL_USER_ID, test.db);

    const pending = await listPendingChanges(0, 500);
    const whiteboardChanges = pending.filter((change) => change.entityType === "whiteboard");
    expect(whiteboardChanges).toHaveLength(1);
    expect(String(whiteboardChanges[0]?.data.scene)).toContain('"id":"two"');
  });

  it("coalesces repeated note snapshots in the outbox", async () => {
    await prepareSync("remote-user-a");
    const board = await createBoard({ name: "Log", type: "note" }, LOCAL_USER_ID, test.db);

    await saveNoteDocument(
      board.id,
      JSON.stringify([{ id: "one", type: "paragraph" }]),
      LOCAL_USER_ID,
      test.db,
    );
    await saveNoteDocument(
      board.id,
      JSON.stringify([{ id: "two", type: "paragraph" }]),
      LOCAL_USER_ID,
      test.db,
    );

    const pending = await listPendingChanges(0, 500);
    const noteChanges = pending.filter((change) => change.entityType === "note");
    expect(noteChanges).toHaveLength(1);
    expect(String(noteChanges[0]?.data.document)).toContain('"id":"two"');
    expect(String(noteChanges[0]?.data.format)).toBe("rich");
    expect(noteChanges[0]?.data.markdown).toBeNull();
  });

  it("carries the markdown source and format in note snapshots", async () => {
    await prepareSync("remote-user-a");
    const board = await createBoard({ name: "Markdown", type: "note" }, LOCAL_USER_ID, test.db);

    await saveNoteContent(
      board.id,
      { format: "markdown", markdown: "# Hello" },
      LOCAL_USER_ID,
      test.db,
    );

    const pending = await listPendingChanges(0, 500);
    const noteChanges = pending.filter((change) => change.entityType === "note");
    expect(noteChanges).toHaveLength(1);
    expect(String(noteChanges[0]?.data.format)).toBe("markdown");
    expect(String(noteChanges[0]?.data.markdown)).toBe("# Hello");
  });

  it("does not queue a board change when a note document is saved", async () => {
    await prepareSync("remote-user-a");
    const board = await createBoard({ name: "Log", type: "note" }, LOCAL_USER_ID, test.db);
    await getClient().execute("delete from sync_changes");

    await saveNoteDocument(
      board.id,
      JSON.stringify([{ id: "one", type: "paragraph" }]),
      LOCAL_USER_ID,
      test.db,
    );

    const pending = await listPendingChanges(0, 500);
    expect(pending.map((change) => change.entityType)).toEqual(["note"]);
  });

  it("applies note entities and records their revisions", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();
    const result = await applyRemoteChanges(4, [
      {
        entityType: "board",
        entityId: "remote-note-board",
        deleted: false,
        data: {
          id: "remote-note-board",
          project_id: null,
          type: "note",
          name: "Remote note",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 3,
      },
      {
        entityType: "note",
        entityId: "remote-note-board",
        deleted: false,
        data: {
          id: "remote-note-board",
          board_id: "remote-note-board",
          document: JSON.stringify([{ id: "a", type: "paragraph" }]),
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 4,
      },
    ]);

    expect(result.applied).toBe(2);
    expect(result.skipped).toEqual([]);

    const [board] = await test.db.select().from(boards).where(eq(boards.id, "remote-note-board"));
    expect(board?.type).toBe("note");

    const document = await getClient().execute({
      sql: "select document from notes where board_id = ?",
      args: ["remote-note-board"],
    });
    expect(String(document.rows[0]?.document)).toContain('"id":"a"');

    const revisions = await getClient().execute(
      "select entity_type, revision from sync_entity_revisions order by revision",
    );
    const byType = new Map(
      revisions.rows.map((row) => [String(row.entity_type), Number(row.revision)]),
    );
    expect(byType.get("board")).toBe(3);
    expect(byType.get("note")).toBe(4);
  });

  it("applies note entities with a markdown format", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();
    const result = await applyRemoteChanges(2, [
      {
        entityType: "board",
        entityId: "remote-md-board",
        deleted: false,
        data: {
          id: "remote-md-board",
          project_id: null,
          type: "note",
          name: "Remote markdown",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 5,
      },
      {
        entityType: "note",
        entityId: "remote-md-board",
        deleted: false,
        data: {
          id: "remote-md-board",
          board_id: "remote-md-board",
          document: "[]",
          format: "markdown",
          markdown: "# Synced",
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 6,
      },
    ]);

    expect(result.applied).toBe(2);
    expect(result.skipped).toEqual([]);

    const row = await getClient().execute({
      sql: "select document, format, markdown from notes where board_id = ?",
      args: ["remote-md-board"],
    });
    expect(String(row.rows[0]?.format)).toBe("markdown");
    expect(String(row.rows[0]?.markdown)).toBe("# Synced");
    expect(String(row.rows[0]?.document)).toBe("[]");
  });

  it("applies a note tombstone and deletes the document row", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();
    await applyRemoteChanges(2, [
      {
        entityType: "board",
        entityId: "remote-note-board",
        deleted: false,
        data: {
          id: "remote-note-board",
          project_id: null,
          type: "note",
          name: "Remote note",
          description: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
      {
        entityType: "note",
        entityId: "remote-note-board",
        deleted: false,
        data: {
          id: "remote-note-board",
          board_id: "remote-note-board",
          document: "[]",
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 2,
      },
    ]);

    const result = await applyRemoteChanges(3, [
      {
        entityType: "note",
        entityId: "remote-note-board",
        deleted: true,
        data: {},
        updatedAt: new Date(now + 1).toISOString(),
        revision: 3,
      },
    ]);
    expect(result.applied).toBe(1);

    const rows = await getClient().execute({
      sql: "select count(*) as count from notes where board_id = ?",
      args: ["remote-note-board"],
    });
    expect(Number(rows.rows[0]?.count)).toBe(0);
  });

  it("queues only the task_image entity when an attachment is added", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Attachments");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Has image" },
      LOCAL_USER_ID,
      test.db,
    );
    await getClient().execute("delete from sync_changes");

    const image = await addTaskImage(
      task.id,
      {
        dataURL: pngDataUrl(),
        name: "shot.png",
      },
      LOCAL_USER_ID,
      test.db,
      null,
    );

    const pending = await listPendingChanges(0, 500);
    expect(pending.map((change) => change.entityType)).toEqual(["task_image"]);
    expect(pending[0]).toMatchObject({
      entityId: image.id,
      data: {
        id: image.id,
        task_id: task.id,
        name: "shot.png",
        position: 0,
      },
    });
  });

  it("applies task_image entities and records their revisions", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Attachments");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Has image" },
      LOCAL_USER_ID,
      test.db,
    );
    const now = Date.now();

    const result = await applyRemoteChanges(5, [
      {
        entityType: "task_image",
        entityId: "remote-image",
        deleted: false,
        data: {
          id: "remote-image",
          task_id: task.id,
          url: "/api/images/image-remote",
          name: "remote.png",
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 5,
      },
    ]);

    expect(result.applied).toBe(1);
    expect(result.skipped).toEqual([]);

    const images = await getClient().execute({
      sql: "select task_id, url, name from task_images where id = ?",
      args: ["remote-image"],
    });
    expect(images.rows[0]).toMatchObject({
      task_id: task.id,
      url: "/api/images/image-remote",
      name: "remote.png",
    });

    const revisions = await getClient().execute({
      sql: "select revision from sync_entity_revisions where entity_type = 'task_image' and entity_id = ?",
      args: ["remote-image"],
    });
    expect(Number(revisions.rows[0]?.revision)).toBe(5);
  });

  it("applies a task_image tombstone and deletes the attachment row", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Attachments");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Has image" },
      LOCAL_USER_ID,
      test.db,
    );
    const now = Date.now();
    await applyRemoteChanges(1, [
      {
        entityType: "task_image",
        entityId: "remote-image",
        deleted: false,
        data: {
          id: "remote-image",
          task_id: task.id,
          url: "/api/images/image-remote",
          name: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
    ]);

    const result = await applyRemoteChanges(2, [
      {
        entityType: "task_image",
        entityId: "remote-image",
        deleted: true,
        data: {},
        updatedAt: new Date(now + 1).toISOString(),
        revision: 2,
      },
    ]);
    expect(result.applied).toBe(1);

    const rows = await getClient().execute({
      sql: "select count(*) as count from task_images where id = ?",
      args: ["remote-image"],
    });
    expect(Number(rows.rows[0]?.count)).toBe(0);
  });

  it("skips a task_image whose parent task is missing", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();

    const result = await applyRemoteChanges(1, [
      {
        entityType: "task_image",
        entityId: "orphan-image",
        deleted: false,
        data: {
          id: "orphan-image",
          task_id: "missing-task",
          url: "/api/images/image-remote",
          name: null,
          position: 0,
          created_at: now,
          updated_at: now,
        },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
    ]);

    expect(result.applied).toBe(0);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        entityType: "task_image",
        entityId: "orphan-image",
        reason: "Parent task no longer exists",
      }),
    ]);
  });

  it("does not queue a board change when a whiteboard scene is saved", async () => {
    await prepareSync("remote-user-a");
    const board = await createBoard({ name: "Canvas", type: "whiteboard" }, LOCAL_USER_ID, test.db);
    await getClient().execute("delete from sync_changes");

    await saveWhiteboardScene(board.id, '{"elements":[]}', LOCAL_USER_ID, test.db);

    const pending = await listPendingChanges(0, 500);
    expect(pending.map((change) => change.entityType)).toEqual(["whiteboard"]);
  });

  it("does not let an older remote update resurrect a locally deleted entity", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Delete locally");
    await test.db.delete(boards).where(eq(boards.id, board.id));

    const older = new Date(Date.now() - 60_000).toISOString();
    const result = await applyRemoteChanges(3, [
      {
        entityType: "board",
        entityId: board.id,
        deleted: false,
        data: {
          id: board.id,
          name: "Resurrected",
          description: null,
          position: 0,
          created_at: Date.now() - 120_000,
          updated_at: Date.now() - 60_000,
        },
        updatedAt: older,
        revision: 3,
      },
    ]);

    expect(result.skipped).toEqual([
      expect.objectContaining({ entityId: board.id, reason: "Local change is newer" }),
    ]);
    const rows = await test.db.select().from(boards).where(eq(boards.id, board.id));
    expect(rows).toHaveLength(0);
    const pending = await listPendingChanges(0, 500);
    expect(pending.some((change) => change.entityId === board.id && change.deleted)).toBe(true);
  });

  it("keeps the local edit's base when it survives a remote delete", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Keep me");
    const now = Date.now();
    // Simulate an entity that already round-tripped the cloud: its bootstrap
    // outbox rows have been acked and revision 1 is known locally.
    await getClient().execute("delete from sync_changes");
    await acknowledgeChanges(0, [{ entityType: "board", entityId: board.id, revision: 1 }]);
    await updateBoard(board.id, { name: "Local newer" }, LOCAL_USER_ID, test.db);

    const result = await applyRemoteChanges(2, [
      {
        entityType: "board",
        entityId: board.id,
        deleted: true,
        data: {},
        updatedAt: new Date(now - 60_000).toISOString(),
        revision: 2,
      },
    ]);

    expect(result.skipped).toEqual([
      expect.objectContaining({ entityId: board.id, reason: "Local change is newer" }),
    ]);
    const revisions = await getClient().execute(
      "select revision from sync_entity_revisions where entity_type = 'board' and entity_id = ?",
      [board.id],
    );
    expect(Number(revisions.rows[0]?.revision)).toBe(1);
    const pending = await listPendingChanges(0, 50);
    const boardChange = pending.find((change) => change.entityId === board.id);
    expect(boardChange?.baseRevision).toBe(1);
  });

  it("queues tombstones for a deleted folder tree and its spaces", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Root host");
    const projectId = board.projectId!;
    const parent = await createFolder({ projectId, name: "Parent" }, LOCAL_USER_ID, test.db);
    const child = await createFolder(
      { projectId, parentId: parent.id, name: "Child" },
      LOCAL_USER_ID,
      test.db,
    );
    const nested = await createBoard(
      { name: "Nested space", projectId, folderId: child.id },
      LOCAL_USER_ID,
      test.db,
    );
    const detail = await getBoardDetail(nested.id, LOCAL_USER_ID, test.db);
    const task = await createTask(
      nested.id,
      { columnId: detail.columns[0]!.id, title: "Doomed task" },
      LOCAL_USER_ID,
      test.db,
    );
    const subtask = await createSubtask(task.id, "Doomed subtask", LOCAL_USER_ID, test.db);
    const comment = await createComment(
      { taskId: task.id },
      { body: "Doomed comment" },
      LOCAL_USER_ID,
      test.db,
    );
    await getClient().execute("delete from sync_changes");

    await deleteFolder(parent.id, LOCAL_USER_ID, test.db);

    const pending = await listPendingChanges(0, 500);
    const deleted = pending.filter((change) => change.deleted);
    expect(
      deleted.some((change) => change.entityType === "folder" && change.entityId === parent.id),
    ).toBe(true);
    expect(
      deleted.some((change) => change.entityType === "folder" && change.entityId === child.id),
    ).toBe(true);
    expect(
      deleted.some((change) => change.entityType === "board" && change.entityId === nested.id),
    ).toBe(true);
    expect(
      deleted.some((change) => change.entityType === "task" && change.entityId === task.id),
    ).toBe(true);
    expect(
      deleted.some((change) => change.entityType === "subtask" && change.entityId === subtask.id),
    ).toBe(true);
    expect(
      deleted.some((change) => change.entityType === "comment" && change.entityId === comment.id),
    ).toBe(true);
    expect(deleted.some((change) => change.entityId === board.id)).toBe(false);
  });

  it("promotes local children when a remote folder tombstone arrives", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Folder host");
    const projectId = board.projectId!;
    const parent = await createFolder({ projectId, name: "Parent" }, LOCAL_USER_ID, test.db);
    const child = await createFolder(
      { projectId, parentId: parent.id, name: "Child" },
      LOCAL_USER_ID,
      test.db,
    );
    const nested = await createBoard(
      { name: "Nested space", projectId, folderId: parent.id },
      LOCAL_USER_ID,
      test.db,
    );
    await getClient().execute("delete from sync_changes");

    // Future timestamp guarantees the tombstone wins over the just-created
    // local rows regardless of same-millisecond clock ties.
    const result = await applyRemoteChanges(2, [
      {
        entityType: "folder",
        entityId: parent.id,
        deleted: true,
        data: {},
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
        revision: 2,
      },
    ]);

    expect(result.applied).toBe(1);
    const remainingFolders = await test.db.select().from(folders);
    expect(remainingFolders.map((folder) => folder.id)).toEqual([child.id]);
    expect(remainingFolders[0]?.parentId).toBeNull();
    const [promoted] = await test.db.select().from(boards).where(eq(boards.id, nested.id));
    expect(promoted?.folderId).toBeNull();
    // Promotion updates happen with triggers suppressed; they must not echo.
    expect(await listPendingChanges(0, 500)).toHaveLength(0);
  });

  it("records conflicts, skips pull for them, and applies the cloud choice", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Conflict board");
    const now = Date.now();
    await recordSyncConflicts([
      {
        id: "conflict-1",
        entityType: "board",
        entityId: board.id,
        incomingDeleted: false,
        incomingData: boardData(board, "Mine", now),
        incomingUpdatedAt: new Date(now).toISOString(),
        winningDeleted: false,
        winningData: boardData(board, "Cloud", now + 1_000),
        winningUpdatedAt: new Date(now + 1_000).toISOString(),
        revision: 3,
        createdAt: new Date(now + 1_000).toISOString(),
      },
    ]);

    const conflicts = await listSyncConflicts();
    expect(conflicts).toHaveLength(1);
    expect((await getSyncState()).conflictCount).toBe(1);

    const skipped = await applyRemoteChanges(4, [
      {
        entityType: "board",
        entityId: board.id,
        deleted: false,
        data: boardData(board, "New cloud", now + 2_000),
        updatedAt: new Date(now + 2_000).toISOString(),
        revision: 4,
      },
    ]);
    expect(skipped.skipped.some((item) => item.reason === "Conflict awaiting resolution")).toBe(
      true,
    );

    await applyCloudConflict("conflict-1", {
      deleted: false,
      data: boardData(board, "Cloud resolved", now + 3_000),
      updatedAt: new Date(now + 3_000).toISOString(),
      revision: 5,
    });

    const [resolved] = await test.db.select().from(boards).where(eq(boards.id, board.id));
    expect(resolved?.name).toBe("Cloud resolved");
    expect(await listSyncConflicts()).toHaveLength(0);
    const revision = await getClient().execute(
      "select revision from sync_entity_revisions where entity_type = 'board' and entity_id = ?",
      [board.id],
    );
    expect(Number(revision.rows[0]?.revision)).toBe(5);
  });

  it("requeues the current local entity state against the latest revision", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Keep mine");
    const now = Date.now();
    await recordSyncConflicts([
      {
        id: "conflict-2",
        entityType: "board",
        entityId: board.id,
        incomingDeleted: false,
        // The frozen snapshot may be older than the live row: the requeue must
        // always carry the CURRENT entity state, never the stale snapshot.
        incomingData: boardData(board, "My version", now - 10_000),
        incomingUpdatedAt: new Date(now - 10_000).toISOString(),
        winningDeleted: false,
        winningData: boardData(board, "Cloud version", now + 1_000),
        winningUpdatedAt: new Date(now + 1_000).toISOString(),
        revision: 6,
        createdAt: new Date(now + 1_000).toISOString(),
      },
    ]);

    await keepLocalConflict("conflict-2", 7);
    expect(await listSyncConflicts()).toHaveLength(0);
    const pending = await listPendingChanges(0, 50);
    const change = pending.find((item) => item.entityId === board.id);
    expect(change?.data.name).toBe("Keep mine");
    expect(change?.baseRevision).toBe(7);
  });

  it("keep local preserves edits made after the conflict was recorded", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Keep mine");
    const now = Date.now();
    await recordSyncConflicts([
      {
        id: "conflict-3",
        entityType: "board",
        entityId: board.id,
        incomingDeleted: false,
        incomingData: boardData(board, "My version", now),
        incomingUpdatedAt: new Date(now).toISOString(),
        winningDeleted: false,
        winningData: boardData(board, "Cloud version", now + 1_000),
        winningUpdatedAt: new Date(now + 1_000).toISOString(),
        revision: 6,
        createdAt: new Date(now + 1_000).toISOString(),
      },
    ]);

    // The user keeps editing while the conflict sits unresolved: the trigger
    // queues a fresh outbox row newer than the conflict snapshot.
    await updateBoard(board.id, { name: "Edited after the conflict" }, LOCAL_USER_ID, test.db);

    await keepLocalConflict("conflict-3", 7);
    expect(await listSyncConflicts()).toHaveLength(0);
    const pending = await listPendingChanges(0, 50);
    const change = pending.find((item) => item.entityId === board.id);
    expect(change?.data.name).toBe("Edited after the conflict");
    expect(change?.baseRevision).toBe(7);

    const [row] = await test.db.select().from(boards).where(eq(boards.id, board.id));
    expect(row?.name).toBe("Edited after the conflict");
  });

  it("tolerates small clock skew when comparing local and remote timestamps", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Skewed");
    // No pending outbox row (simulates an acked state): the timestamp
    // comparison is the only guard.
    await getClient().execute("delete from sync_changes");

    // The local row's timestamp is ~10s ahead of the incoming remote change —
    // within the tolerance, so the remote change must apply instead of
    // manufacturing a phantom conflict from the skewed clock.
    const remoteAt = Date.now() - 10_000;
    const result = await applyRemoteChanges(2, [
      {
        entityType: "board",
        entityId: board.id,
        deleted: false,
        data: boardData(board, "Remote newer", remoteAt),
        updatedAt: new Date(remoteAt).toISOString(),
        revision: 2,
      },
    ]);

    expect(result.applied).toBe(1);
    const [row] = await test.db.select().from(boards).where(eq(boards.id, board.id));
    expect(row?.name).toBe("Remote newer");
    const pending = await listPendingChanges(0, 50);
    expect(pending.some((change) => change.entityId === board.id)).toBe(false);
  });

  it("R1: keeps a live task_label link when resolving keep-local", async () => {
    await prepareSync("remote-user-a");
    const board = await createBoard({ name: "Label edge" }, LOCAL_USER_ID, test.db);
    const detail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Labeled task" },
      LOCAL_USER_ID,
      test.db,
    );
    const label = await createLabel(
      LOCAL_USER_ID,
      { scope: "board", boardId: board.id, name: "Tag" },
      test.db,
    );
    await test.db.insert(taskLabels).values({ taskId: task.id, labelId: label.id });

    const entityId = `${task.id}:${label.id}`;
    const now = Date.now();
    await recordSyncConflicts([
      {
        id: "tl-keep-local",
        entityType: "task_label",
        entityId,
        incomingDeleted: false,
        incomingData: { task_id: task.id, label_id: label.id },
        incomingUpdatedAt: new Date(now).toISOString(),
        winningDeleted: false,
        winningData: { task_id: task.id, label_id: label.id },
        winningUpdatedAt: new Date(now + 1000).toISOString(),
        revision: 4,
        createdAt: new Date(now + 1000).toISOString(),
      },
    ]);

    await keepLocalConflict("tl-keep-local", 5);

    const pending = await listPendingChanges(0, 50);
    const change = pending.find(
      (row) => row.entityType === "task_label" && row.entityId === entityId,
    );
    expect(change).toBeDefined();
    expect(change?.deleted).toBe(false);
    expect(change?.baseRevision).toBe(5);
    const rows = await test.db.select().from(taskLabels).where(eq(taskLabels.taskId, task.id));
    expect(rows).toHaveLength(1);
    expect(await listSyncConflicts()).toHaveLength(0);
  });

  it("R1: keeps a live task_dependency link when resolving keep-local", async () => {
    await prepareSync("remote-user-a");
    const board = await createBoard({ name: "Dependency edge" }, LOCAL_USER_ID, test.db);
    const detail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
    const first = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "First" },
      LOCAL_USER_ID,
      test.db,
    );
    const second = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Second" },
      LOCAL_USER_ID,
      test.db,
    );
    await test.db.insert(taskDependencies).values({ taskId: second.id, dependsOnTaskId: first.id });

    const entityId = `${second.id}:${first.id}`;
    const now = Date.now();
    await recordSyncConflicts([
      {
        id: "td-keep-local",
        entityType: "task_dependency",
        entityId,
        incomingDeleted: false,
        incomingData: { task_id: second.id, depends_on_task_id: first.id },
        incomingUpdatedAt: new Date(now).toISOString(),
        winningDeleted: false,
        winningData: { task_id: second.id, depends_on_task_id: first.id },
        winningUpdatedAt: new Date(now + 1000).toISOString(),
        revision: 4,
        createdAt: new Date(now + 1000).toISOString(),
      },
    ]);

    await keepLocalConflict("td-keep-local", 5);

    const pending = await listPendingChanges(0, 50);
    const change = pending.find(
      (row) => row.entityType === "task_dependency" && row.entityId === entityId,
    );
    expect(change).toBeDefined();
    expect(change?.deleted).toBe(false);
    const rows = await test.db
      .select()
      .from(taskDependencies)
      .where(eq(taskDependencies.taskId, second.id));
    expect(rows).toHaveLength(1);
  });

  it("R1: queues a tombstone when the conflicted junction row is already gone", async () => {
    await prepareSync("remote-user-a");
    const board = await createBoard({ name: "Deleted edge" }, LOCAL_USER_ID, test.db);
    const detail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Task" },
      LOCAL_USER_ID,
      test.db,
    );
    const label = await createLabel(
      LOCAL_USER_ID,
      { scope: "board", boardId: board.id, name: "Tag" },
      test.db,
    );
    const entityId = `${task.id}:${label.id}`;
    const now = Date.now();
    await recordSyncConflicts([
      {
        id: "tl-deleted-junction",
        entityType: "task_label",
        entityId,
        incomingDeleted: true,
        incomingData: { task_id: task.id, label_id: label.id },
        incomingUpdatedAt: new Date(now).toISOString(),
        winningDeleted: false,
        winningData: { task_id: task.id, label_id: label.id },
        winningUpdatedAt: new Date(now + 1000).toISOString(),
        revision: 4,
        createdAt: new Date(now + 1000).toISOString(),
      },
    ]);

    await keepLocalConflict("tl-deleted-junction", 5);

    const pending = await listPendingChanges(0, 50);
    const change = pending.find(
      (row) => row.entityType === "task_label" && row.entityId === entityId,
    );
    expect(change).toBeDefined();
    expect(change?.deleted).toBe(true);
    expect(change?.baseRevision).toBe(5);
  });

  it("applies a handled revocation tombstone despite a pending local edit", async () => {
    await prepareSync("remote-user-a");
    const { board } = await makeBoard("Shared work");
    const projectId = board.projectId!;
    const client = getClient();
    await client.execute({
      sql: `insert into project_memberships (project_id, user_id, role, name, email, joined_at)
            values (?, ?, 'editor', 'Shared', 'shared@example.test', ?)`,
      args: [projectId, "remote-user-a", Date.now()],
    });
    // A pending project-level edit (e.g. a rename the user made before the
    // removal tombstones arrived).
    await updateProject(projectId, { name: "Renamed locally" }, LOCAL_USER_ID, test.db);
    const pendingBefore = await listPendingChanges(0, 50);
    expect(
      pendingBefore.some(
        (change) => change.entityType === "project" && change.entityId === projectId,
      ),
    ).toBe(true);

    const result = await applyRemoteChanges(3, [
      {
        entityType: "project",
        entityId: projectId,
        deleted: true,
        data: {},
        updatedAt: new Date(Date.now() + 5_000).toISOString(),
        revision: 3,
        sourceWorkspaceId: "other-workspace",
      },
    ]);

    expect(result.revokedProjectIds).toContain(projectId);
    // The project row must be gone: the export already preserved the pending
    // work, so a skipped tombstone would leave a permanent zombie project.
    const remaining = await client.execute({
      sql: "select 1 as found from projects where id = ? limit 1",
      args: [projectId],
    });
    expect(remaining.rows.length).toBe(0);
    const memberships = await client.execute({
      sql: "select 1 as found from project_memberships where project_id = ? limit 1",
      args: [projectId],
    });
    expect(memberships.rows.length).toBe(0);
    const exports = await client.execute({
      sql: "select 1 as found from workspace_meta where key = ? limit 1",
      args: [`removed_project_export:${projectId}`],
    });
    expect(exports.rows.length).toBe(1);
  });

  it("refuses to reuse a sync database for a different premium account", async () => {
    await prepareSync("remote-user-a");
    await makeBoard("Local work");
    await acknowledgeChanges(10_000);
    const first = await getSyncState();
    expect(first.remoteUserId).toBe("remote-user-a");

    // A workspace database is bound to one premium account; re-queueing every
    // row for a different account would leak the previous account's data.
    await expect(prepareSync("remote-user-b")).rejects.toThrow(/bound to premium account/);

    const state = await getSyncState();
    expect(state.remoteUserId).toBe("remote-user-a");
    expect(await listPendingChanges(0, 500)).toHaveLength(0);
  });

  it("bootstraps existing task_dependency edges on first sync", async () => {
    const { board, detail } = await makeBoard("Existing dependencies");
    const first = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "First" },
      LOCAL_USER_ID,
      test.db,
    );
    const second = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Second" },
      LOCAL_USER_ID,
      test.db,
    );
    // Written before sync is prepared, so only the bootstrap pass can see it.
    await test.db.insert(taskDependencies).values({
      taskId: second.id,
      dependsOnTaskId: first.id,
    });

    await prepareSync("remote-user-a");
    const pending = await listPendingChanges(0, 500);
    const edge = pending.find((change) => change.entityType === "task_dependency");
    expect(edge).toMatchObject({
      entityId: `${second.id}:${first.id}`,
      deleted: false,
    });
    expect(edge?.data).toEqual({
      task_id: second.id,
      depends_on_task_id: first.id,
    });
  });

  it("applies task_dependency edges and deletes them on a tombstone", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Remote dependencies");
    const first = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "First" },
      LOCAL_USER_ID,
      test.db,
    );
    const second = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Second" },
      LOCAL_USER_ID,
      test.db,
    );
    const now = Date.now();

    const upsert = await applyRemoteChanges(1, [
      {
        entityType: "task_dependency",
        entityId: `${second.id}:${first.id}`,
        deleted: false,
        data: { task_id: second.id, depends_on_task_id: first.id },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
    ]);
    expect(upsert.applied).toBe(1);

    const edges = await test.db.select().from(taskDependencies);
    expect(edges).toEqual([{ taskId: second.id, dependsOnTaskId: first.id }]);

    // Remote applies are suppressed, so the edge must not echo back.
    const pending = await listPendingChanges(0, 500);
    expect(pending.filter((change) => change.entityType === "task_dependency")).toHaveLength(0);

    const tombstone = await applyRemoteChanges(2, [
      {
        entityType: "task_dependency",
        entityId: `${second.id}:${first.id}`,
        deleted: true,
        data: {},
        updatedAt: new Date(now + 1).toISOString(),
        revision: 2,
      },
    ]);
    expect(tombstone.applied).toBe(1);
    expect(await test.db.select().from(taskDependencies)).toEqual([]);
  });

  it("skips a task_dependency whose referenced task is missing", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();

    const result = await applyRemoteChanges(1, [
      {
        entityType: "task_dependency",
        entityId: "orphan-task:missing-task",
        deleted: false,
        data: { task_id: "orphan-task", depends_on_task_id: "missing-task" },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
    ]);

    expect(result.applied).toBe(0);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        entityType: "task_dependency",
        entityId: "orphan-task:missing-task",
        reason: "Parent task no longer exists",
      }),
    ]);
  });

  it("applies task_dependency edges after their parent tasks regardless of order", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Ordered dependencies");
    const now = Date.now();
    const taskData = (id: string, title: string) => ({
      id,
      board_id: board.id,
      column_id: detail.columns[0]!.id,
      title,
      description: null,
      priority: "none",
      complexity: null,
      due_date: null,
      assignee: null,
      position: 0,
      completed_at: null,
      created_at: now,
      updated_at: now,
    });

    // Deliberately edge-first: applyUpsert ranks tasks before dependencies.
    const result = await applyRemoteChanges(1, [
      {
        entityType: "task_dependency",
        entityId: "remote-b:remote-a",
        deleted: false,
        data: { task_id: "remote-b", depends_on_task_id: "remote-a" },
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
      {
        entityType: "task",
        entityId: "remote-a",
        deleted: false,
        data: taskData("remote-a", "Remote A"),
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
      {
        entityType: "task",
        entityId: "remote-b",
        deleted: false,
        data: taskData("remote-b", "Remote B"),
        updatedAt: new Date(now).toISOString(),
        revision: 1,
      },
    ]);

    expect(result.applied).toBe(3);
    expect(await test.db.select().from(taskDependencies)).toEqual([
      { taskId: "remote-b", dependsOnTaskId: "remote-a" },
    ]);
  });

  it("queues label changes with their scope in the payload", async () => {
    const { board } = await makeBoard("Label scope board");
    const projectId = board.projectId!;
    const global = await createLabel(
      LOCAL_USER_ID,
      { name: "Global", color: "sky", scope: "global" },
      test.db,
    );
    const projectLabel = await createLabel(
      LOCAL_USER_ID,
      { name: "Project", color: "violet", scope: "project", projectId },
      test.db,
    );

    await prepareSync("remote-user-a");
    const pending = await listPendingChanges(0, 500);
    const labelChanges = pending.filter((change) => change.entityType === "label");
    const byId = new Map(labelChanges.map((change) => [change.entityId, change.data]));
    expect(labelChanges).toHaveLength(2);
    expect(byId.get(global.id)).toMatchObject({
      board_id: null,
      project_id: null,
      name: "Global",
    });
    expect(byId.get(projectLabel.id)).toMatchObject({
      board_id: null,
      project_id: projectId,
      name: "Project",
    });
  });

  it("applies remote labels in every scope and rejects missing parents", async () => {
    await prepareSync("remote-user-a");
    const now = Date.now();
    const parentChange = (
      entityType: "project" | "board" | "label",
      entityId: string,
      data: Record<string, unknown>,
    ) => ({
      entityType,
      entityId,
      deleted: false,
      data,
      updatedAt: new Date(now).toISOString(),
      revision: 1,
    });
    const remoteLabel = (entityId: string, data: Record<string, unknown>) =>
      parentChange("label", entityId, data);

    const parents = await applyRemoteChanges(1, [
      parentChange("project", "remote-project", {
        id: "remote-project",
        name: "Remote project",
        description: null,
        position: 0,
        archived: false,
        archived_at: null,
        created_at: now,
        updated_at: now,
      }),
      parentChange("board", "remote-board-1", {
        id: "remote-board-1",
        project_id: "remote-project",
        type: "kanban",
        name: "Remote board",
        description: null,
        position: 0,
        created_at: now,
        updated_at: now,
      }),
    ]);
    expect(parents.applied).toBe(2);

    const result = await applyRemoteChanges(2, [
      remoteLabel("remote-global", {
        id: "remote-global",
        board_id: null,
        project_id: null,
        name: "Global",
        color: "slate",
        created_at: now,
        updated_at: now,
      }),
      remoteLabel("remote-project-label", {
        id: "remote-project-label",
        board_id: null,
        project_id: "remote-project",
        name: "Project",
        color: "sky",
        created_at: now,
        updated_at: now,
      }),
      remoteLabel("remote-legacy-label", {
        id: "remote-legacy-label",
        board_id: "remote-board-1",
        project_id: null,
        name: "Legacy",
        color: "rose",
        created_at: now,
        updated_at: now,
      }),
      remoteLabel("remote-orphan", {
        id: "remote-orphan",
        board_id: "missing-board",
        project_id: null,
        name: "Orphan",
        color: "amber",
        created_at: now,
        updated_at: now,
      }),
    ]);
    expect(result.applied).toBe(3);
    expect(result.skipped.map((change) => change.entityId)).toEqual(["remote-orphan"]);

    const rows = await test.db.select().from(labels);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get("remote-global")).toMatchObject({
      ownerId: LOCAL_USER_ID,
      boardId: null,
      projectId: null,
      name: "Global",
    });
    expect(byId.get("remote-project-label")).toMatchObject({
      ownerId: LOCAL_USER_ID,
      boardId: null,
      projectId: "remote-project",
    });
    expect(byId.get("remote-legacy-label")).toMatchObject({
      ownerId: LOCAL_USER_ID,
      boardId: "remote-board-1",
      projectId: null,
    });
    expect(byId.get("remote-orphan")).toBeUndefined();

    // Remote applies are suppressed, so nothing echoes back to the cloud.
    const pending = await listPendingChanges(0, 500);
    expect(pending.filter((change) => change.entityType === "label")).toHaveLength(0);
  });
});

/**
 * Two real UUIDs whose SHA-256 Crockford derivations collide on the same
 * 6-char code (`GEDF9R`). Deterministic fixture for collision tests.
 */
const COLLISION_SMALLER = "00000000-0000-4000-8000-000000047226";
const COLLISION_LARGER = "00000000-0000-4000-8000-000000065136";
const COLLISION_CODE = "GEDF9R";

function taskSyncPayload(options: {
  id: string;
  boardId: string;
  columnId: string;
  code?: string | null;
  updatedAt?: number;
  revision?: number;
  assigneeId?: string | null;
  ownerId?: string | null;
}) {
  const now = options.updatedAt ?? Date.now();
  return {
    entityType: "task" as const,
    entityId: options.id,
    deleted: false,
    data: {
      id: options.id,
      ...(options.code === undefined ? {} : { code: options.code }),
      board_id: options.boardId,
      column_id: options.columnId,
      title: "Remote task",
      description: null,
      priority: "none",
      complexity: null,
      due_date: null,
      assignee: null,
      ...(options.assigneeId === undefined ? {} : { assignee_id: options.assigneeId }),
      ...(options.ownerId === undefined ? {} : { owner_id: options.ownerId }),
      position: 0,
      completed_at: null,
      created_at: now,
      updated_at: now,
    },
    updatedAt: new Date(now).toISOString(),
    revision: options.revision ?? 1,
  };
}

async function taskCodesById(): Promise<Map<string, string | null>> {
  const result = await getClient().execute("select id, code from tasks");
  return new Map(
    result.rows.map((row) => [String(row.id), row.code == null ? null : String(row.code)]),
  );
}

async function pendingTaskChanges(taskId: string) {
  const pending = await listPendingChanges(0, 500);
  return pending.filter((change) => change.entityType === "task" && change.entityId === taskId);
}

async function insertLocalTask(
  taskId: string,
  code: string | null,
  boardId: string,
  columnId: string,
) {
  await test.db.insert(tasksTable).values({
    id: taskId,
    code,
    boardId,
    columnId,
    title: "Local task",
    position: 0,
  });
}

describe("task identifier sync", () => {
  it("queues the derived code in local outbox changes", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Identifier outbox");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Outbox code" },
      LOCAL_USER_ID,
      test.db,
    );

    const changes = await pendingTaskChanges(task.id);
    expect(changes.at(-1)?.data.code).toBe(deriveTaskCode(task.id));
  });

  it("bootstraps existing tasks with their code", async () => {
    const { board, detail } = await makeBoard("Identifier bootstrap");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Bootstrap code" },
      LOCAL_USER_ID,
      test.db,
    );
    await prepareSync("remote-user-a");

    const changes = await pendingTaskChanges(task.id);
    expect(changes.some((change) => change.data.code === deriveTaskCode(task.id))).toBe(true);
  });

  it("applies a remote task code without echoing it back", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Remote code");
    const columnId = detail.columns[0]!.id;

    await applyRemoteChanges(1, [
      taskSyncPayload({ id: "remote-task-code", boardId: board.id, columnId, code: "9BW5WA" }),
    ]);

    expect((await taskCodesById()).get("remote-task-code")).toBe("9BW5WA");
    expect(await pendingTaskChanges("remote-task-code")).toHaveLength(0);
  });

  it("derives and queues a code for a pre-feature remote payload without one", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Legacy payload");
    const columnId = detail.columns[0]!.id;

    await applyRemoteChanges(1, [
      taskSyncPayload({ id: "legacy-remote-task", boardId: board.id, columnId }),
    ]);

    const derived = deriveTaskCode("legacy-remote-task");
    expect((await taskCodesById()).get("legacy-remote-task")).toBe(derived);
    const corrections = await pendingTaskChanges("legacy-remote-task");
    expect(corrections).toHaveLength(1);
    expect(corrections[0]?.data.code).toBe(derived);
  });

  it("keeps the existing local code when a remote update omits the code", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Keep local code");
    const columnId = detail.columns[0]!.id;
    const taskId = "00000000-0000-4000-8000-0000000000aa";
    await insertLocalTask(taskId, deriveTaskCode(taskId), board.id, columnId);
    await getClient().execute("delete from sync_changes");

    await applyRemoteChanges(2, [
      taskSyncPayload({ id: taskId, boardId: board.id, columnId, updatedAt: Date.now() + 1000 }),
    ]);

    expect((await taskCodesById()).get(taskId)).toBe(deriveTaskCode(taskId));
    const corrections = await pendingTaskChanges(taskId);
    expect(corrections.at(-1)?.data.code).toBe(deriveTaskCode(taskId));
  });

  it("reconciles a colliding remote task canonically when the remote UUID is larger", async () => {
    expect(deriveTaskCode(COLLISION_SMALLER)).toBe(COLLISION_CODE);
    expect(deriveTaskCode(COLLISION_LARGER)).toBe(COLLISION_CODE);
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Collision remote larger");
    const columnId = detail.columns[0]!.id;
    await insertLocalTask(COLLISION_SMALLER, COLLISION_CODE, board.id, columnId);
    await getClient().execute("delete from sync_changes");

    await applyRemoteChanges(1, [
      taskSyncPayload({
        id: COLLISION_LARGER,
        boardId: board.id,
        columnId,
        code: COLLISION_CODE,
      }),
    ]);

    const codes = await taskCodesById();
    expect(codes.get(COLLISION_SMALLER)).toBe(COLLISION_CODE);
    expect(codes.get(COLLISION_LARGER)).toBe(deriveTaskCode(COLLISION_LARGER, 9));
    const corrections = await pendingTaskChanges(COLLISION_LARGER);
    expect(corrections).toHaveLength(1);
    expect(corrections[0]?.data.code).toBe(deriveTaskCode(COLLISION_LARGER, 9));
    expect(await pendingTaskChanges(COLLISION_SMALLER)).toHaveLength(0);
  });

  it("re-codes the existing local task when the remote task has the smaller UUID", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Collision remote smaller");
    const columnId = detail.columns[0]!.id;
    await insertLocalTask(COLLISION_LARGER, COLLISION_CODE, board.id, columnId);
    await getClient().execute("delete from sync_changes");

    await applyRemoteChanges(1, [
      taskSyncPayload({
        id: COLLISION_SMALLER,
        boardId: board.id,
        columnId,
        code: COLLISION_CODE,
      }),
    ]);

    const codes = await taskCodesById();
    expect(codes.get(COLLISION_SMALLER)).toBe(COLLISION_CODE);
    expect(codes.get(COLLISION_LARGER)).toBe(deriveTaskCode(COLLISION_LARGER, 9));
    const corrections = await pendingTaskChanges(COLLISION_LARGER);
    expect(corrections).toHaveLength(1);
    expect(corrections[0]?.data.code).toBe(deriveTaskCode(COLLISION_LARGER, 9));
    expect(await pendingTaskChanges(COLLISION_SMALLER)).toHaveLength(0);
  });

  it("never shrinks an extended code when a stale payload carries the short derivation", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("No shrink");
    const columnId = detail.columns[0]!.id;
    const taskId = "00000000-0000-4000-8000-0000000000bb";
    const extended = deriveTaskCode(taskId, 9);
    await insertLocalTask(taskId, extended, board.id, columnId);
    await getClient().execute("delete from sync_changes");

    await applyRemoteChanges(2, [
      taskSyncPayload({
        id: taskId,
        boardId: board.id,
        columnId,
        code: deriveTaskCode(taskId, 6),
        updatedAt: Date.now() + 1000,
      }),
    ]);

    expect((await taskCodesById()).get(taskId)).toBe(extended);
    const corrections = await pendingTaskChanges(taskId);
    expect(corrections.at(-1)?.data.code).toBe(extended);
  });

  it("adopts a longer remote code without queueing a correction", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Adopt longer");
    const columnId = detail.columns[0]!.id;
    const taskId = "00000000-0000-4000-8000-0000000000cc";
    await insertLocalTask(taskId, deriveTaskCode(taskId, 6), board.id, columnId);
    await getClient().execute("delete from sync_changes");

    await applyRemoteChanges(2, [
      taskSyncPayload({
        id: taskId,
        boardId: board.id,
        columnId,
        code: deriveTaskCode(taskId, 9),
        updatedAt: Date.now() + 1000,
      }),
    ]);

    expect((await taskCodesById()).get(taskId)).toBe(deriveTaskCode(taskId, 9));
    expect(await pendingTaskChanges(taskId)).toHaveLength(0);
  });

  it("keeps the longer code when resolving a conflict toward the cloud", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Conflict cloud");
    const columnId = detail.columns[0]!.id;
    const taskId = "00000000-0000-4000-8000-0000000000dd";
    const shorter = deriveTaskCode(taskId, 6);
    const longer = deriveTaskCode(taskId, 9);
    await insertLocalTask(taskId, shorter, board.id, columnId);
    const now = Date.now();

    await recordSyncConflicts([
      {
        id: "task-conflict-cloud",
        entityType: "task",
        entityId: taskId,
        incomingDeleted: false,
        incomingData: {
          ...taskSyncPayload({
            id: taskId,
            boardId: board.id,
            columnId,
            code: shorter,
            updatedAt: now,
          }).data,
        },
        incomingUpdatedAt: new Date(now).toISOString(),
        winningDeleted: false,
        winningData: {
          ...taskSyncPayload({
            id: taskId,
            boardId: board.id,
            columnId,
            code: longer,
            updatedAt: now + 1000,
          }).data,
        },
        winningUpdatedAt: new Date(now + 1000).toISOString(),
        revision: 5,
        createdAt: new Date(now + 1000).toISOString(),
      },
    ]);

    await applyCloudConflict("task-conflict-cloud", {
      deleted: false,
      data: taskSyncPayload({
        id: taskId,
        boardId: board.id,
        columnId,
        code: longer,
        updatedAt: now + 2000,
      }).data,
      updatedAt: new Date(now + 2000).toISOString(),
      revision: 6,
    });

    expect((await taskCodesById()).get(taskId)).toBe(longer);
  });

  it("keeps the longer code when resolving a conflict toward the local snapshot", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Conflict local");
    const columnId = detail.columns[0]!.id;
    const taskId = "00000000-0000-4000-8000-0000000000ee";
    const shorter = deriveTaskCode(taskId, 6);
    const longer = deriveTaskCode(taskId, 9);
    await insertLocalTask(taskId, shorter, board.id, columnId);
    const now = Date.now();

    await recordSyncConflicts([
      {
        id: "task-conflict-local",
        entityType: "task",
        entityId: taskId,
        incomingDeleted: false,
        incomingData: {
          ...taskSyncPayload({
            id: taskId,
            boardId: board.id,
            columnId,
            code: shorter,
            updatedAt: now,
          }).data,
        },
        incomingUpdatedAt: new Date(now).toISOString(),
        winningDeleted: false,
        winningData: {
          ...taskSyncPayload({
            id: taskId,
            boardId: board.id,
            columnId,
            code: longer,
            updatedAt: now + 1000,
          }).data,
        },
        winningUpdatedAt: new Date(now + 1000).toISOString(),
        revision: 5,
        createdAt: new Date(now + 1000).toISOString(),
      },
    ]);

    await keepLocalConflict("task-conflict-local", 6);

    const pending = await pendingTaskChanges(taskId);
    expect(pending.at(-1)?.data.code).toBe(longer);
    expect((await taskCodesById()).get(taskId)).toBe(longer);
  });

  it("does not let a stale code correction resurrect a locally deleted task", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Deleted task");
    const columnId = detail.columns[0]!.id;
    const taskId = "00000000-0000-4000-8000-0000000000ff";
    await insertLocalTask(taskId, deriveTaskCode(taskId), board.id, columnId);

    await test.db.delete(tasksTable).where(eq(tasksTable.id, taskId));
    await new Promise((resolve) => setTimeout(resolve, 5));

    const result = await applyRemoteChanges(2, [
      taskSyncPayload({
        id: taskId,
        boardId: board.id,
        columnId,
        code: deriveTaskCode(taskId, 9),
        updatedAt: Date.now() - 60_000,
        revision: 2,
      }),
    ]);

    expect(result.skipped.some((item) => item.entityId === taskId)).toBe(true);
    expect((await taskCodesById()).has(taskId)).toBe(false);
  });
});

describe("task assignment sync", () => {
  it("queues assignee_id changes in the task outbox payload", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Assignment outbox");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Assign me" },
      LOCAL_USER_ID,
      test.db,
    );
    await getClient().execute({
      sql: "delete from sync_changes where entity_type = 'task' and entity_id = ?",
      args: [task.id],
    });

    await getClient().execute({
      sql: "update tasks set assignee_id = ?, updated_at = updated_at + 1 where id = ?",
      args: ["remote-assignee", task.id],
    });

    const pending = await pendingTaskChanges(task.id);
    expect(pending.at(-1)?.data.assignee_id).toBe("remote-assignee");
  });

  it("applies a remote assignment id", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Assignment apply");
    const taskId = "00000000-0000-4000-8000-000000000a01";
    const now = Date.now() + 1_000;

    await applyRemoteChanges(1, [
      taskSyncPayload({
        id: taskId,
        boardId: board.id,
        columnId: detail.columns[0]!.id,
        code: deriveTaskCode(taskId),
        updatedAt: now,
        revision: 1,
        assigneeId: "remote-assignee",
      }),
    ]);

    const [row] = await test.db
      .select({ assigneeId: tasksTable.assigneeId })
      .from(tasksTable)
      .where(eq(tasksTable.id, taskId));
    expect(row?.assigneeId).toBe("remote-assignee");
  });

  it("preserves an existing assignment when a legacy remote payload omits the field", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Legacy assignment");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Local title" },
      LOCAL_USER_ID,
      test.db,
    );
    const taskId = task.id;
    await getClient().execute({
      sql: "update tasks set assignee_id = ? where id = ?",
      args: ["historical-user", taskId],
    });
    await getClient().execute({
      sql: "delete from sync_changes where entity_type = 'task' and entity_id = ?",
      args: [taskId],
    });
    const now = Date.now() + 5_000;

    await applyRemoteChanges(1, [
      taskSyncPayload({
        id: taskId,
        boardId: board.id,
        columnId: detail.columns[0]!.id,
        code: task.code,
        updatedAt: now,
        revision: 1,
      }),
    ]);

    const [row] = await test.db
      .select({ assigneeId: tasksTable.assigneeId, title: tasksTable.title })
      .from(tasksTable)
      .where(eq(tasksTable.id, taskId));
    expect(row?.title).toBe("Remote task");
    expect(row?.assigneeId).toBe("historical-user");
  });

  it("queues owner_id changes in the task outbox payload", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Ownership outbox");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Own me" },
      LOCAL_USER_ID,
      test.db,
    );
    await getClient().execute({
      sql: "delete from sync_changes where entity_type = 'task' and entity_id = ?",
      args: [task.id],
    });

    await getClient().execute({
      sql: "update tasks set owner_id = ?, updated_at = updated_at + 1 where id = ?",
      args: ["remote-owner", task.id],
    });

    const pending = await pendingTaskChanges(task.id);
    expect(pending.at(-1)?.data.owner_id).toBe("remote-owner");
  });

  it("applies a remote owner id independently from the assignee", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Ownership apply");
    const taskId = "00000000-0000-4000-8000-000000000a02";
    const now = Date.now() + 1_000;

    await applyRemoteChanges(1, [
      taskSyncPayload({
        id: taskId,
        boardId: board.id,
        columnId: detail.columns[0]!.id,
        code: deriveTaskCode(taskId),
        updatedAt: now,
        revision: 1,
        assigneeId: "remote-assignee",
        ownerId: "remote-owner",
      }),
    ]);

    const [row] = await test.db
      .select({ assigneeId: tasksTable.assigneeId, ownerId: tasksTable.ownerId })
      .from(tasksTable)
      .where(eq(tasksTable.id, taskId));
    expect(row?.assigneeId).toBe("remote-assignee");
    expect(row?.ownerId).toBe("remote-owner");
  });

  it("preserves an existing owner when a legacy remote payload omits the field", async () => {
    await prepareSync("remote-user-a");
    const { board, detail } = await makeBoard("Legacy ownership");
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Local title" },
      LOCAL_USER_ID,
      test.db,
    );
    const taskId = task.id;
    await getClient().execute({
      sql: "update tasks set owner_id = ? where id = ?",
      args: ["historical-owner", taskId],
    });
    await getClient().execute({
      sql: "delete from sync_changes where entity_type = 'task' and entity_id = ?",
      args: [taskId],
    });
    const now = Date.now() + 5_000;

    await applyRemoteChanges(1, [
      taskSyncPayload({
        id: taskId,
        boardId: board.id,
        columnId: detail.columns[0]!.id,
        code: task.code,
        updatedAt: now,
        revision: 1,
      }),
    ]);

    const [row] = await test.db
      .select({ ownerId: tasksTable.ownerId, title: tasksTable.title })
      .from(tasksTable)
      .where(eq(tasksTable.id, taskId));
    expect(row?.title).toBe("Remote task");
    expect(row?.ownerId).toBe("historical-owner");
  });
});
