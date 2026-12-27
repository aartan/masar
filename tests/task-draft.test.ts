import { describe, expect, it } from "vitest";

import type { BoardColumn, Label, TaskDraft } from "@/lib/types";
import {
  defaultTaskDraftValues,
  normalizeTaskDraft,
  restoreTaskDraftValues,
  serializeTaskDraftPayload,
  taskCreatePayloadFromDraft,
  taskDraftHasContent,
} from "@/lib/task-draft";

const columns: BoardColumn[] = [
  {
    id: "col-backlog",
    boardId: "board-1",
    name: "Backlog",
    position: 0,
    isDone: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "col-todo",
    boardId: "board-1",
    name: "To Do",
    position: 1,
    isDone: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const labels: Label[] = [
  {
    id: "label-1",
    boardId: null,
    projectId: "project-1",
    name: "Design",
    color: "violet",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "label-2",
    boardId: "board-1",
    projectId: null,
    name: "Bug",
    color: "rose",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

function makeDraft(overrides: Partial<TaskDraft> = {}): TaskDraft {
  return {
    id: "draft-1",
    boardId: "board-1",
    columnId: "col-todo",
    title: "Draft title",
    description: "Draft notes",
    priority: "high",
    complexity: "L",
    dueDate: "2026-06-15",
    labelIds: ["label-1"],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

describe("task draft helpers", () => {
  it("uses the default column when starting a blank draft", () => {
    expect(defaultTaskDraftValues(columns, "col-todo")).toMatchObject({
      title: "",
      description: "",
      columnId: "col-todo",
      priority: "none",
      complexity: null,
      dueDate: "",
      labelIds: [],
    });
    expect(defaultTaskDraftValues(columns, "missing").columnId).toBe("col-backlog");
  });

  it("restores a saved draft with filtered labels and a fallback column", () => {
    const restored = restoreTaskDraftValues(
      makeDraft({
        columnId: "deleted-column",
        labelIds: ["label-2", "deleted-label", "label-2", "label-1"],
      }),
      columns,
      labels,
      "col-todo",
    );

    expect(restored).toEqual({
      title: "Draft title",
      description: "Draft notes",
      columnId: "col-todo",
      priority: "high",
      complexity: "L",
      dueDate: "2026-06-15",
      labelIds: ["label-2", "label-1"],
    });
    expect(
      restoreTaskDraftValues(makeDraft({ description: null, dueDate: null }), columns, labels),
    ).toMatchObject({ description: "", dueDate: "" });
  });

  it("normalizes form values into a stable draft payload", () => {
    const values = {
      title: "  Plan launch  ",
      description: "  Notes  ",
      columnId: "missing",
      priority: "high" as const,
      complexity: "M" as const,
      dueDate: "2026-06-15",
      labelIds: ["label-1", "missing", "label-1", "label-2"],
    };

    expect(normalizeTaskDraft(values, columns, labels, "col-todo")).toEqual({
      columnId: "col-todo",
      title: "Plan launch",
      description: "Notes",
      priority: "high",
      complexity: "M",
      dueDate: "2026-06-15",
      labelIds: ["label-1", "label-2"],
    });
    expect(serializeTaskDraftPayload(values, columns, labels, "col-todo")).toBe(
      JSON.stringify(normalizeTaskDraft(values, columns, labels, "col-todo")),
    );
  });

  it("treats whitespace-only content as no draft and deletes on clear", () => {
    const empty = defaultTaskDraftValues(columns, "col-todo");
    expect(taskDraftHasContent({ ...empty, title: "   ", description: "\n" })).toBe(false);
    expect(
      serializeTaskDraftPayload(
        { ...empty, title: "   ", description: " \n " },
        columns,
        labels,
        "col-todo",
      ),
    ).toBeNull();
    expect(taskDraftHasContent({ ...empty, description: "Notes only" })).toBe(true);
  });

  it("only builds a task payload once a title and column are present", () => {
    const empty = defaultTaskDraftValues(columns, "col-todo");
    expect(
      taskCreatePayloadFromDraft({ ...empty, title: "  " }, columns, labels, "col-todo"),
    ).toBeNull();
    expect(
      taskCreatePayloadFromDraft(
        {
          ...empty,
          title: "  Publish me  ",
          description: "  Details  ",
          labelIds: ["label-2", "label-2"],
        },
        columns,
        labels,
        "col-todo",
      ),
    ).toEqual({
      columnId: "col-todo",
      title: "Publish me",
      description: "Details",
      priority: "none",
      complexity: null,
      dueDate: null,
      labelIds: ["label-2"],
    });
  });
});
