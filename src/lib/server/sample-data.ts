import { randomUUID } from "node:crypto";

import type {
  boards,
  columns,
  comments,
  folders,
  labels,
  notes,
  projects,
  subtasks,
  taskLabels,
  tasks,
  whiteboards,
} from "@/db/schema";
import type { LabelColor, Priority, TaskComplexity } from "@/lib/constants";
import { addDaysIso, todayIso } from "@/lib/dates";
import { noteMarkdownToBlocks } from "@/lib/note-markdown";

/**
 * Content for the sample project seeded into a fresh local workspace. The
 * structure and tasks mirror the workspace shown in the README screenshots
 * (the same dataset as `scripts/seed.ts`), extended with a folder, a
 * whiteboard, a rich note and T-shirt-size estimates.
 *
 * All timestamps are relative to "now" so the sample always looks alive: the
 * overview shows work due this week and an overdue task, the calendar has
 * entries in every view, and the activity feed reads like a busy week.
 */

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

function hoursAgo(hours: number): Date {
  return new Date(Date.now() - hours * 60 * 60 * 1000);
}

/** A date-only due date `days` from today (negative = in the past). */
function isoDateFromNow(days: number): string {
  return addDaysIso(todayIso(), days);
}

interface SampleSubtask {
  title: string;
  done?: boolean;
}

interface SampleComment {
  author: string;
  body: string;
  daysAgo: number;
}

interface SampleTask {
  title: string;
  description?: string;
  column: string;
  priority: Priority;
  complexity: TaskComplexity;
  /** Due-date offset in days; omit for no due date. */
  dueInDays?: number;
  labels?: string[];
  subtasks?: SampleSubtask[];
  comments?: SampleComment[];
  /** Creation offset in days. */
  createdDaysAgo: number;
  /** Last-update offset in hours (open tasks) or days (completed tasks). */
  updatedAgo: { unit: "hours" | "days"; value: number };
  /** When the task was completed, in days ago (done-column tasks only). */
  completedDaysAgo?: number;
}

export const SAMPLE_PROJECT = {
  name: "Sample Project",
  description: "Plan and ship the work that moves project forward.",
} as const;

const SAMPLE_BOARD = {
  name: "Product Launch",
  description: "Plan and ship the work that moves project forward.",
} as const;

const SAMPLE_COLUMNS = [
  { name: "Backlog", isDone: false },
  { name: "To Do", isDone: false },
  { name: "In Progress", isDone: false },
  { name: "In Review", isDone: false },
  { name: "Done", isDone: true },
] as const;

const SAMPLE_LABELS: Array<{ name: string; color: LabelColor }> = [
  { name: "Design", color: "violet" },
  { name: "Engineering", color: "sky" },
  { name: "Marketing", color: "amber" },
  { name: "Research", color: "sage" },
  { name: "Bug", color: "rose" },
];

const SAMPLE_TASKS: SampleTask[] = [
  {
    title: "Explore offline-first mode",
    description:
      "Sketch how local-first sync could work for tasks and comments without adding conflict fatigue.",
    column: "Backlog",
    priority: "low",
    complexity: "L",
    dueInDays: 21,
    labels: ["Engineering"],
    createdDaysAgo: 12,
    updatedAgo: { unit: "days", value: 9 },
  },
  {
    title: "Research calendar integrations",
    description:
      "Compare Google Calendar, Outlook, and Cron. Focus on two-way due-date sync.",
    column: "Backlog",
    priority: "medium",
    complexity: "M",
    dueInDays: 14,
    labels: ["Research"],
    createdDaysAgo: 11,
    updatedAgo: { unit: "days", value: 8 },
  },
  {
    title: "Audit empty states across the app",
    description:
      "Every empty state should explain what belongs here and offer one clear next action.",
    column: "Backlog",
    priority: "low",
    complexity: "S",
    labels: ["Design"],
    createdDaysAgo: 9,
    updatedAgo: { unit: "days", value: 3 },
  },
  {
    title: "Design pricing page",
    description:
      "Three tiers, annual toggle, and a clear comparison table. Keep the visual language close to the board.",
    column: "To Do",
    priority: "high",
    complexity: "L",
    dueInDays: 4,
    labels: ["Design", "Marketing"],
    subtasks: [
      { title: "Collect copy from Noah", done: true },
      { title: "Explore comparison table layouts" },
      { title: "Mobile pass" },
    ],
    comments: [
      {
        author: "Noah Williams",
        body: "Copy doc is in the shared drive. I tightened the plan names to Studio and Scale.",
        daysAgo: 1,
      },
    ],
    createdDaysAgo: 6,
    updatedAgo: { unit: "hours", value: 16 },
  },
  {
    title: "Write onboarding checklist",
    description:
      "A first-run checklist that gets someone from empty workspace to a useful board in under two minutes.",
    column: "To Do",
    priority: "medium",
    complexity: "M",
    dueInDays: 6,
    labels: ["Marketing"],
    createdDaysAgo: 5,
    updatedAgo: { unit: "hours", value: 30 },
  },
  {
    title: "Set up usage analytics",
    description:
      "Track activation, board creation, and weekly active workspaces. No invasive tracking.",
    column: "To Do",
    priority: "high",
    complexity: "M",
    dueInDays: 3,
    labels: ["Engineering"],
    subtasks: [
      { title: "Pick an event taxonomy" },
      { title: "Add server-side events" },
    ],
    createdDaysAgo: 4,
    updatedAgo: { unit: "hours", value: 26 },
  },
  {
    title: "Build command palette",
    description:
      "One place to jump between boards, find tasks, and create new work. Keyboard-first with fuzzy results.",
    column: "In Progress",
    priority: "urgent",
    complexity: "XL",
    dueInDays: 1,
    labels: ["Engineering", "Design"],
    subtasks: [
      { title: "Dialog shell and focus management", done: true },
      { title: "Debounced search API", done: true },
      { title: "Keyboard navigation" },
      { title: "Polish transitions" },
    ],
    comments: [
      {
        author: "Priya Raman",
        body: "The result rows feel a little tall on mobile. Can we fit four results above the keyboard?",
        daysAgo: 2,
      },
      {
        author: "Maya Chen",
        body: "Yes — dropping the board subtitle on small screens. Will push a build tonight.",
        daysAgo: 1,
      },
    ],
    createdDaysAgo: 5,
    updatedAgo: { unit: "hours", value: 2 },
  },
  {
    title: "Polish mobile board gestures",
    description:
      "Make horizontal board scrolling feel intentional and keep the drag handle reachable one-handed.",
    column: "In Progress",
    priority: "medium",
    complexity: "M",
    dueInDays: 5,
    labels: ["Design"],
    subtasks: [
      { title: "Test on 390px viewport", done: true },
      { title: "Tune column snap points" },
    ],
    createdDaysAgo: 3,
    updatedAgo: { unit: "hours", value: 20 },
  },
  {
    title: "Refine task detail sheet",
    description:
      "Bring priority, due date, and labels above the fold. Comments should feel like a conversation, not a log.",
    column: "In Review",
    priority: "high",
    complexity: "M",
    dueInDays: 2,
    labels: ["Design"],
    subtasks: [
      { title: "Reduce vertical rhythm", done: true },
      { title: "Add inline label creation", done: true },
      { title: "Check keyboard focus order" },
    ],
    comments: [
      {
        author: "Noah Williams",
        body: "Love the tighter metadata. The due-date chip is much easier to scan now.",
        daysAgo: 1,
      },
    ],
    createdDaysAgo: 4,
    updatedAgo: { unit: "hours", value: 9 },
  },
  {
    title: "Accessibility pass on board",
    description:
      "Full keyboard drag-and-drop, visible focus rings, and screen-reader announcements for moves.",
    column: "In Review",
    priority: "high",
    complexity: "L",
    dueInDays: -1,
    labels: ["Bug", "Engineering"],
    subtasks: [
      { title: "Audit focus order", done: true },
      { title: "Keyboard sensor for tasks", done: true },
      { title: "Test with VoiceOver" },
    ],
    comments: [
      {
        author: "Maya Chen",
        body: "This is the last launch blocker. Let's verify the announcement copy before Friday.",
        daysAgo: 1,
      },
    ],
    createdDaysAgo: 6,
    updatedAgo: { unit: "hours", value: 6 },
  },
  {
    title: "Define design tokens",
    description:
      "Warm paper, forest ink, and one accent. Tokens live in CSS variables and map to both themes.",
    column: "Done",
    priority: "none",
    complexity: "S",
    dueInDays: -3,
    labels: ["Design"],
    createdDaysAgo: 12,
    updatedAgo: { unit: "days", value: 3 },
    completedDaysAgo: 3,
  },
  {
    title: "Create database schema",
    description:
      "Normalized boards, columns, tasks, labels, subtasks, and comments with cascading foreign keys.",
    column: "Done",
    priority: "high",
    complexity: "M",
    dueInDays: -4,
    labels: ["Engineering"],
    createdDaysAgo: 13,
    updatedAgo: { unit: "days", value: 4 },
    completedDaysAgo: 4,
  },
  {
    title: "Ship marketing site",
    description:
      "A fast landing page with a live product tour and clear pricing.",
    column: "Done",
    priority: "medium",
    complexity: "L",
    dueInDays: -1,
    labels: ["Marketing"],
    createdDaysAgo: 10,
    updatedAgo: { unit: "days", value: 1 },
    completedDaysAgo: 1,
  },
];

const SAMPLE_FOLDER = { name: "Planning" } as const;

const SAMPLE_WHITEBOARD = {
  name: "Launch roadmap",
  description: "Phases, decisions, and the path from beta to launch.",
} as const;

const SAMPLE_NOTE = {
  name: "Launch plan",
  description: "Working notes, checklists, and decisions for the launch.",
} as const;

const SAMPLE_NOTE_MARKDOWN = `# Launch plan

Working notes for the Sample Project. Keep this page current as the launch comes together.

## Goal

Ship a calm, local-first workspace where tasks, whiteboards, and notes feel like one product: fast to open, keyboard-friendly, and useful offline.

## This week

- [x] Freeze the launch scope
- [x] Finish the command palette
- [ ] Record the product tour
- [ ] Final pricing pass

## Launch checklist

1. Verify offline mode on macOS, Windows, and Linux
2. Write the release notes
3. Schedule the announcement
4. Publish the docs and screenshots

## Timeline

| Milestone | Target | Owner |
| --- | --- | --- |
| Private beta | This week | Maya |
| Release candidate | Next week | Priya |
| Public launch | In two weeks | Noah |

## Decisions

- Kanban is the default space type; whiteboards and notes stay out of the way until you need them.
- The free local workspace embeds images; premium sync stores them in the cloud.

---

Draft the announcement here once the checklist is green.`;

// -- Whiteboard scene ------------------------------------------------------

function sceneCommon(id: string, seed: number): Record<string, unknown> {
  return {
    id,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    seed,
    version: 1,
    versionNonce: seed,
    isDeleted: false,
    boundElements: [],
    updated: 1,
    link: null,
    locked: false,
  };
}

function sceneRectangle(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  backgroundColor: string,
  seed: number,
): Record<string, unknown> {
  return {
    ...sceneCommon(id, seed),
    type: "rectangle",
    x,
    y,
    width,
    height,
    backgroundColor,
    roundness: { type: 3 },
  };
}

function sceneDiamond(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  backgroundColor: string,
  seed: number,
): Record<string, unknown> {
  return {
    ...sceneCommon(id, seed),
    type: "diamond",
    x,
    y,
    width,
    height,
    backgroundColor,
    roundness: null,
  };
}

function sceneText(
  id: string,
  x: number,
  y: number,
  text: string,
  fontSize: number,
  width: number,
  height: number,
  seed: number,
): Record<string, unknown> {
  return {
    ...sceneCommon(id, seed),
    type: "text",
    x,
    y,
    width,
    height,
    roundness: null,
    text,
    fontSize,
    fontFamily: 1,
    textAlign: "left",
    verticalAlign: "top",
    containerId: null,
    originalText: text,
    lineHeight: 1.25,
  };
}

function sceneArrow(
  id: string,
  x: number,
  y: number,
  points: Array<[number, number]>,
  seed: number,
): Record<string, unknown> {
  const start = points[0] ?? [0, 0];
  const end = points[1] ?? start;
  return {
    ...sceneCommon(id, seed),
    type: "arrow",
    x,
    y,
    width: Math.abs(end[0] - start[0]),
    height: Math.abs(end[1] - start[1]),
    roundness: { type: 2 },
    points,
    lastCommittedPoint: null,
    startBinding: null,
    endBinding: null,
    startArrowhead: null,
    endArrowhead: "arrow",
  };
}

/**
 * A small launch-plan diagram: four phase boxes joined by arrows, a review
 * diamond between Beta and Launch, and a sticky note for the go/no-go call.
 * All coordinates are absolute so no bindings are needed.
 */
export function buildLaunchRoadmapScene(): string {
  const elements: Record<string, unknown>[] = [
    sceneText("wb-title", 60, 40, "Launch roadmap", 28, 420, 40, 101),

    sceneRectangle("wb-phase-research", 60, 140, 200, 90, "#e7f5ff", 102),
    sceneText("wb-label-research", 75, 165, "Research", 20, 170, 30, 103),
    sceneRectangle("wb-phase-build", 340, 140, 200, 90, "#d3f9d8", 104),
    sceneText("wb-label-build", 355, 165, "Build", 20, 170, 30, 105),
    sceneRectangle("wb-phase-beta", 620, 140, 200, 90, "#fff9db", 106),
    sceneText("wb-label-beta", 635, 165, "Beta", 20, 170, 30, 107),
    sceneRectangle("wb-phase-launch", 900, 140, 200, 90, "#ffe3e3", 108),
    sceneText("wb-label-launch", 915, 165, "Launch", 20, 170, 30, 109),

    sceneArrow(
      "wb-arrow-research-build",
      260,
      185,
      [
        [0, 0],
        [80, 0],
      ],
      110,
    ),
    sceneArrow(
      "wb-arrow-build-beta",
      540,
      185,
      [
        [0, 0],
        [80, 0],
      ],
      111,
    ),
    sceneArrow(
      "wb-arrow-beta-launch",
      820,
      185,
      [
        [0, 0],
        [80, 0],
      ],
      112,
    ),

    sceneDiamond("wb-review", 675, 350, 220, 120, "#f3f0ff", 113),
    sceneText("wb-label-review", 725, 396, "Needs polish?", 18, 130, 30, 114),
    sceneArrow(
      "wb-arrow-beta-review",
      720,
      230,
      [
        [0, 0],
        [65, 120],
      ],
      115,
    ),
    sceneArrow(
      "wb-arrow-review-launch",
      895,
      230,
      [
        [0, 180],
        [55, 0],
      ],
      116,
    ),
    sceneArrow(
      "wb-arrow-review-iterate",
      440,
      230,
      [
        [235, 180],
        [0, 0],
      ],
      117,
    ),
    sceneText("wb-label-iterate", 535, 345, "iterate", 16, 60, 24, 118),

    sceneRectangle("wb-sticky", 60, 380, 220, 130, "#fff3bf", 119),
    sceneText("wb-sticky-1", 80, 400, "Go / no-go", 18, 180, 26, 120),
    sceneText("wb-sticky-2", 80, 430, "Friday standup", 16, 180, 24, 121),
    sceneText("wb-sticky-3", 80, 458, "Demo before lunch", 16, 180, 24, 122),
  ];

  return JSON.stringify({
    elements,
    appState: {
      viewBackgroundColor: "#ffffff",
      scrollX: 0,
      scrollY: 0,
      zoom: { value: 1 },
    },
    files: {},
  });
}

// -- Row building -----------------------------------------------------------

export interface SampleWorkspaceRows {
  projectRows: Array<typeof projects.$inferInsert>;
  folderRows: Array<typeof folders.$inferInsert>;
  boardRows: Array<typeof boards.$inferInsert>;
  columnRows: Array<typeof columns.$inferInsert>;
  labelRows: Array<typeof labels.$inferInsert>;
  taskRows: Array<typeof tasks.$inferInsert>;
  taskLabelRows: Array<typeof taskLabels.$inferInsert>;
  subtaskRows: Array<typeof subtasks.$inferInsert>;
  commentRows: Array<typeof comments.$inferInsert>;
  whiteboardRows: Array<typeof whiteboards.$inferInsert>;
  noteRows: Array<typeof notes.$inferInsert>;
}

/**
 * Build every row of the sample workspace for one explicit owner. Row ids are
 * fresh UUIDs, so the same workspace can be seeded again in another database
 * without collisions.
 */
export function buildSampleWorkspace(ownerId: string): SampleWorkspaceRows {
  const projectId = randomUUID();
  const folderId = randomUUID();

  const projectRows: Array<typeof projects.$inferInsert> = [
    {
      id: projectId,
      ownerId,
      name: SAMPLE_PROJECT.name,
      description: SAMPLE_PROJECT.description,
      position: 0,
      archived: false,
      createdAt: daysAgo(14),
      updatedAt: daysAgo(14),
    },
  ];

  const folderRows: Array<typeof folders.$inferInsert> = [
    {
      id: folderId,
      ownerId,
      projectId,
      parentId: null,
      name: SAMPLE_FOLDER.name,
      position: 0,
      createdAt: daysAgo(13),
      updatedAt: daysAgo(13),
    },
  ];

  const kanbanBoardId = randomUUID();
  const whiteboardBoardId = randomUUID();
  const noteBoardId = randomUUID();

  const boardRows: Array<typeof boards.$inferInsert> = [
    {
      id: kanbanBoardId,
      ownerId,
      projectId,
      folderId: null,
      type: "kanban",
      name: SAMPLE_BOARD.name,
      description: SAMPLE_BOARD.description,
      position: 0,
      createdAt: daysAgo(14),
      updatedAt: hoursAgo(26),
    },
    {
      id: whiteboardBoardId,
      ownerId,
      projectId,
      folderId,
      type: "whiteboard",
      name: SAMPLE_WHITEBOARD.name,
      description: SAMPLE_WHITEBOARD.description,
      position: 0,
      createdAt: daysAgo(13),
      updatedAt: hoursAgo(4),
    },
    {
      id: noteBoardId,
      ownerId,
      projectId,
      folderId,
      type: "note",
      name: SAMPLE_NOTE.name,
      description: SAMPLE_NOTE.description,
      position: 1,
      createdAt: daysAgo(13),
      updatedAt: hoursAgo(3),
    },
  ];

  const columnIds = new Map<string, string>();
  const columnRows: Array<typeof columns.$inferInsert> = SAMPLE_COLUMNS.map(
    (column, index) => {
      const id = randomUUID();
      columnIds.set(column.name, id);
      return {
        id,
        boardId: kanbanBoardId,
        name: column.name,
        position: index,
        isDone: column.isDone,
        createdAt: daysAgo(14),
        updatedAt: daysAgo(14),
      };
    },
  );

  const labelIds = new Map<string, string>();
  const labelRows: Array<typeof labels.$inferInsert> = SAMPLE_LABELS.map(
    (label, index) => {
      const id = randomUUID();
      labelIds.set(label.name, id);
      return {
        id,
        boardId: kanbanBoardId,
        name: label.name,
        color: label.color,
        createdAt: new Date(daysAgo(14).getTime() + index * 1000),
      };
    },
  );

  const taskRows: Array<typeof tasks.$inferInsert> = [];
  const taskLabelRows: Array<typeof taskLabels.$inferInsert> = [];
  const subtaskRows: Array<typeof subtasks.$inferInsert> = [];
  const commentRows: Array<typeof comments.$inferInsert> = [];

  const tasksByColumn = new Map<string, number>();
  for (const task of SAMPLE_TASKS) {
    const columnId = columnIds.get(task.column);
    if (!columnId) throw new Error(`Unknown column: ${task.column}`);
    const position = tasksByColumn.get(task.column) ?? 0;
    tasksByColumn.set(task.column, position + 1);

    const taskId = randomUUID();
    const column = SAMPLE_COLUMNS.find((item) => item.name === task.column);
    const isDone = column?.isDone ?? false;
    const createdAt = daysAgo(task.createdDaysAgo);
    const completedAt = isDone ? daysAgo(task.completedDaysAgo ?? 1) : null;
    const updatedAt =
      task.updatedAgo.unit === "days"
        ? daysAgo(task.updatedAgo.value)
        : hoursAgo(task.updatedAgo.value);

    taskRows.push({
      id: taskId,
      boardId: kanbanBoardId,
      columnId,
      title: task.title,
      description: task.description ?? null,
      priority: task.priority,
      complexity: task.complexity,
      dueDate:
        task.dueInDays === undefined ? null : isoDateFromNow(task.dueInDays),
      position,
      completedAt,
      createdAt,
      updatedAt,
    });

    for (const labelName of task.labels ?? []) {
      const labelId = labelIds.get(labelName);
      if (labelId) taskLabelRows.push({ taskId, labelId });
    }

    (task.subtasks ?? []).forEach((subtask, subtaskIndex) => {
      subtaskRows.push({
        id: randomUUID(),
        taskId,
        title: subtask.title,
        completed: subtask.done ?? false,
        position: subtaskIndex,
        createdAt,
      });
    });

    (task.comments ?? []).forEach((comment) => {
      commentRows.push({
        id: randomUUID(),
        taskId,
        author: comment.author,
        body: comment.body,
        createdAt: daysAgo(comment.daysAgo),
      });
    });
  }

  const whiteboardRows: Array<typeof whiteboards.$inferInsert> = [
    {
      boardId: whiteboardBoardId,
      scene: buildLaunchRoadmapScene(),
      updatedAt: hoursAgo(4),
    },
  ];

  const noteRows: Array<typeof notes.$inferInsert> = [
    {
      boardId: noteBoardId,
      document: JSON.stringify(
        noteMarkdownToBlocks(SAMPLE_NOTE_MARKDOWN, {
          createId: () => randomUUID(),
        }),
      ),
      format: "rich",
      updatedAt: hoursAgo(3),
    },
  ];

  return {
    projectRows,
    folderRows,
    boardRows,
    columnRows,
    labelRows,
    taskRows,
    taskLabelRows,
    subtaskRows,
    commentRows,
    whiteboardRows,
    noteRows,
  };
}
