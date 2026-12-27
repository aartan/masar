import { describe, expect, it } from "vitest";

import {
  boardCreateSchema,
  boardUpdateSchema,
  columnCreateSchema,
  columnUpdateSchema,
  commentCreateSchema,
  dateOnlySchema,
  labelCreateSchema,
  labelUpdateSchema,
  reorderBoardsSchema,
  reorderColumnsSchema,
  reorderTasksSchema,
  searchQuerySchema,
  subtaskCreateSchema,
  subtaskUpdateSchema,
  taskBulkDeleteSchema,
  taskBulkMoveSchema,
  taskCreateSchema,
  taskDraftSaveSchema,
  taskImageCreateSchema,
  taskQuerySchema,
  taskUpdateSchema,
} from "@/lib/validation";

describe("dateOnlySchema", () => {
  it("accepts real ISO dates, including leap days", () => {
    expect(dateOnlySchema.parse("2026-06-15")).toBe("2026-06-15");
    expect(dateOnlySchema.parse("2028-02-29")).toBe("2028-02-29");
  });

  it("rejects malformed and impossible dates", () => {
    expect(dateOnlySchema.safeParse("2026-02-30").success).toBe(false);
    expect(dateOnlySchema.safeParse("2026-6-1").success).toBe(false);
    expect(dateOnlySchema.safeParse("not-a-date").success).toBe(false);
  });
});

describe("task draft schema", () => {
  it("accepts an empty draft and trims provided values", () => {
    expect(taskDraftSaveSchema.parse({})).toEqual({ title: "" });
    expect(
      taskDraftSaveSchema.parse({
        title: "  Plan  ",
        description: "  Notes  ",
        columnId: "col-1",
        priority: "high",
        complexity: "L",
        dueDate: "2026-06-15",
        labelIds: ["label-1"],
      }),
    ).toEqual({
      title: "Plan",
      description: "Notes",
      columnId: "col-1",
      priority: "high",
      complexity: "L",
      dueDate: "2026-06-15",
      labelIds: ["label-1"],
    });
  });

  it("rejects overlong titles and invalid dates or priorities", () => {
    expect(taskDraftSaveSchema.safeParse({ title: "x".repeat(201) }).success).toBe(false);
    expect(taskDraftSaveSchema.safeParse({ dueDate: "not-a-date" }).success).toBe(false);
    expect(taskDraftSaveSchema.safeParse({ priority: "someday" }).success).toBe(false);
  });
});

describe("task image schema", () => {
  it("accepts exactly one image source", () => {
    expect(taskImageCreateSchema.parse({ imageId: "image-1", name: "shot.png" })).toEqual({
      imageId: "image-1",
      name: "shot.png",
    });
    expect(
      taskImageCreateSchema.safeParse({
        dataURL: "data:image/png;base64,AAAA",
      }).success,
    ).toBe(true);
  });

  it("rejects missing or conflicting image sources", () => {
    expect(taskImageCreateSchema.safeParse({}).success).toBe(false);
    expect(
      taskImageCreateSchema.safeParse({
        imageId: "image-1",
        dataURL: "data:image/png;base64,AAAA",
      }).success,
    ).toBe(false);
  });

  it("rejects data URLs of unsupported image types", () => {
    for (const dataURL of ["data:image/svg+xml;base64,PHN2Zz4=", "data:text/plain;base64,AAAA"]) {
      expect(taskImageCreateSchema.safeParse({ dataURL }).success, dataURL).toBe(false);
    }
  });
});

describe("update schemas", () => {
  it.each([
    ["board", boardUpdateSchema, { name: "New" }],
    ["column", columnUpdateSchema, { isDone: false }],
    ["task", taskUpdateSchema, { title: "New" }],
    ["subtask", subtaskUpdateSchema, { completed: true }],
    ["label", labelUpdateSchema, { name: "Ops" }],
  ] as const)("rejects an empty %s update", (_name, schema, valid) => {
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse(valid).success).toBe(true);
  });
});

describe("board schemas", () => {
  it("trims names and accepts optional fields", () => {
    expect(boardCreateSchema.parse({ name: "  Launch  ", description: "  Ship it  " })).toEqual({
      name: "Launch",
      description: "Ship it",
    });
  });

  it("rejects empty or overlong names", () => {
    expect(boardCreateSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(boardCreateSchema.safeParse({ name: "x".repeat(81) }).success).toBe(false);
  });

  it("validates board reorder payloads", () => {
    expect(reorderBoardsSchema.parse({ boardIds: ["first", "second"] })).toEqual({
      boardIds: ["first", "second"],
    });
    expect(reorderBoardsSchema.safeParse({ boardIds: [] }).success).toBe(false);
  });
});

describe("column schemas", () => {
  it("accepts a completion flag", () => {
    expect(columnCreateSchema.parse({ name: "Done", isDone: true })).toEqual({
      name: "Done",
      isDone: true,
    });
  });

  it("requires a non-empty reorder payload", () => {
    expect(reorderColumnsSchema.safeParse({ columnIds: [] }).success).toBe(false);
    expect(reorderColumnsSchema.safeParse({ columnIds: ["a", "b"] }).success).toBe(true);
  });
});

describe("task schemas", () => {
  it("accepts a minimal task and trims its title", () => {
    expect(taskCreateSchema.parse({ columnId: "col-1", title: "  Ship  " })).toEqual({
      columnId: "col-1",
      title: "Ship",
    });
  });

  it("rejects missing columns and invalid priorities", () => {
    expect(taskCreateSchema.safeParse({ title: "Ship" }).success).toBe(false);
    expect(
      taskCreateSchema.safeParse({
        columnId: "col-1",
        title: "Ship",
        priority: "someday",
      }).success,
    ).toBe(false);
  });

  it("accepts T-shirt-size complexity estimates and rejects unknown sizes", () => {
    expect(
      taskCreateSchema.parse({
        columnId: "col-1",
        title: "Ship",
        complexity: "XL",
      }).complexity,
    ).toBe("XL");
    expect(taskUpdateSchema.parse({ complexity: null })).toEqual({
      complexity: null,
    });
    expect(
      taskCreateSchema.safeParse({
        columnId: "col-1",
        title: "Ship",
        complexity: "XXL",
      }).success,
    ).toBe(false);
  });

  it("allows clearing nullable fields on update", () => {
    expect(
      taskUpdateSchema.parse({
        dueDate: null,
        description: null,
      }),
    ).toEqual({ dueDate: null, description: null });
  });

  it("rejects invalid due dates", () => {
    expect(taskUpdateSchema.safeParse({ dueDate: "2026-02-30" }).success).toBe(false);
  });

  it("validates reorder payload shapes", () => {
    expect(
      reorderTasksSchema.safeParse({
        columns: [{ columnId: "col-1", taskIds: ["task-1", "task-2"] }],
      }).success,
    ).toBe(true);
    expect(reorderTasksSchema.safeParse({ columns: [] }).success).toBe(false);
  });

  it("validates bulk task move payloads", () => {
    expect(taskBulkMoveSchema.parse({ taskIds: ["task-1", "task-2"], boardId: "board-2" })).toEqual(
      { taskIds: ["task-1", "task-2"], boardId: "board-2" },
    );
    expect(taskBulkMoveSchema.safeParse({ taskIds: [], boardId: "board-2" }).success).toBe(false);
    expect(
      taskBulkMoveSchema.safeParse({ taskIds: ["task-1", "task-1"], boardId: "board-2" }).success,
    ).toBe(false);
    expect(taskBulkMoveSchema.safeParse({ taskIds: ["task-1"] }).success).toBe(false);
  });

  it("validates bulk task delete payloads", () => {
    expect(taskBulkDeleteSchema.parse({ taskIds: ["task-1", "task-2"] })).toEqual({
      taskIds: ["task-1", "task-2"],
    });
    expect(taskBulkDeleteSchema.safeParse({ taskIds: [] }).success).toBe(false);
    expect(taskBulkDeleteSchema.safeParse({ taskIds: ["task-1", "task-1"] }).success).toBe(false);
    expect(taskBulkDeleteSchema.safeParse({}).success).toBe(false);
  });

  it("parses query strings with optional filters", () => {
    expect(taskQuerySchema.parse({})).toEqual({});
    expect(
      taskQuerySchema.parse({
        q: "  launch  ",
        priority: "high",
        due: "overdue",
        sort: "due",
      }),
    ).toEqual({ q: "launch", priority: "high", due: "overdue", sort: "due" });
    expect(taskQuerySchema.safeParse({ priority: "someday" }).success).toBe(false);
  });
});

describe("subtask and comment schemas", () => {
  it("validates subtask creation and updates", () => {
    expect(subtaskCreateSchema.parse({ title: "  Write copy  " })).toEqual({
      title: "Write copy",
    });
    expect(subtaskCreateSchema.safeParse({ title: "" }).success).toBe(false);
    expect(subtaskUpdateSchema.parse({ completed: true })).toEqual({
      completed: true,
    });
  });

  it("requires non-empty comments and trims the body", () => {
    expect(commentCreateSchema.parse({ body: "  Looks good  " })).toEqual({
      body: "Looks good",
    });
    expect(commentCreateSchema.safeParse({ body: "   " }).success).toBe(false);
  });
});

describe("label schemas", () => {
  it("accepts known colors and rejects unknown ones", () => {
    expect(labelCreateSchema.parse({ name: "Design", color: "violet" })).toEqual({
      name: "Design",
      color: "violet",
    });
    expect(labelCreateSchema.safeParse({ name: "Design", color: "neon" }).success).toBe(false);
  });
});

describe("searchQuerySchema", () => {
  it("requires a non-empty trimmed query", () => {
    expect(searchQuerySchema.parse({ q: "  launch  " })).toEqual({ q: "launch" });
    expect(searchQuerySchema.safeParse({ q: "  " }).success).toBe(false);
    expect(searchQuerySchema.safeParse({}).success).toBe(false);
  });
});
