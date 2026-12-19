import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";

import type { AppDatabase } from "@/db";

import {
  boards,
  columns,
  comments,
  folders,
  labels,
  notes,
  projects,
  subtasks,
  tasks,
  whiteboards,
  workspaceMeta,
} from "@/db/schema";
import { addDaysIso, todayIso } from "@/lib/dates";
import { collectNoteHeadings, parseNoteDocument } from "@/lib/note-document";
import { createProject } from "@/lib/server/projects";
import {
  ensureSampleWorkspace,
  isSampleSeeded,
  isSampleSeedingEnabled,
  SAMPLE_MARKER_KEY,
  workspaceHasContent,
} from "@/lib/server/sample";
import { getDashboardData } from "@/lib/server/stats";
import { parseSceneDocument } from "@/lib/whiteboard-scene";
import {
  createTestDatabase,
  createTestUser,
  type TestDatabase,
} from "./helpers/test-db";

const OWNER_ID = "sample-owner";

async function count(table: SQLiteTable, database: AppDatabase) {
  const rows = await database.select().from(table);
  return rows.length;
}

describe("sample workspace seeding", () => {
  let test: TestDatabase;

  beforeEach(async () => {
    test = await createTestDatabase();
    // The real flow calls getLocalUser(), which creates the owner row that
    // the sample rows reference.
    await createTestUser(test.db, { id: OWNER_ID });
  });

  afterEach(async () => {
    await test.close();
  });

  it("seeds a complete sample workspace into a fresh database", async () => {
    const seeded = await ensureSampleWorkspace(OWNER_ID, test.db);
    expect(seeded).toBe(true);

    expect(await count(projects, test.db)).toBe(1);
    expect(await count(folders, test.db)).toBe(1);
    expect(await count(boards, test.db)).toBe(3);
    expect(await count(columns, test.db)).toBe(5);
    expect(await count(labels, test.db)).toBe(5);
    expect(await count(tasks, test.db)).toBe(13);
    expect(await count(subtasks, test.db)).toBeGreaterThan(0);
    expect(await count(comments, test.db)).toBeGreaterThan(0);
    expect(await count(whiteboards, test.db)).toBe(1);
    expect(await count(notes, test.db)).toBe(1);
    expect(await count(workspaceMeta, test.db)).toBe(1);

    const boardTypes = new Set(
      (await test.db.select().from(boards)).map((board) => board.type),
    );
    expect(boardTypes).toEqual(new Set(["kanban", "whiteboard", "note"]));

    const [folder] = await test.db.select().from(folders);
    expect(folder?.parentId).toBeNull();
  });

  it("powers the overview dashboard with realistic metrics", async () => {
    await ensureSampleWorkspace(OWNER_ID, test.db);

    const dashboard = await getDashboardData(OWNER_ID, test.db);
    expect(dashboard.totals.projects).toBe(1);
    expect(dashboard.totals.tasks).toBe(13);
    expect(dashboard.totals.done).toBe(3);
    expect(dashboard.totals.overdue).toBeGreaterThanOrEqual(1);
    expect(dashboard.totals.completedLast7Days).toBeGreaterThanOrEqual(3);
    expect(dashboard.totals.whiteboards).toBe(1);
    expect(dashboard.totals.notes).toBe(1);
    expect(dashboard.totals.unestimatedTasks).toBe(0);
    // Due dates are spread across the next weeks, so upcoming is populated.
    expect(dashboard.upcoming.length).toBeGreaterThan(0);
    // Staggered timestamps keep the activity feed non-empty.
    expect(dashboard.activity.length).toBeGreaterThan(0);
    expect(dashboard.priorityCounts.urgent).toBeGreaterThan(0);
  });

  it("writes a well-formed rich note and whiteboard scene", async () => {
    await ensureSampleWorkspace(OWNER_ID, test.db);

    const noteRows = await test.db.select().from(notes);
    expect(noteRows).toHaveLength(1);
    expect(noteRows[0]?.format).toBe("rich");
    const blocks = parseNoteDocument(noteRows[0]?.document ?? "");
    expect(blocks).not.toBeNull();
    const headings = collectNoteHeadings(noteRows[0]?.document);
    expect(headings.length).toBeGreaterThanOrEqual(4);
    const types = new Set(blocks?.map((block) => block.type));
    expect(types.has("heading")).toBe(true);
    expect(types.has("checkListItem")).toBe(true);
    expect(types.has("table")).toBe(true);

    const sceneRows = await test.db.select().from(whiteboards);
    expect(sceneRows).toHaveLength(1);
    const scene = parseSceneDocument(sceneRows[0]?.scene ?? "{}");
    expect(scene).not.toBeNull();
    const elements = scene?.root.elements;
    expect(Array.isArray(elements)).toBe(true);
    const elementTypes = new Set(
      (elements as Array<{ type?: string }>).map((element) => element.type),
    );
    expect(elementTypes.has("rectangle")).toBe(true);
    expect(elementTypes.has("diamond")).toBe(true);
    expect(elementTypes.has("arrow")).toBe(true);
    expect(elementTypes.has("text")).toBe(true);
  });

  it("writes local-calendar due dates relative to today", async () => {
    await ensureSampleWorkspace(OWNER_ID, test.db);

    const rows = await test.db.select().from(tasks);
    const dueByTitle = new Map(rows.map((row) => [row.title, row.dueDate]));
    const today = todayIso();

    expect(dueByTitle.get("Explore offline-first mode")).toBe(
      addDaysIso(today, 21),
    );
    expect(dueByTitle.get("Build command palette")).toBe(addDaysIso(today, 1));
    expect(dueByTitle.get("Accessibility pass on board")).toBe(
      addDaysIso(today, -1),
    );
    expect(dueByTitle.get("Ship marketing site")).toBe(addDaysIso(today, -1));
  });

  it("keeps the Needs polish arrow outside the review diamond and label", async () => {
    await ensureSampleWorkspace(OWNER_ID, test.db);

    const [sceneRow] = await test.db.select().from(whiteboards);
    const elements = (parseSceneDocument(sceneRow?.scene ?? "{}")?.root
      .elements ?? []) as Array<{
      id: string;
      type: string;
      x: number;
      y: number;
      width: number;
      height: number;
      points?: Array<[number, number]>;
    }>;
    const byId = new Map(elements.map((element) => [element.id, element]));

    const diamond = byId.get("wb-review");
    expect(diamond).toMatchObject({ x: 675, y: 350, width: 220, height: 120 });

    const label = byId.get("wb-label-review");
    expect(label).toBeDefined();
    if (!diamond || !label) return;
    const cx = diamond.x + diamond.width / 2;
    const cy = diamond.y + diamond.height / 2;
    const corners: Array<[number, number]> = [
      [label.x, label.y],
      [label.x + label.width, label.y],
      [label.x, label.y + label.height],
      [label.x + label.width, label.y + label.height],
    ];
    for (const [x, y] of corners) {
      const distance =
        Math.abs(x - cx) / (diamond.width / 2) +
        Math.abs(y - cy) / (diamond.height / 2);
      expect(distance).toBeLessThanOrEqual(1);
    }

    const endpoints = (id: string) => {
      const arrow = byId.get(id);
      expect(arrow?.points).toHaveLength(2);
      if (!arrow?.points) return null;
      const [startPoint, endPoint] = arrow.points;
      if (!startPoint || !endPoint) return null;
      return {
        start: {
          x: arrow.x + startPoint[0],
          y: arrow.y + startPoint[1],
        },
        end: {
          x: arrow.x + endPoint[0],
          y: arrow.y + endPoint[1],
        },
      };
    };

    expect(endpoints("wb-arrow-beta-review")).toEqual({
      start: { x: 720, y: 230 },
      end: { x: 785, y: 350 },
    });
    expect(endpoints("wb-arrow-review-launch")).toEqual({
      start: { x: 895, y: 410 },
      end: { x: 950, y: 230 },
    });
    expect(endpoints("wb-arrow-review-iterate")).toEqual({
      start: { x: 675, y: 410 },
      end: { x: 440, y: 230 },
    });
  });

  it("is idempotent and never seeds twice", async () => {
    expect(await ensureSampleWorkspace(OWNER_ID, test.db)).toBe(true);
    expect(await isSampleSeeded(test.db)).toBe(true);

    const before = await count(projects, test.db);
    expect(await ensureSampleWorkspace(OWNER_ID, test.db)).toBe(false);
    expect(await count(projects, test.db)).toBe(before);
  });

  it("skips workspaces that already have content", async () => {
    await createProject({ name: "Real work" }, OWNER_ID, test.db);
    expect(await workspaceHasContent(OWNER_ID, test.db)).toBe(true);

    expect(await ensureSampleWorkspace(OWNER_ID, test.db)).toBe(false);
    expect(await count(projects, test.db)).toBe(1);
    expect(await count(boards, test.db)).toBe(0);
    expect(await isSampleSeeded(test.db)).toBe(false);
  });

  it("never re-seeds after the sample has been deleted", async () => {
    await ensureSampleWorkspace(OWNER_ID, test.db);
    await test.db.delete(boards);
    await test.db.delete(folders);
    await test.db.delete(projects);

    expect(await workspaceHasContent(OWNER_ID, test.db)).toBe(false);
    expect(await ensureSampleWorkspace(OWNER_ID, test.db)).toBe(false);
    expect(await count(projects, test.db)).toBe(0);
  });

  it("records the marker in the same state as the rows", async () => {
    await ensureSampleWorkspace(OWNER_ID, test.db);
    const [marker] = await test.db
      .select()
      .from(workspaceMeta)
      .where(eq(workspaceMeta.key, SAMPLE_MARKER_KEY));
    expect(marker?.value).toBeTruthy();
  });
});

describe("sample seeding environment gate", () => {
  it("is enabled for the plain local workspace", () => {
    expect(isSampleSeedingEnabled({})).toBe(true);
    expect(
      isSampleSeedingEnabled({ MASAR_SYNC_SCOPE: undefined }),
    ).toBe(true);
  });

  it("is disabled for premium sync mirrors", () => {
    expect(
      isSampleSeedingEnabled({ MASAR_SYNC_SCOPE: "remote-user-1" }),
    ).toBe(false);
  });

  it("is disabled when the harness opts out", () => {
    expect(isSampleSeedingEnabled({ MASAR_NO_SAMPLE_SEED: "1" })).toBe(false);
  });
});
