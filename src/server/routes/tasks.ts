import { Hono } from "hono";

import { getDb } from "@/db";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/api";
import { requireApiUser } from "@/lib/server/auth";
import { requireTask } from "@/lib/server/queries";
import { getCalendarData } from "@/lib/server/calendar";
import { createComment, deleteComment, listComments, updateComment } from "@/lib/server/comments";
import { searchTasks } from "@/lib/server/search";
import { getDashboardData } from "@/lib/server/stats";
import { createSubtask, deleteSubtask, listSubtasks, updateSubtask } from "@/lib/server/subtasks";
import { addTaskImage, deleteTaskImage, reuploadTaskImage } from "@/lib/server/task-images";
import {
  createTaskDependency,
  listDependencyCandidates,
  removeTaskDependency,
} from "@/lib/server/task-dependencies";
import {
  deleteTask,
  deleteTasks,
  duplicateTask,
  getTaskByCode,
  getTaskDetail,
  moveTaskToBoard,
  moveTasksToBoard,
  updateTask,
} from "@/lib/server/tasks";
import {
  commentCreateSchema,
  commentUpdateSchema,
  searchQuerySchema,
  subtaskCreateSchema,
  subtaskUpdateSchema,
  taskBulkDeleteSchema,
  taskBulkMoveSchema,
  taskCodeParamSchema,
  taskDependencyCreateSchema,
  taskImageCreateSchema,
  taskImageReuploadSchema,
  taskMoveSchema,
  taskUpdateSchema,
} from "@/lib/validation";

export const taskRoutes = new Hono();

taskRoutes.get("/dashboard", async (_c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({ dashboard: await getDashboardData(user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.get("/calendar", async (_c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({ calendar: await getCalendarData(user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.get("/search", async (c) => {
  try {
    const user = await requireApiUser();
    const input = searchQuerySchema.parse({ q: c.req.query("q") ?? "" });
    return jsonOk({ results: await searchTasks(user.id, input.q) });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.post("/tasks/move", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskBulkMoveSchema);
    return jsonOk({ movedTaskIds: await moveTasksToBoard(input, user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.post("/tasks/delete", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskBulkDeleteSchema);
    return jsonOk({ deletedTaskIds: await deleteTasks(input, user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.get("/tasks/by-code/:code", async (c) => {
  try {
    const user = await requireApiUser();
    const code = taskCodeParamSchema.parse(c.req.param("code"));
    return jsonOk({ task: await getTaskByCode(code, user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.get("/tasks/:taskId", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({ task: await getTaskDetail(c.req.param("taskId"), user.id) });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.patch("/tasks/:taskId", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskUpdateSchema);
    return jsonOk({
      task: await updateTask(c.req.param("taskId"), input, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.delete("/tasks/:taskId", async (c) => {
  try {
    const user = await requireApiUser();
    await deleteTask(c.req.param("taskId"), user.id);
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.post("/tasks/:taskId/duplicate", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({ task: await duplicateTask(c.req.param("taskId"), user.id) }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.post("/tasks/:taskId/move", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskMoveSchema);
    return jsonOk({
      task: await moveTaskToBoard(c.req.param("taskId"), input, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.get("/tasks/:taskId/dependency-candidates", async (c) => {
  try {
    const user = await requireApiUser();
    const input = searchQuerySchema.parse({ q: c.req.query("q") ?? "" });
    return jsonOk({
      results: await listDependencyCandidates(c.req.param("taskId"), input.q, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.post("/tasks/:taskId/dependencies", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskDependencyCreateSchema);
    return jsonOk(
      {
        dependency: await createTaskDependency(
          c.req.param("taskId"),
          input.dependsOnTaskId,
          user.id,
        ),
      },
      201,
    );
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.delete("/tasks/:taskId/dependencies/:dependsOnTaskId", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk(
      await removeTaskDependency(c.req.param("taskId"), c.req.param("dependsOnTaskId"), user.id),
    );
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.post("/tasks/:taskId/images", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskImageCreateSchema);
    return jsonOk(
      {
        image: await addTaskImage(c.req.param("taskId"), input, user.id),
      },
      201,
    );
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.post("/tasks/:taskId/images/:attachmentId/reupload", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, taskImageReuploadSchema);
    return jsonOk(
      await reuploadTaskImage(
        c.req.param("taskId"),
        c.req.param("attachmentId"),
        input.imageId,
        user.id,
      ),
    );
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.delete("/tasks/:taskId/images/:attachmentId", async (c) => {
  try {
    const user = await requireApiUser();
    await deleteTaskImage(c.req.param("taskId"), c.req.param("attachmentId"), user.id);
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.get("/tasks/:taskId/subtasks", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({
      subtasks: await listSubtasks(c.req.param("taskId"), user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.post("/tasks/:taskId/subtasks", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, subtaskCreateSchema);
    return jsonOk(
      {
        subtask: await createSubtask(c.req.param("taskId"), input.title, user.id),
      },
      201,
    );
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.patch("/subtasks/:subtaskId", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, subtaskUpdateSchema);
    return jsonOk({
      subtask: await updateSubtask(c.req.param("subtaskId"), input, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.delete("/subtasks/:subtaskId", async (c) => {
  try {
    const user = await requireApiUser();
    await deleteSubtask(c.req.param("subtaskId"), user.id);
    return jsonOk({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.get("/tasks/:taskId/comments", async (c) => {
  try {
    const user = await requireApiUser();
    return jsonOk({
      comments: await listComments(c.req.param("taskId"), user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

/** Resolves the board a task lives on, for notification click-through. */
taskRoutes.get("/tasks/:taskId/board", async (c) => {
  try {
    const user = await requireApiUser();
    const task = await requireTask(getDb(), c.req.param("taskId"), user.id);
    return jsonOk({ boardId: task.boardId });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.post("/tasks/:taskId/comments", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, commentCreateSchema);
    return jsonOk(
      {
        comment: await createComment({ taskId: c.req.param("taskId") }, input, user.id),
      },
      201,
    );
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.patch("/comments/:commentId", async (c) => {
  try {
    const user = await requireApiUser();
    const input = await parseJsonBody(c.req.raw, commentUpdateSchema);
    return jsonOk({
      comment: await updateComment(c.req.param("commentId"), input, user.id),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

taskRoutes.delete("/comments/:commentId", async (c) => {
  try {
    const user = await requireApiUser();
    const result = await deleteComment(c.req.param("commentId"), user.id);
    return jsonOk({ ok: true, softDeleted: result.softDeleted, comment: result.comment });
  } catch (error) {
    return handleRouteError(error);
  }
});
