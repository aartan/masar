import { describe, expect, it } from "vitest";

import type { BoardColumn, Task } from "@/lib/types";
import {
  buildTaskOrderPayload,
  completionPercent,
  EMPTY_FILTERS,
  filterAndSortTasks,
  getFilteredColumnTasks,
  getOrderedTasks,
  groupTasksByColumn,
  hasActiveFilters,
  matchesFilters,
  moveColumn,
  moveTaskOverTask,
  moveTaskSortedIntoColumn,
  moveTaskToColumnEnd,
  moveTaskToIndex,
  moveTasksToColumn,
  sortTasks,
  type TaskFilters,
} from "@/lib/task-utils";

const BOARD_ID = "board-1";

function task(overrides: Partial<Task> & Pick<Task, "id">): Task {
  return {
    code: "MAS-AAAAAA",
    boardId: BOARD_ID,
    columnId: "todo",
    title: `Task ${overrides.id}`,
    description: null,
    priority: "none",
    complexity: null,
    dueDate: null,
    assigneeId: null,
    assignee: null,
    ownerId: null,
    owner: null,
    position: 0,
    completedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    labelIds: [],
    subtaskCount: 0,
    subtaskDoneCount: 0,
    commentCount: 0,
    imageCount: 0,
    isBlocked: false,
    waitingOnCount: 0,
    ...overrides,
  };
}

function column(id: string, position: number, overrides: Partial<BoardColumn> = {}): BoardColumn {
  return {
    id,
    boardId: BOARD_ID,
    name: id,
    position,
    isDone: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const filters = (overrides: Partial<TaskFilters> = {}): TaskFilters => ({
  ...EMPTY_FILTERS,
  ...overrides,
});

describe("getOrderedTasks", () => {
  it("orders by position, then creation time, then id", () => {
    const tasks = [
      task({ id: "b", position: 1 }),
      task({ id: "a", position: 1, createdAt: "2025-12-31T00:00:00.000Z" }),
      task({ id: "c", position: 0 }),
    ];

    expect(getOrderedTasks(tasks, "todo").map((item) => item.id)).toEqual(["c", "a", "b"]);
  });

  it("only returns tasks in the requested column and does not mutate input", () => {
    const tasks = [
      task({ id: "a", position: 1 }),
      task({ id: "b", position: 0 }),
      task({ id: "c", columnId: "done" }),
    ];
    const before = tasks.map((item) => item.id);

    expect(getOrderedTasks(tasks, "todo").map((item) => item.id)).toEqual(["b", "a"]);
    expect(tasks.map((item) => item.id)).toEqual(before);
  });
});

describe("groupTasksByColumn", () => {
  it("returns an entry for every column, including empty ones", () => {
    const grouped = groupTasksByColumn(
      [task({ id: "a" }), task({ id: "b", columnId: "done" })],
      [column("todo", 0), column("done", 1), column("empty", 2)],
    );

    expect(grouped.todo?.map((item) => item.id)).toEqual(["a"]);
    expect(grouped.done?.map((item) => item.id)).toEqual(["b"]);
    expect(grouped.empty).toEqual([]);
  });
});

describe("moveTaskToIndex", () => {
  it("moves a task within a column and normalizes positions", () => {
    const tasks = [
      task({ id: "a", position: 0 }),
      task({ id: "b", position: 1 }),
      task({ id: "c", position: 2 }),
    ];

    const result = moveTaskToIndex(tasks, "c", "todo", 0);

    expect(result.map((item) => item.id)).toEqual(["c", "a", "b"]);
    expect(result.map((item) => item.position)).toEqual([0, 1, 2]);
    expect(tasks.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("moves a task to another column at the requested index", () => {
    const tasks = [
      task({ id: "a", columnId: "todo", position: 0 }),
      task({ id: "b", columnId: "done", position: 0 }),
      task({ id: "c", columnId: "done", position: 1 }),
    ];

    const result = moveTaskToIndex(tasks, "a", "done", 1);

    expect(getOrderedTasks(result, "todo")).toEqual([]);
    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual(["b", "a", "c"]);
    expect(result.find((item) => item.id === "a")?.columnId).toBe("done");
    expect(getOrderedTasks(result, "done").map((item) => item.position)).toEqual([0, 1, 2]);
  });

  it("clamps out-of-range target indexes", () => {
    const tasks = [
      task({ id: "a", position: 0 }),
      task({ id: "b", position: 1 }),
      task({ id: "c", position: 2 }),
    ];
    expect(
      getOrderedTasks(moveTaskToIndex(tasks, "c", "todo", -1), "todo").map((item) => item.id),
    ).toEqual(["c", "a", "b"]);
    expect(
      getOrderedTasks(moveTaskToIndex(tasks, "a", "todo", 99), "todo").map((item) => item.id),
    ).toEqual(["b", "c", "a"]);
  });

  it("moves a task into a column that has no tasks yet", () => {
    const tasks = [task({ id: "a", columnId: "todo", position: 0 })];
    const result = moveTaskToIndex(tasks, "a", "empty", 0);
    expect(result).toEqual([expect.objectContaining({ id: "a", columnId: "empty", position: 0 })]);
  });

  it("returns the same array when the task does not exist", () => {
    const tasks = [task({ id: "a" })];
    expect(moveTaskToIndex(tasks, "missing", "todo", 0)).toBe(tasks);
  });
});

describe("moveTaskToColumnEnd", () => {
  it("appends after the last task in the target column", () => {
    const tasks = [
      task({ id: "a", columnId: "todo", position: 0 }),
      task({ id: "b", columnId: "done", position: 0 }),
      task({ id: "c", columnId: "done", position: 1 }),
    ];
    const result = moveTaskToColumnEnd(tasks, "a", "done");
    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual(["b", "c", "a"]);
  });

  it("is a no-op when the task is already last in its column", () => {
    const tasks = [
      task({ id: "a", columnId: "todo", position: 0 }),
      task({ id: "b", columnId: "todo", position: 1 }),
    ];
    expect(moveTaskToColumnEnd(tasks, "b", "todo")).toBe(tasks);
  });
});

describe("moveTaskOverTask", () => {
  const tasks = [
    task({ id: "a", position: 0 }),
    task({ id: "b", position: 1 }),
    task({ id: "c", position: 2 }),
    task({ id: "d", position: 3 }),
  ];

  it("moves a task down to the hovered task's index", () => {
    const result = moveTaskOverTask(tasks, "a", "todo", "c");
    expect(getOrderedTasks(result, "todo").map((item) => item.id)).toEqual(["b", "c", "a", "d"]);
    expect(getOrderedTasks(result, "todo").map((item) => item.position)).toEqual([0, 1, 2, 3]);
  });

  it("moves a task down by one slot", () => {
    const result = moveTaskOverTask(tasks, "a", "todo", "b");
    expect(getOrderedTasks(result, "todo").map((item) => item.id)).toEqual(["b", "a", "c", "d"]);
  });

  it("moves a task up to the hovered task's index", () => {
    const result = moveTaskOverTask(tasks, "d", "todo", "b");
    expect(getOrderedTasks(result, "todo").map((item) => item.id)).toEqual(["a", "d", "b", "c"]);
  });

  it("inserts before the hovered task when entering its column", () => {
    const source = [
      task({ id: "a", columnId: "todo", position: 0 }),
      task({ id: "b", columnId: "done", position: 0 }),
      task({ id: "c", columnId: "done", position: 1 }),
    ];
    const result = moveTaskOverTask(source, "a", "done", "c");
    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual(["b", "a", "c"]);
  });

  it("is a no-op when dropped on itself", () => {
    expect(moveTaskOverTask(tasks, "b", "todo", "b")).toBe(tasks);
  });
});

describe("moveTaskSortedIntoColumn", () => {
  // Same fixture as sortTasks, with "a" parked in another column: expected
  // sorted orders for the done column are ["d","c","e","a","b"] by due date,
  // ["b","d","c","e","a"] by priority and ["e","c","d","b","a"] newest first.
  const tasks = [
    task({
      id: "a",
      columnId: "todo",
      position: 0,
      priority: "low",
      dueDate: "2026-06-20",
      createdAt: "2026-01-01T00:00:00.000Z",
    }),
    task({
      id: "b",
      columnId: "done",
      position: 0,
      priority: "urgent",
      dueDate: null,
      createdAt: "2026-02-01T00:00:00.000Z",
    }),
    task({
      id: "c",
      columnId: "done",
      position: 1,
      priority: "high",
      dueDate: "2026-06-15",
      createdAt: "2026-04-01T00:00:00.000Z",
    }),
    task({
      id: "d",
      columnId: "done",
      position: 2,
      priority: "high",
      dueDate: "2026-06-10",
      createdAt: "2026-03-01T00:00:00.000Z",
    }),
    task({
      id: "e",
      columnId: "done",
      position: 3,
      priority: "medium",
      dueDate: "2026-06-20",
      createdAt: "2026-05-01T00:00:00.000Z",
    }),
  ];

  it("places a card at its due-date slot when moving across columns", () => {
    const result = moveTaskSortedIntoColumn(tasks, "a", "done", "due");

    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual([
      "d",
      "c",
      "e",
      "a",
      "b",
    ]);
    expect(getOrderedTasks(result, "done").map((item) => item.position)).toEqual([0, 1, 2, 3, 4]);
    expect(getOrderedTasks(result, "todo")).toEqual([]);
    expect(result.find((item) => item.id === "a")?.columnId).toBe("done");
  });

  it("places a card at its priority slot when moving across columns", () => {
    const result = moveTaskSortedIntoColumn(tasks, "a", "done", "priority");
    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual([
      "b",
      "d",
      "c",
      "e",
      "a",
    ]);
  });

  it("places a card at its newest-first slot when moving across columns", () => {
    const result = moveTaskSortedIntoColumn(tasks, "a", "done", "newest");
    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual([
      "e",
      "c",
      "d",
      "b",
      "a",
    ]);
  });

  it("places a card at its effort slot when moving across columns", () => {
    const source = [
      task({ id: "a", columnId: "todo", position: 0, complexity: "M", dueDate: "2026-06-20" }),
      task({ id: "b", columnId: "done", position: 0, complexity: "XL", dueDate: "2026-06-15" }),
      task({ id: "c", columnId: "done", position: 1, complexity: "S", dueDate: "2026-06-10" }),
      task({ id: "d", columnId: "done", position: 2, complexity: null, dueDate: null }),
    ];

    const result = moveTaskSortedIntoColumn(source, "a", "done", "effort");

    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual(["b", "a", "c", "d"]);
    expect(getOrderedTasks(result, "done").map((item) => item.position)).toEqual([0, 1, 2, 3]);
    expect(getOrderedTasks(result, "todo")).toEqual([]);
  });

  it("respects the sort direction when placing a card", () => {
    const source = [
      task({ id: "a", columnId: "todo", position: 0, complexity: "M", dueDate: "2026-06-20" }),
      task({ id: "b", columnId: "done", position: 0, complexity: "XL", dueDate: "2026-06-15" }),
      task({ id: "c", columnId: "done", position: 1, complexity: "S", dueDate: "2026-06-10" }),
      task({ id: "d", columnId: "done", position: 2, complexity: null, dueDate: null }),
    ];

    const ascending = moveTaskSortedIntoColumn(source, "a", "done", "effort", "asc");
    expect(getOrderedTasks(ascending, "done").map((item) => item.id)).toEqual(["c", "a", "b", "d"]);
  });

  it("moves a card into a column that has no tasks yet", () => {
    const result = moveTaskSortedIntoColumn(tasks, "a", "empty", "due");
    expect(result.find((item) => item.id === "a")).toEqual(
      expect.objectContaining({ columnId: "empty", position: 0 }),
    );
    expect(getOrderedTasks(result, "empty").map((item) => item.id)).toEqual(["a"]);
  });

  it("keeps the source column intact, renumbers positions, and does not mutate input", () => {
    const source = [
      task({ id: "x", columnId: "todo", position: 0, priority: "medium", dueDate: "2026-07-01" }),
      task({ id: "a", columnId: "todo", position: 1, priority: "low", dueDate: "2026-06-20" }),
      task({ id: "b", columnId: "done", position: 0, priority: "urgent", dueDate: null }),
    ];
    const before = source.map((item) => item.id);

    const result = moveTaskSortedIntoColumn(source, "a", "done", "due");

    expect(getOrderedTasks(result, "todo").map((item) => item.id)).toEqual(["x"]);
    expect(getOrderedTasks(result, "todo").map((item) => item.position)).toEqual([0]);
    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual(["a", "b"]);
    expect(getOrderedTasks(result, "done").map((item) => item.position)).toEqual([0, 1]);
    expect(source.map((item) => item.id)).toEqual(before);
  });

  it("is a no-op when the target column is the card's current column", () => {
    expect(moveTaskSortedIntoColumn(tasks, "b", "done", "due")).toBe(tasks);
    expect(moveTaskSortedIntoColumn(tasks, "b", "done", "newest")).toBe(tasks);
  });

  it("returns the same array for unknown tasks", () => {
    expect(moveTaskSortedIntoColumn(tasks, "missing", "done", "due")).toBe(tasks);
  });
});

describe("moveTasksToColumn", () => {
  it("appends selected tasks to the target column in the requested order", () => {
    const tasks = [
      task({ id: "a", columnId: "todo", position: 0 }),
      task({ id: "b", columnId: "todo", position: 1 }),
      task({ id: "c", columnId: "done", position: 0 }),
      task({ id: "d", columnId: "done", position: 1 }),
      task({ id: "e", columnId: "review", position: 0 }),
    ];
    const before = tasks.map((item) => item.id);

    const result = moveTasksToColumn(tasks, ["e", "b"], "done");

    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual(["c", "d", "e", "b"]);
    expect(getOrderedTasks(result, "todo").map((item) => item.id)).toEqual(["a"]);
    expect(getOrderedTasks(result, "review")).toEqual([]);
    expect(getOrderedTasks(result, "done").map((item) => item.position)).toEqual([0, 1, 2, 3]);
    expect(result.filter((item) => item.id === "e")[0]).toMatchObject({
      columnId: "done",
      position: 2,
    });
    expect(tasks.map((item) => item.id)).toEqual(before);
  });

  it("reorders selected tasks already in the target column to the end", () => {
    const tasks = [
      task({ id: "a", columnId: "done", position: 0 }),
      task({ id: "b", columnId: "done", position: 1 }),
      task({ id: "c", columnId: "done", position: 2 }),
    ];

    const result = moveTasksToColumn(tasks, ["a"], "done");

    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual(["b", "c", "a"]);
    expect(getOrderedTasks(result, "done").map((item) => item.position)).toEqual([0, 1, 2]);
  });

  it("is a no-op when every selected task is already at the end of the target column", () => {
    const tasks = [
      task({ id: "a", columnId: "done", position: 0 }),
      task({ id: "b", columnId: "done", position: 1 }),
      task({ id: "c", columnId: "done", position: 2 }),
    ];

    expect(moveTasksToColumn(tasks, ["b", "c"], "done")).toBe(tasks);
  });

  it("returns the same array for unknown task ids", () => {
    const tasks = [task({ id: "a" })];
    expect(moveTasksToColumn(tasks, ["missing"], "done")).toBe(tasks);
    expect(moveTasksToColumn(tasks, [], "done")).toBe(tasks);
  });

  it("re-sorts the destination column when an automatic sort is active", () => {
    const tasks = [
      task({
        id: "a",
        columnId: "todo",
        position: 0,
        priority: "low",
        dueDate: "2026-06-20",
      }),
      task({
        id: "b",
        columnId: "done",
        position: 0,
        priority: "urgent",
        dueDate: null,
      }),
      task({
        id: "c",
        columnId: "todo",
        position: 1,
        priority: "high",
        dueDate: "2026-06-10",
      }),
      task({
        id: "d",
        columnId: "done",
        position: 1,
        priority: "medium",
        dueDate: "2026-06-15",
      }),
    ];

    const result = moveTasksToColumn(tasks, ["a", "c"], "done", "due");

    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual(["c", "d", "a", "b"]);
    expect(getOrderedTasks(result, "done").map((item) => item.position)).toEqual([0, 1, 2, 3]);
    expect(getOrderedTasks(result, "todo")).toEqual([]);
  });

  it("respects the sort direction when an automatic sort is active", () => {
    const tasks = [
      task({ id: "a", columnId: "todo", position: 0, dueDate: "2026-06-10" }),
      task({ id: "b", columnId: "todo", position: 1, dueDate: "2026-06-20" }),
      task({ id: "c", columnId: "done", position: 0, dueDate: "2026-06-15" }),
    ];

    const result = moveTasksToColumn(tasks, ["b", "a"], "done", "due", "desc");

    expect(getOrderedTasks(result, "done").map((item) => item.id)).toEqual(["b", "c", "a"]);
    expect(getOrderedTasks(result, "done").map((item) => item.position)).toEqual([0, 1, 2]);
  });

  it("moves selected tasks into an empty target column", () => {
    const tasks = [
      task({ id: "a", columnId: "todo", position: 0 }),
      task({ id: "b", columnId: "todo", position: 1 }),
    ];

    const result = moveTasksToColumn(tasks, ["b", "a"], "empty");

    expect(getOrderedTasks(result, "empty").map((item) => item.id)).toEqual(["b", "a"]);
    expect(getOrderedTasks(result, "empty").map((item) => item.position)).toEqual([0, 1]);
    expect(getOrderedTasks(result, "todo")).toEqual([]);
  });
});

describe("buildTaskOrderPayload", () => {
  it("includes every column with its ordered task ids", () => {
    const payload = buildTaskOrderPayload(
      [
        task({ id: "a", columnId: "todo", position: 1 }),
        task({ id: "b", columnId: "todo", position: 0 }),
        task({ id: "c", columnId: "done", position: 0 }),
      ],
      [column("todo", 0), column("done", 1), column("empty", 2)],
    );

    expect(payload).toEqual({
      columns: [
        { columnId: "todo", taskIds: ["b", "a"] },
        { columnId: "done", taskIds: ["c"] },
        { columnId: "empty", taskIds: [] },
      ],
    });
  });
});

describe("moveColumn", () => {
  const columns = [column("a", 0), column("b", 1), column("c", 2)];

  it("moves a column and renumbers positions", () => {
    const result = moveColumn(columns, "c", "a");
    expect(result.map((item) => item.id)).toEqual(["c", "a", "b"]);
    expect(result.map((item) => item.position)).toEqual([0, 1, 2]);
    expect(columns.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("returns the original list for unknown or identical ids", () => {
    expect(moveColumn(columns, "a", "a")).toBe(columns);
    expect(moveColumn(columns, "missing", "a")).toBe(columns);
  });
});

describe("hasActiveFilters", () => {
  it("is false for empty filters", () => {
    expect(hasActiveFilters(filters())).toBe(false);
    expect(hasActiveFilters(filters({ query: "   " }))).toBe(false);
  });

  it("detects each filter type", () => {
    expect(hasActiveFilters(filters({ query: "x" }))).toBe(true);
    expect(hasActiveFilters(filters({ priorities: ["high"] }))).toBe(true);
    expect(hasActiveFilters(filters({ labelIds: ["l1"] }))).toBe(true);
    expect(hasActiveFilters(filters({ due: "today" }))).toBe(true);
    expect(hasActiveFilters(filters({ columnId: "todo" }))).toBe(true);
    expect(hasActiveFilters(filters({ blocked: true }))).toBe(true);
  });

  it("does not treat sorting as a filter", () => {
    expect(hasActiveFilters(filters({ sort: "due" }))).toBe(false);
  });
});

describe("matchesFilters", () => {
  const reference = "2026-06-15";

  it("matches search text against title and description, case-insensitively", () => {
    const item = task({ id: "a", title: "Ship launch", description: "Write notes" });
    expect(matchesFilters(item, filters({ query: "LAUNCH" }), reference)).toBe(true);
    expect(matchesFilters(item, filters({ query: "notes" }), reference)).toBe(true);
    expect(matchesFilters(item, filters({ query: "missing" }), reference)).toBe(false);
  });

  it("matches any of the selected priorities", () => {
    const item = task({ id: "a", priority: "high" });
    expect(matchesFilters(item, filters({ priorities: ["urgent", "high"] }), reference)).toBe(true);
    expect(matchesFilters(item, filters({ priorities: ["low"] }), reference)).toBe(false);
  });

  it("matches tasks containing at least one selected label", () => {
    const item = task({ id: "a", labelIds: ["design", "eng"] });
    expect(matchesFilters(item, filters({ labelIds: ["design"] }), reference)).toBe(true);
    expect(matchesFilters(item, filters({ labelIds: ["design", "ops"] }), reference)).toBe(true);
    expect(matchesFilters(item, filters({ labelIds: ["ops"] }), reference)).toBe(false);
  });

  it("filters by column", () => {
    const item = task({ id: "a", columnId: "todo" });
    expect(matchesFilters(item, filters({ columnId: "todo" }), reference)).toBe(true);
    expect(matchesFilters(item, filters({ columnId: "done" }), reference)).toBe(false);
  });

  it("handles overdue, today, week, and no-due-date filters", () => {
    const overdue = task({ id: "a", dueDate: "2026-06-14" });
    const today = task({ id: "b", dueDate: "2026-06-15" });
    const inWeek = task({ id: "c", dueDate: "2026-06-22" });
    const later = task({ id: "d", dueDate: "2026-06-23" });
    const none = task({ id: "e", dueDate: null });

    expect(matchesFilters(overdue, filters({ due: "overdue" }), reference)).toBe(true);
    expect(matchesFilters(today, filters({ due: "overdue" }), reference)).toBe(false);
    expect(matchesFilters(today, filters({ due: "today" }), reference)).toBe(true);
    expect(matchesFilters(inWeek, filters({ due: "week" }), reference)).toBe(true);
    expect(matchesFilters(later, filters({ due: "week" }), reference)).toBe(false);
    expect(matchesFilters(none, filters({ due: "none" }), reference)).toBe(true);
    expect(matchesFilters(today, filters({ due: "none" }), reference)).toBe(false);
  });

  it("filters to blocked tasks only", () => {
    const blocked = task({ id: "a", isBlocked: true, waitingOnCount: 2 });
    const clear = task({ id: "b", isBlocked: false });
    expect(matchesFilters(blocked, filters({ blocked: true }), reference)).toBe(true);
    expect(matchesFilters(clear, filters({ blocked: true }), reference)).toBe(false);
    expect(matchesFilters(blocked, filters({}), reference)).toBe(true);
  });
});

describe("sortTasks", () => {
  // Every sort mode yields a different order, and "a"/"e" tie on due date
  // while "c"/"d" tie on priority.
  const tasks = [
    task({
      id: "a",
      priority: "low",
      dueDate: "2026-06-20",
      createdAt: "2026-01-01T00:00:00.000Z",
      position: 3,
    }),
    task({
      id: "b",
      priority: "urgent",
      dueDate: null,
      createdAt: "2026-02-01T00:00:00.000Z",
      position: 0,
    }),
    task({
      id: "c",
      priority: "high",
      dueDate: "2026-06-15",
      createdAt: "2026-04-01T00:00:00.000Z",
      position: 2,
    }),
    task({
      id: "d",
      priority: "high",
      dueDate: "2026-06-10",
      createdAt: "2026-03-01T00:00:00.000Z",
      position: 1,
    }),
    task({
      id: "e",
      priority: "medium",
      dueDate: "2026-06-20",
      createdAt: "2026-05-01T00:00:00.000Z",
      position: 4,
    }),
  ];

  it("sorts by due date, undated last, with priority as a tiebreak", () => {
    expect(sortTasks(tasks, "due").map((item) => item.id)).toEqual(["d", "c", "e", "a", "b"]);
  });

  it("sorts by priority rank with due date as a tiebreak", () => {
    expect(sortTasks(tasks, "priority").map((item) => item.id)).toEqual(["b", "d", "c", "e", "a"]);
  });

  it("sorts newest first", () => {
    expect(sortTasks(tasks, "newest").map((item) => item.id)).toEqual(["e", "c", "d", "b", "a"]);
  });

  it("sorts manually by position", () => {
    expect(sortTasks(tasks, "manual").map((item) => item.id)).toEqual(["b", "d", "c", "a", "e"]);
  });

  it("sorts by effort, largest first, with unestimated tasks last", () => {
    const withEffort = [
      task({ id: "a", complexity: "M", priority: "low", dueDate: "2026-06-20" }),
      task({ id: "b", complexity: null, priority: "urgent", dueDate: null }),
      task({ id: "c", complexity: "XL", priority: "medium", dueDate: "2026-06-15" }),
      task({ id: "d", complexity: "L", priority: "high", dueDate: "2026-06-10" }),
      task({ id: "e", complexity: "XS", priority: "high", dueDate: "2026-07-01" }),
    ];

    expect(sortTasks(withEffort, "effort").map((item) => item.id)).toEqual([
      "c",
      "d",
      "a",
      "e",
      "b",
    ]);
  });

  it("breaks effort ties by due date, then priority", () => {
    const ties = [
      task({ id: "a", complexity: "M", dueDate: "2026-06-20", priority: "low" }),
      task({ id: "b", complexity: "M", dueDate: null, priority: "urgent" }),
      task({ id: "c", complexity: "M", dueDate: "2026-06-20", priority: "high" }),
    ];

    // Ascending: earliest due first, priority breaks ties, undated last.
    expect(sortTasks(ties, "effort", "asc").map((item) => item.id)).toEqual(["c", "a", "b"]);
    // Descending (the default): latest due first, undated still last.
    expect(sortTasks(ties, "effort", "desc").map((item) => item.id)).toEqual(["a", "c", "b"]);
  });

  it("sorts by due date in either direction with undated tasks always last", () => {
    const dated = [
      task({ id: "a", priority: "low", dueDate: "2026-06-20" }),
      task({ id: "b", priority: "urgent", dueDate: null }),
      task({ id: "c", priority: "high", dueDate: "2026-06-15" }),
      task({ id: "d", priority: "high", dueDate: "2026-06-10" }),
    ];

    expect(sortTasks(dated, "due", "asc").map((item) => item.id)).toEqual(["d", "c", "a", "b"]);
    expect(sortTasks(dated, "due", "desc").map((item) => item.id)).toEqual(["a", "c", "d", "b"]);
  });

  it("sorts by priority in either direction with due date as a tiebreak", () => {
    const ranked = [
      task({ id: "a", priority: "low", dueDate: "2026-06-20" }),
      task({ id: "b", priority: "urgent", dueDate: null }),
      task({ id: "c", priority: "high", dueDate: "2026-06-15" }),
      task({ id: "d", priority: "high", dueDate: "2026-06-10" }),
    ];

    expect(sortTasks(ranked, "priority", "asc").map((item) => item.id)).toEqual([
      "b",
      "d",
      "c",
      "a",
    ]);
    expect(sortTasks(ranked, "priority", "desc").map((item) => item.id)).toEqual([
      "a",
      "c",
      "d",
      "b",
    ]);
  });

  it("sorts by creation time in either direction", () => {
    expect(sortTasks(tasks, "newest", "asc").map((item) => item.id)).toEqual([
      "a",
      "b",
      "d",
      "c",
      "e",
    ]);
    expect(sortTasks(tasks, "newest", "desc").map((item) => item.id)).toEqual([
      "e",
      "c",
      "d",
      "b",
      "a",
    ]);
  });

  it("sorts by effort in either direction with unestimated tasks always last", () => {
    const withEffort = [
      task({ id: "a", complexity: "M", priority: "low", dueDate: "2026-06-20" }),
      task({ id: "b", complexity: null, priority: "urgent", dueDate: null }),
      task({ id: "c", complexity: "XL", priority: "medium", dueDate: "2026-06-15" }),
      task({ id: "d", complexity: "L", priority: "high", dueDate: "2026-06-10" }),
      task({ id: "e", complexity: "XS", priority: "high", dueDate: "2026-07-01" }),
    ];

    expect(sortTasks(withEffort, "effort", "desc").map((item) => item.id)).toEqual([
      "c",
      "d",
      "a",
      "e",
      "b",
    ]);
    expect(sortTasks(withEffort, "effort", "asc").map((item) => item.id)).toEqual([
      "e",
      "a",
      "d",
      "c",
      "b",
    ]);
  });
});

describe("filterAndSortTasks and getFilteredColumnTasks", () => {
  const tasks = [
    task({ id: "a", columnId: "todo", priority: "high", position: 0 }),
    task({ id: "b", columnId: "todo", priority: "low", position: 1 }),
    task({ id: "c", columnId: "done", priority: "high", position: 0 }),
  ];

  it("filters and sorts across the whole board", () => {
    const result = filterAndSortTasks(
      tasks,
      filters({ priorities: ["high"], sort: "manual" }),
      "2026-06-15",
    );
    expect(result.map((item) => item.id)).toEqual(["a", "c"]);
  });

  it("filters within a single column", () => {
    const result = getFilteredColumnTasks(
      tasks,
      "todo",
      filters({ priorities: ["high"] }),
      "2026-06-15",
    );
    expect(result.map((item) => item.id)).toEqual(["a"]);
  });
});

describe("completionPercent", () => {
  it("rounds and guards against empty boards", () => {
    expect(completionPercent(0, 0)).toBe(0);
    expect(completionPercent(1, 3)).toBe(33);
    expect(completionPercent(2, 3)).toBe(67);
    expect(completionPercent(3, 3)).toBe(100);
  });
});
