import { Hono } from "hono";

import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/api";
import { requireApiUser } from "@/lib/server/auth";
import { getDb } from "@/db";
import { createComment, listBoardComments } from "@/lib/server/comments";
import { requireBoard } from "@/lib/server/queries";
import {
  createBoard,
  deleteBoard,
  getBoardDetail,
  listBoards,
  moveBoard,
  reorderBoards,
  updateBoard,
} from "@/lib/server/boards";
import { createColumn, deleteColumn, reorderColumns, updateColumn } from "@/lib/server/columns";
import {
  createLabel,
  createLabelForBoard,
  deleteLabel,
  listGlobalLabels,
  updateLabel,
} from "@/lib/server/labels";
import {
  deleteTaskDraft,
  getTaskDraft,
  publishTaskDraft,
  saveTaskDraft,
} from "@/lib/server/task-drafts";
import { createTask, reorderTasks } from "@/lib/server/tasks";
import { getWhiteboardScene, saveWhiteboardScene } from "@/lib/server/whiteboards";
import { getNoteDocument, saveNoteContent } from "@/lib/server/notes";
import {
  boardCreateSchema,
  boardUpdateSchema,
  columnCreateSchema,
  columnUpdateSchema,
  commentCreateSchema,
  labelCreateSchema,
  labelUpdateSchema,
  moveBoardSchema,
  noteDocumentSchema,
  reorderBoardsSchema,
  reorderColumnsSchema,
  reorderTasksSchema,
  taskCreateSchema,
  taskDraftSaveSchema,
  whiteboardSceneSchema,
} from "@/lib/validation";

export const boardRoutes = new Hono();

boardRoutes.get("/boards", async (_c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({ boards: await listBoards(user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/boards", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, boardCreateSchema);
    return jsonOk({ board: await createBoard(input, user.id) }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/boards/reorder", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, reorderBoardsSchema);
    return jsonOk({ boards: await reorderBoards(input.boardIds, user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/boards/move", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, moveBoardSchema);
    return jsonOk({ boards: await moveBoard(input, user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.get("/boards/:boardId", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({ board: await getBoardDetail(c.req.param("boardId"), user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.patch("/boards/:boardId", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, boardUpdateSchema);
    return jsonOk({
      board: await updateBoard(c.req.param("boardId"), input, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.delete("/boards/:boardId", async (c) => {
  try {
    const user = await requireApiUser();
    await deleteBoard(c.req.param("boardId"), user.id);
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/boards/:boardId/columns", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, columnCreateSchema);
    return jsonOk({ column: await createColumn(c.req.param("boardId"), input, user.id) }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/boards/:boardId/columns/reorder", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, reorderColumnsSchema);
    return jsonOk({
      columns: await reorderColumns(c.req.param("boardId"), input.columnIds, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

/**
 * Deprecated label creation path: labels belong to the space's project now.
 * Kept so older clients and e2e helpers keep working; the created label joins
 * the board's project.
 */
boardRoutes.post("/boards/:boardId/labels", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, labelCreateSchema);
    return jsonOk(
      { label: await createLabelForBoard(c.req.param("boardId"), input, user.id) },
      201,
    );
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.get("/labels", async (_c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({ labels: await listGlobalLabels(user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/labels", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, labelCreateSchema);
    return jsonOk({ label: await createLabel(user.id, { ...input, scope: "global" }) }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.get("/boards/:boardId/task-draft", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({
      draft: await getTaskDraft(c.req.param("boardId"), user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.put("/boards/:boardId/task-draft", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskDraftSaveSchema);
    return jsonOk({
      draft: await saveTaskDraft(c.req.param("boardId"), input, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.delete("/boards/:boardId/task-draft", async (c) => {
  try {
    const user = await requireApiUser();
    await deleteTaskDraft(c.req.param("boardId"), user.id);
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/boards/:boardId/task-draft/publish", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskCreateSchema);
    return jsonOk({ task: await publishTaskDraft(c.req.param("boardId"), input, user.id) }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/boards/:boardId/tasks", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskCreateSchema);
    return jsonOk({ task: await createTask(c.req.param("boardId"), input, user.id) }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/boards/:boardId/tasks/reorder", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, reorderTasksSchema);
    return jsonOk({
      tasks: await reorderTasks(c.req.param("boardId"), input, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.get("/boards/:boardId/scene", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({
      scene: await getWhiteboardScene(c.req.param("boardId"), user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.put("/boards/:boardId/scene", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, whiteboardSceneSchema);
    return jsonOk({
      scene: await saveWhiteboardScene(c.req.param("boardId"), input.scene, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.get("/boards/:boardId/document", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({
      document: await getNoteDocument(c.req.param("boardId"), user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.put("/boards/:boardId/document", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, noteDocumentSchema);
    return jsonOk({
      document: await saveNoteContent(
        c.req.param("boardId"),
        {
          format: input.format ?? "rich",
          document: input.document ?? null,
          markdown: input.markdown ?? null,
        },
        user.id,
      ),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.get("/boards/:boardId/comments", async (c) => {
  try {
    const user = await requireApiUser();
    const boardId = c.req.param("boardId");
    const board = await requireBoard(getDb(), boardId, user.id);
    if (board.type !== "whiteboard" && board.type !== "note") {
      return jsonOk({ error: "Comments are only available on whiteboards and notes." }, 400);
    }
    return jsonOk({
      comments: await listBoardComments(boardId, board.type, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.post("/boards/:boardId/comments", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, commentCreateSchema);
    const boardId = c.req.param("boardId");
    const board = await requireBoard(getDb(), boardId, user.id);
    const comment =
      board.type === "whiteboard"
        ? await createComment({ whiteboardId: boardId }, input, user.id)
        : board.type === "note"
          ? await createComment({ noteId: boardId }, input, user.id)
          : null;
    if (!comment) {
      return jsonOk({ error: "Comments are only available on whiteboards and notes." }, 400);
    }
    return jsonOk({ comment }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.patch("/columns/:columnId", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, columnUpdateSchema);
    return jsonOk({
      column: await updateColumn(c.req.param("columnId"), input, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.delete("/columns/:columnId", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk(await deleteColumn(c.req.param("columnId"), user.id));
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.patch("/labels/:labelId", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, labelUpdateSchema);
    return jsonOk({
      label: await updateLabel(c.req.param("labelId"), input, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

boardRoutes.delete("/labels/:labelId", async (c) => {
  try {
    const user = await requireApiUser();
    await deleteLabel(c.req.param("labelId"), user.id);
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});
