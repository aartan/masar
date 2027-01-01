import { serve } from "@hono/node-server";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { createLocalApp } from "@/server/app";
import { boards, projectMemberships, tasks } from "@/db/schema";
import { getClient, getDatabaseBundle, getDb } from "@/db";
import { SyncEngine } from "../desktop/src/premium/sync-engine";
import { PremiumApiError, type PremiumApiClient } from "../desktop/src/premium/client";
import type { SyncStatus } from "@/lib/premium-types";
import { createBoard, getBoardDetail, updateBoard } from "@/lib/server/boards";
import { createComment, listComments, updateComment } from "@/lib/server/comments";
import { createProject } from "@/lib/server/projects";
import { createTask, updateTask } from "@/lib/server/tasks";
import { saveWhiteboardScene } from "@/lib/server/whiteboards";
import { saveNoteContent, saveNoteDocument } from "@/lib/server/notes";
import { keepLocalConflict, listSyncConflicts } from "@/sync/conflicts";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

/**
 * End-to-end sync lifecycle across two simulated machines. The real
 * SyncEngine, the real local API routes and the real SQLite sync machinery run
 * against an in-memory stand-in for the Premium Sync API.
 */

interface RemoteRow {
  entityType: string;
  entityId: string;
  deleted: boolean;
  data: Record<string, unknown>;
  updatedAt: string;
  revision: number;
  lastClientId: string | null;
  lastClientSequence: number | null;
}

function comparableData(data: Record<string, unknown>): Record<string, unknown> {
  if (!("updated_at" in data)) return data;
  const { updated_at: _ignored, ...rest } = data;
  return rest;
}

/**
 * Deterministic JSON for the identical-retry check, mirroring the real
 * server's `stableStringify` in masar-api/src/sync/changes.ts.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

interface FakeConflict {
  id: string;
  entityType: string;
  entityId: string;
  clientId: string | null;
  incomingUpdatedAt: string;
  winningUpdatedAt: string;
  incomingDeleted: boolean;
  winningDeleted: boolean;
  incomingData: Record<string, unknown>;
  winningData: Record<string, unknown>;
  revision: number;
  createdAt: string;
  resolvedAt: string | null;
  resolution: "cloud" | "local" | null;
}

/** Minimal per-user replica of the Premium Sync API sync semantics. */
class FakeSyncApi {
  readonly workspaces = new Map<string, Map<string, RemoteRow>>();
  private revisions = new Map<string, number>();
  private conflictRows = new Map<string, Map<string, FakeConflict>>();
  private conflictSeq = 0;
  /** The server owns time: accepted snapshots are stamped with this clock. */
  private serverClock = Date.now();
  failNextPull = false;
  /** Commit the next push, then simulate a lost response. */
  loseNextPushResponse = false;
  private pushGate: Promise<void> | null = null;
  private pullGate: Promise<void> | null = null;
  private pushStartedResolvers: Array<() => void> = [];
  private pushInFlight = false;
  private pullStartedResolvers: Array<() => void> = [];
  private pullInFlight = false;

  /** Holds the next push open until the returned function is called. */
  holdNextPush(): () => void {
    let release!: () => void;
    this.pushGate = new Promise((resolve) => (release = resolve));
    return release;
  }

  /** Holds the next pull open until the returned function is called. */
  holdNextPull(): () => void {
    let release!: () => void;
    this.pullGate = new Promise((resolve) => (release = resolve));
    return release;
  }

  reset(): void {
    this.failNextPull = false;
    this.loseNextPushResponse = false;
    this.pushGate = null;
    this.pullGate = null;
  }

  /** Simulate the server losing its history, e.g. a restore from backup. */
  resetWorkspace(userId: string): void {
    this.workspaces.delete(userId);
    this.revisions.delete(userId);
  }

  waitForPushStart(): Promise<void> {
    if (this.pushInFlight) return Promise.resolve();
    return new Promise((resolve) => this.pushStartedResolvers.push(resolve));
  }

  waitForPullStart(): Promise<void> {
    if (this.pullInFlight) return Promise.resolve();
    return new Promise((resolve) => this.pullStartedResolvers.push(resolve));
  }

  private rowsFor(userId: string): Map<string, RemoteRow> {
    let rows = this.workspaces.get(userId);
    if (!rows) {
      rows = new Map();
      this.workspaces.set(userId, rows);
    }
    return rows;
  }

  private conflictsFor(userId: string): Map<string, FakeConflict> {
    let rows = this.conflictRows.get(userId);
    if (!rows) {
      rows = new Map();
      this.conflictRows.set(userId, rows);
    }
    return rows;
  }

  async getConflict(userId: string, id: string) {
    const conflict = this.conflictsFor(userId).get(id);
    if (!conflict) throw new Error("Conflict not found.");
    const current = this.rowsFor(userId).get(`${conflict.entityType}:${conflict.entityId}`);
    return {
      conflict,
      current: current ?? null,
    };
  }

  async resolveConflict(userId: string, id: string, resolution: "cloud" | "local") {
    const conflict = this.conflictsFor(userId).get(id);
    if (!conflict) throw new Error("Conflict not found.");
    conflict.resolvedAt = new Date().toISOString();
    conflict.resolution = resolution;
    const current = this.rowsFor(userId).get(`${conflict.entityType}:${conflict.entityId}`);
    return { conflict, current: current ?? null };
  }

  /** Simulate a change pushed by another device. */
  simulateRemoteEdit(
    userId: string,
    entityType: string,
    entityId: string,
    data: Record<string, unknown>,
  ): RemoteRow {
    const revision = (this.revisions.get(userId) ?? 0) + 1;
    this.revisions.set(userId, revision);
    const row: RemoteRow = {
      entityType,
      entityId,
      deleted: false,
      data,
      updatedAt: new Date().toISOString(),
      revision,
      lastClientId: "remote-device",
      lastClientSequence: null,
    };
    this.rowsFor(userId).set(`${entityType}:${entityId}`, row);
    return row;
  }

  async push(
    userId: string,
    changes: Array<{
      entityType: string;
      entityId: string;
      deleted: boolean;
      data: Record<string, unknown>;
      updatedAt: string;
      baseRevision?: number | null;
      clientSequence?: number | null;
    }>,
    clientId: string | null = null,
  ) {
    this.pushInFlight = true;
    const gate = this.pushGate;
    if (gate) {
      this.pushGate = null;
      for (const resolve of this.pushStartedResolvers.splice(0)) resolve();
      await gate;
    }
    try {
      const rows = this.rowsFor(userId);
      let revision = this.revisions.get(userId) ?? 0;
      let accepted = 0;
      let ignored = 0;
      let rejected = 0;
      const acceptedChanges: Array<{
        entityType: string;
        entityId: string;
        revision: number;
      }> = [];
      const resolvedChanges: Array<{
        entityType: string;
        entityId: string;
        revision: number;
        status: "accepted" | "ignored";
      }> = [];
      const conflicts: Array<{
        id: string;
        entityType: string;
        entityId: string;
        winningUpdatedAt: string;
      }> = [];
      for (const change of changes) {
        const key = `${change.entityType}:${change.entityId}`;
        const existing = rows.get(key);

        // Faithful reproduction of masar-api decideChange: same-device
        // continuation is proven by a higher outbox sequence; otherwise
        // causality is proven only by baseRevision, never by timestamps.
        // Whiteboards converge last-write-wins across devices.
        let decision: "apply" | "ignore" | "conflict";
        const sameClient =
          clientId != null && existing?.lastClientId === clientId && change.clientSequence != null;
        if (!existing) {
          decision = "apply";
        } else if (
          existing.deleted === change.deleted &&
          stableStringify(comparableData(existing.data ?? {})) ===
            stableStringify(comparableData(change.data ?? {}))
        ) {
          decision = "ignore";
        } else if (sameClient) {
          decision =
            existing.lastClientSequence == null ||
            change.clientSequence! > existing.lastClientSequence
              ? "apply"
              : "ignore";
        } else if (change.entityType === "whiteboard") {
          decision = "apply";
        } else {
          const base = change.baseRevision;
          if (base === null || base === undefined) decision = "conflict";
          else if (base === -1) decision = "apply";
          else if (base === existing.revision) decision = "apply";
          else decision = "conflict";
        }

        if (decision === "ignore") {
          ignored += 1;
          if (existing) {
            resolvedChanges.push({
              entityType: change.entityType,
              entityId: change.entityId,
              revision: existing.revision,
              status: "ignored",
            });
            if (
              sameClient &&
              (existing.lastClientSequence == null ||
                change.clientSequence! > existing.lastClientSequence)
            ) {
              existing.lastClientSequence = change.clientSequence!;
            }
          }
          continue;
        }
        if (decision === "conflict") {
          rejected += 1;
          const conflictKey = `${change.entityType}:${change.entityId}`;
          const existingConflict = [...this.conflictsFor(userId).values()].find(
            (row) => !row.resolvedAt && `${row.entityType}:${row.entityId}` === conflictKey,
          );
          const conflict: FakeConflict = existingConflict ?? {
            id: `conflict-${++this.conflictSeq}`,
            entityType: change.entityType,
            entityId: change.entityId,
            clientId: null,
            incomingUpdatedAt: change.updatedAt,
            winningUpdatedAt: existing?.updatedAt ?? change.updatedAt,
            incomingDeleted: change.deleted,
            winningDeleted: existing?.deleted ?? false,
            incomingData: change.data ?? {},
            winningData: existing?.data ?? {},
            revision: existing?.revision ?? 0,
            createdAt: new Date().toISOString(),
            resolvedAt: null,
            resolution: null,
          };
          conflict.incomingUpdatedAt = change.updatedAt;
          conflict.incomingDeleted = change.deleted;
          conflict.incomingData = change.data ?? {};
          conflict.winningUpdatedAt = existing?.updatedAt ?? change.updatedAt;
          conflict.winningDeleted = existing?.deleted ?? false;
          conflict.winningData = existing?.data ?? {};
          conflict.revision = existing?.revision ?? 0;
          this.conflictsFor(userId).set(conflict.id, conflict);
          conflicts.push({
            id: conflict.id,
            entityType: change.entityType,
            entityId: change.entityId,
            winningUpdatedAt: conflict.winningUpdatedAt,
          });
          continue;
        }
        revision += 1;
        this.serverClock = Math.max(Date.now(), this.serverClock + 1);
        const stampedData =
          !change.deleted && change.data && "updated_at" in change.data
            ? { ...change.data, updated_at: this.serverClock }
            : change.data;
        rows.set(key, {
          entityType: change.entityType,
          entityId: change.entityId,
          deleted: change.deleted,
          data: stampedData,
          updatedAt: new Date(this.serverClock).toISOString(),
          revision,
          lastClientId: clientId,
          lastClientSequence: change.clientSequence ?? null,
        });
        accepted += 1;
        acceptedChanges.push({
          entityType: change.entityType,
          entityId: change.entityId,
          revision,
        });
        resolvedChanges.push({
          entityType: change.entityType,
          entityId: change.entityId,
          revision,
          status: "accepted",
        });
      }
      this.revisions.set(userId, revision);
      const result = {
        revision,
        accepted,
        ignored,
        rejected,
        acceptedChanges,
        resolvedChanges,
        conflicts,
      };
      if (this.loseNextPushResponse) {
        this.loseNextPushResponse = false;
        throw new Error("simulated timeout after the server committed");
      }
      return result;
    } finally {
      this.pushInFlight = false;
    }
  }

  async pull(userId: string, since: number, limit = 500) {
    this.pullInFlight = true;
    const gate = this.pullGate;
    if (gate) {
      this.pullGate = null;
      for (const resolve of this.pullStartedResolvers.splice(0)) resolve();
      await gate;
    }
    try {
      if (this.failNextPull) {
        this.failNextPull = false;
        throw new Error("simulated pull failure");
      }
      const revision = this.revisions.get(userId) ?? 0;
      const rows = [...this.rowsFor(userId).values()]
        .filter((row) => row.revision > since)
        .sort((a, b) => a.revision - b.revision);
      const page = rows.slice(0, limit);
      return {
        workspaceRevision: revision,
        nextRevision: page.length > 0 ? page[page.length - 1]!.revision : since,
        hasMore: rows.length > limit,
        changes: page,
      };
    } finally {
      this.pullInFlight = false;
    }
  }

  entityCount(userId: string): number {
    return this.rowsFor(userId).size;
  }

  entity(userId: string, entityType: string, entityId: string): RemoteRow | undefined {
    return this.rowsFor(userId).get(`${entityType}:${entityId}`);
  }

  conflictCount(userId: string): number {
    return [...this.conflictsFor(userId).values()].filter((row) => !row.resolvedAt).length;
  }
}

const remote = new FakeSyncApi();

function testUser(id: string) {
  return { id, name: id, email: `${id}@example.test` };
}

function clientFor(user: { id: string; name: string; email: string }) {
  return {
    async me() {
      return { user };
    },
    async entitlement() {
      return {
        entitlement: {
          entitled: true,
          reason: "active" as const,
          status: "active",
          currentPeriodEnd: null,
          trialEnd: null,
          cancelAtPeriodEnd: false,
        },
        subscription: null,
        billingConfigured: false,
      };
    },
    async pushChanges(
      changes: Array<{
        entityType: string;
        entityId: string;
        deleted: boolean;
        data: Record<string, unknown>;
        updatedAt: string;
        baseRevision?: number | null;
        clientSequence?: number | null;
      }>,
      _idempotencyKey?: string,
      deviceId?: string,
    ) {
      return remote.push(user.id, changes, deviceId ?? null);
    },
    async pullChanges(since: number, limit?: number) {
      return remote.pull(user.id, since, limit ?? 500);
    },
    async conflict(id: string) {
      return remote.getConflict(user.id, id);
    },
    async resolveConflict(id: string, resolution: "cloud" | "local") {
      return remote.resolveConflict(user.id, id, resolution);
    },
  };
}

/** The routes read the database through a process-global handle. */
async function activateDatabase(url: string): Promise<void> {
  const previous = getDatabaseBundle().client;
  (globalThis as unknown as { __masarDatabase?: unknown }).__masarDatabase = undefined;
  process.env.DATABASE_URL = url;
  try {
    previous.close();
  } catch {
    /* already closed */
  }
}

function startLocalApi(scope: string): Promise<{ url: string; close(): void }> {
  // The routes read the scope from the process environment per request, just
  // like the forked server process does in the packaged app.
  process.env.MASAR_SYNC_SCOPE = scope;
  const app = createLocalApp();
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, (info) => {
      resolve({
        url: `http://127.0.0.1:${info.port}`,
        close: () => {
          server.close();
          delete process.env.MASAR_SYNC_SCOPE;
        },
      });
    });
    server.on("error", reject);
  });
}

/** Runs `operation` against `db` with the local API serving `userId`'s mirror. */
async function withApi<T>(
  db: TestDatabase,
  userId: string,
  operation: (origin: string) => Promise<T>,
): Promise<T> {
  await activateDatabase(db.url);
  const api = await startLocalApi(userId);
  try {
    return await operation(api.url);
  } finally {
    api.close();
  }
}

function engineFor(
  client: object,
  origin: string,
  overrides: Partial<ConstructorParameters<typeof SyncEngine>[0]> = {},
): SyncEngine {
  return new SyncEngine({
    getClient: () => client as PremiumApiClient,
    getEntitlement: () => (client as PremiumApiClient).entitlement(),
    getLocalOrigin: () => origin,
    isOnline: () => true,
    log: () => undefined,
    onStatus: () => undefined,
    onUnauthorized: () => undefined,
    ...overrides,
  });
}

const LOCAL_USER_STUB = `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
  VALUES ('local-user', 'Local workspace', 'local@masar.app', 1, 1700000000000, 1700000000000)`;

const databases: TestDatabase[] = [];

async function freshDatabase(): Promise<TestDatabase> {
  const db = await createTestDatabase();
  await db.client.execute(LOCAL_USER_STUB);
  databases.push(db);
  return db;
}

const originalDatabaseUrl = process.env.DATABASE_URL;

afterEach(() => {
  remote.reset();
});

afterAll(async () => {
  try {
    getDatabaseBundle().client.close();
  } catch {
    /* already closed */
  }
  (globalThis as unknown as { __masarDatabase?: unknown }).__masarDatabase = undefined;
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  for (const db of databases) await db.close();
});

async function boardNames(db: TestDatabase): Promise<string[]> {
  const rows = await db.db.select().from(boards).orderBy(boards.position);
  return rows.map((row) => row.name);
}

function remoteNames(userId: string, entityType: "board" | "task"): string[] {
  return [...(remote.workspaces.get(userId)?.values() ?? [])]
    .filter((row) => row.entityType === entityType && !row.deleted)
    .map((row) => String(row.data[entityType === "board" ? "name" : "title"]))
    .sort();
}

async function pendingChanges(origin: string): Promise<number> {
  const state = await fetch(`${origin}/api/sync/state`).then((r) => r.json());
  return state.state.pendingChanges;
}

describe("cross-device premium sync lifecycle", () => {
  it("syncs a new account's work to a second machine with its own local workspace", async () => {
    const user = testUser("user-two-machines");
    const client = clientFor(user);
    const mirrorA = await freshDatabase();
    const mirrorB = await freshDatabase();
    const localB = await freshDatabase();

    await withApi(mirrorA, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      await engine.syncNow("startup");
      await createBoard({ name: "Roadmap" }, "local-user", getDb());
      await engine.syncNow("local-change");
    });
    expect(remoteNames(user.id, "board")).toEqual(["Roadmap"]);

    await activateDatabase(localB.url);
    await createBoard({ name: "Private local board" }, "local-user", getDb());

    // Signing in on machine B must not upload its local workspace.
    await withApi(mirrorB, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      await engine.syncNow("startup");
      expect(await boardNames(mirrorB)).toEqual(["Roadmap"]);
      expect(remoteNames(user.id, "board")).toEqual(["Roadmap"]);

      const [roadmap] = await getDb().select().from(boards);
      await updateBoard(roadmap!.id, { name: "Roadmap 2026" }, "local-user", getDb());
      await engine.syncNow("local-change");
    });

    await withApi(mirrorA, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("startup");
      expect(await boardNames(mirrorA)).toEqual(["Roadmap 2026"]);
    });

    expect(await boardNames(localB)).toEqual(["Private local board"]);
  });

  it("syncs the remember-viewport board setting across devices", async () => {
    const user = testUser("user-remember-viewport");
    const client = clientFor(user);
    const mirrorA = await freshDatabase();
    const mirrorB = await freshDatabase();

    await withApi(mirrorA, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      await engine.syncNow("startup");
      const board = await createBoard({ name: "Viewport board" }, "local-user", getDb());
      await updateBoard(board.id, { rememberViewport: true }, "local-user", getDb());
      await engine.syncNow("local-change");
    });

    await withApi(mirrorB, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("startup");
      const [row] = await getDb().select().from(boards);
      expect(row?.rememberViewport).toBe(true);
    });
  });

  it("keeps comment edited status independent of server-stamped updated_at across devices", async () => {
    const user = testUser("user-comment-edited");
    const client = clientFor(user);
    const mirrorA = await freshDatabase();
    const mirrorB = await freshDatabase();
    let taskId = "";
    let commentId = "";

    await withApi(mirrorA, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      await engine.syncNow("startup");
      const board = await createBoard({ name: "Discussion" }, "local-user", getDb());
      const { columns } = await getBoardDetail(board.id, "local-user", getDb());
      const task = await createTask(
        board.id,
        { columnId: columns[0]!.id, title: "Conversation" },
        "local-user",
        getDb(),
      );
      taskId = task.id;
      const created = await createComment(
        { taskId },
        { body: "Original comment" },
        "local-user",
        getDb(),
      );
      commentId = created.id;
      expect(created.edited).toBe(false);

      await engine.syncNow("local-change");
      const [afterSync] = await listComments(taskId, "local-user", getDb());
      expect(afterSync?.edited).toBe(false);
    });

    // The API stamps every accepted snapshot with its own clock, later than
    // the client-created comment.
    const stored = remote.entity(user.id, "comment", commentId);
    expect(Number(stored?.data.updated_at)).toBeGreaterThan(Number(stored?.data.created_at));

    await withApi(mirrorB, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("startup");
      const [pulled] = await listComments(taskId, "local-user", getDb());
      expect(pulled?.body).toBe("Original comment");
      expect(pulled?.edited).toBe(false);
    });

    await withApi(mirrorA, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      const updated = await updateComment(
        commentId,
        { body: "Revised comment" },
        "local-user",
        getDb(),
      );
      expect(updated.edited).toBe(true);
      await engine.syncNow("local-change");
      const [afterSync] = await listComments(taskId, "local-user", getDb());
      expect(afterSync?.edited).toBe(true);
    });

    await withApi(mirrorB, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("pull");
      const [pulled] = await listComments(taskId, "local-user", getDb());
      expect(pulled?.body).toBe("Revised comment");
      expect(pulled?.edited).toBe(true);
    });
  });

  it("keeps different accounts' cloud workspaces isolated on the same machine", async () => {
    const alice = testUser("user-isolation-alice");
    const bob = testUser("user-isolation-bob");
    const aliceMirror = await freshDatabase();
    const bobMirror = await freshDatabase();

    await withApi(aliceMirror, alice.id, async (origin) => {
      const engine = engineFor(clientFor(alice), origin);
      await engine.syncNow("startup");
      await createBoard({ name: "Alice board" }, "local-user", getDb());
      await engine.syncNow("local-change");
    });

    await withApi(bobMirror, bob.id, async (origin) => {
      await engineFor(clientFor(bob), origin).syncNow("startup");
    });

    expect(await boardNames(bobMirror)).toEqual([]);
    expect(remote.entityCount(bob.id)).toBe(0);
    expect(remoteNames(alice.id, "board")).toEqual(["Alice board"]);
    expect(await boardNames(aliceMirror)).toEqual(["Alice board"]);
  });

  it("imports the local workspace explicitly and idempotently", async () => {
    const user = testUser("user-import");
    const client = clientFor(user);
    const local = await freshDatabase();
    const mirror = await freshDatabase();

    await activateDatabase(local.url);
    const localBoard = await createBoard({ name: "Private local board" }, "local-user", getDb());
    const { columns } = await getBoardDetail(localBoard.id, "local-user", getDb());
    await createTask(
      localBoard.id,
      { columnId: columns[0]!.id, title: "Local task" },
      "local-user",
      getDb(),
    );

    process.env.MASAR_LOCAL_DB_URL = local.url;
    try {
      await withApi(mirror, user.id, async (origin) => {
        const engine = engineFor(client, origin);
        await engine.syncNow("startup");
        await createBoard({ name: "Cloud board" }, "local-user", getDb());
        await engine.syncNow("local-change");

        for (let attempt = 0; attempt < 2; attempt += 1) {
          const response = await fetch(`${origin}/api/sync/import-local`, {
            method: "POST",
          });
          expect(response.status).toBe(201);
          await engine.syncNow("import");
        }
      });
    } finally {
      delete process.env.MASAR_LOCAL_DB_URL;
    }

    const expectedBoards = ["Cloud board", "Private local board"];
    expect((await boardNames(mirror)).sort()).toEqual(expectedBoards);
    expect(remoteNames(user.id, "board")).toEqual(expectedBoards);
    expect(remoteNames(user.id, "task")).toEqual(["Local task"]);

    // Import only copies: the local workspace keeps its own content.
    await activateDatabase(local.url);
    expect(await boardNames(local)).toEqual(["Private local board"]);
    const detail = await getBoardDetail(localBoard.id, "local-user", getDb());
    expect(detail.tasks.map((task) => task.title)).toEqual(["Local task"]);
  });

  it("re-syncs repeated edits to the same entity without dropping any (revision regression)", async () => {
    const user = testUser("user-rev");
    const mirror = await freshDatabase();

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(clientFor(user), origin);
      await engine.syncNow("startup");
      const board = await createBoard({ name: "Rev 0" }, "local-user", getDb());
      await engine.syncNow("local-change");

      // Each edit must carry the base revision the previous push was accepted
      // at; otherwise the server rejects it and keeps "Rev 0".
      for (let i = 1; i <= 3; i += 1) {
        await updateBoard(board.id, { name: `Rev ${i}` }, "local-user", getDb());
        await engine.syncNow("local-change");
      }

      expect(remote.entity(user.id, "board", board.id)?.data.name).toBe("Rev 3");
      expect(remote.conflictCount(user.id)).toBe(0);
      expect(await pendingChanges(origin)).toBe(0);
    });
  });

  it("does not self-conflict when the same card is moved again before the pull heals revisions", async () => {
    const user = testUser("user-rapid");
    const mirror = await freshDatabase();

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(clientFor(user), origin);
      await engine.syncNow("startup");

      const board = await createBoard({ name: "Rapid board" }, "local-user", getDb());
      const detail = await getBoardDetail(board.id, "local-user", getDb());
      const [source, second, third] = detail.columns;
      const task = await createTask(
        board.id,
        { columnId: source!.id, title: "Rapid card" },
        "local-user",
        getDb(),
      );
      await engine.syncNow("local-change");

      // The first move is accepted, but the pull that normally heals the local
      // revision table fails, so the second move must still carry the revision
      // the first push was accepted at.
      await updateTask(task.id, { columnId: second!.id }, "local-user", getDb());
      remote.failNextPull = true;
      await engine.syncNow("local-change");

      await updateTask(task.id, { columnId: third!.id }, "local-user", getDb());
      await engine.syncNow("local-change");

      expect(remote.entity(user.id, "task", task.id)?.data.column_id).toBe(third!.id);
      expect(remote.conflictCount(user.id)).toBe(0);

      const [localTask] = await getDb().select().from(tasks).where(eq(tasks.id, task.id));
      expect(localTask?.columnId).toBe(third!.id);

      const state = await fetch(`${origin}/api/sync/state`).then((r) => r.json());
      expect(state.state.pendingChanges).toBe(0);
      expect(state.state.conflictCount).toBe(0);
    });
  });

  it("coalesces rapid edits made while a push is already in flight", async () => {
    const user = testUser("user-rapid-cycle");
    const mirror = await freshDatabase();

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(clientFor(user), origin);
      await engine.syncNow("startup");
      const board = await createBoard({ name: "Slow push board" }, "local-user", getDb());
      await engine.syncNow("initial");

      // Two edits queued while a push is held open must be coalesced into one
      // snapshot instead of conflicting with each other.
      await updateBoard(board.id, { name: "Seed edit" }, "local-user", getDb());
      const release = remote.holdNextPush();
      const cycle = engine.syncNow("rapid-cycle");
      await remote.waitForPushStart();
      await updateBoard(board.id, { name: "Queued edit 1" }, "local-user", getDb());
      await updateBoard(board.id, { name: "Queued edit 2" }, "local-user", getDb());
      release();
      const status = await cycle;

      expect(remote.entity(user.id, "board", board.id)?.data.name).toBe("Queued edit 2");
      expect(remote.conflictCount(user.id)).toBe(0);
      expect(status).toMatchObject({ phase: "idle", lastConflictCount: 0 });

      const state = await fetch(`${origin}/api/sync/state`).then((r) => r.json());
      expect(state.state.pendingChanges).toBe(0);
      expect(state.state.conflictCount).toBe(0);
    });
  });

  it("recovers when a committed push response is lost", async () => {
    const user = testUser("user-lost-ack");
    const mirror = await freshDatabase();

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(clientFor(user), origin);
      await engine.syncNow("startup");
      const board = await createBoard({ name: "Lost ack board" }, "local-user", getDb());
      await engine.syncNow("initial");

      await updateBoard(board.id, { name: "Committed but lost" }, "local-user", getDb());
      remote.loseNextPushResponse = true;
      const failed = await engine.syncNow("lost-response");
      expect(failed.phase).toBe("error");

      // The server holds "Committed but lost" at a revision this client never
      // learned. The next edit continues the same device chain and must be
      // accepted rather than reported as a self-conflict.
      await updateBoard(board.id, { name: "Edit after timeout" }, "local-user", getDb());
      const recovered = await engine.syncNow("after-timeout");

      expect(remote.entity(user.id, "board", board.id)?.data.name).toBe("Edit after timeout");
      expect(remote.conflictCount(user.id)).toBe(0);
      expect(recovered).toMatchObject({ phase: "idle", lastConflictCount: 0 });
    });
  });

  it("surfaces a conflict for user resolution instead of retrying it", async () => {
    const user = testUser("user-conflict");
    const mirror = await freshDatabase();

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(clientFor(user), origin);
      await engine.syncNow("startup");
      const board = await createBoard({ name: "Original" }, "local-user", getDb());
      await engine.syncNow("local-change");

      remote.simulateRemoteEdit(user.id, "board", board.id, {
        id: board.id,
        owner_id: "local-user",
        project_id: board.projectId,
        type: board.type,
        name: "Cloud edit",
        description: null,
        position: board.position,
        created_at: new Date(board.createdAt).getTime(),
        updated_at: Date.now(),
      });
      await updateBoard(board.id, { name: "Local edit" }, "local-user", getDb());

      await engine.syncNow("conflict");

      const conflicts = await listSyncConflicts();
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0]).toMatchObject({
        entityType: "board",
        entityId: board.id,
        incomingData: expect.objectContaining({ name: "Local edit" }),
        winningData: expect.objectContaining({ name: "Cloud edit" }),
      });

      const [localBoard] = await getDb().select().from(boards).where(eq(boards.id, board.id));
      expect(localBoard?.name).toBe("Local edit");
      expect(remote.entity(user.id, "board", board.id)?.data.name).toBe("Cloud edit");
      const state = await fetch(`${origin}/api/sync/state`).then((r) => r.json());
      expect(state.state.conflictCount).toBe(1);
      expect(state.state.pendingChanges).toBe(0);
    });
  });

  it("converges simultaneous task moves after the user keeps a version", async () => {
    const user = testUser("user-task-conflict");
    const client = clientFor(user);
    const mirrorA = await freshDatabase();
    const mirrorB = await freshDatabase();

    let boardId = "";
    let taskId = "";
    let columnA = "";
    let columnB = "";

    await withApi(mirrorA, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      await engine.syncNow("startup");
      const board = await createBoard({ name: "Task conflict board" }, "local-user", getDb());
      boardId = board.id;
      const detail = await getBoardDetail(board.id, "local-user", getDb());
      columnA = detail.columns[1]!.id;
      columnB = detail.columns[2]!.id;
      const task = await createTask(
        board.id,
        { columnId: detail.columns[0]!.id, title: "Move me" },
        "local-user",
        getDb(),
      );
      taskId = task.id;
      await engine.syncNow("local-change");
    });

    await withApi(mirrorB, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("startup");
    });

    await withApi(mirrorA, user.id, async (origin) => {
      await updateTask(taskId, { columnId: columnA }, "local-user", getDb());
      await engineFor(client, origin).syncNow("local-change");
    });

    await withApi(mirrorB, user.id, async (origin) => {
      await updateTask(taskId, { columnId: columnB }, "local-user", getDb());
      const engine = engineFor(client, origin);
      await engine.syncNow("conflict");

      const conflicts = await listSyncConflicts();
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0]).toMatchObject({
        entityType: "task",
        entityId: taskId,
      });
      const remoteConflict = await remote.getConflict(user.id, conflicts[0]!.id);
      expect(remoteConflict.current).not.toBeNull();
      await remote.resolveConflict(user.id, conflicts[0]!.id, "local");
      await keepLocalConflict(conflicts[0]!.id, remoteConflict.current!.revision);
      await engine.syncNow("resolve-local");
    });

    await withApi(mirrorA, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("pull-resolution");
      const detail = await getBoardDetail(boardId, "local-user", getDb());
      expect(detail.tasks.find((task) => task.id === taskId)?.columnId).toBe(columnB);
    });

    await withApi(mirrorB, user.id, async () => {
      const detail = await getBoardDetail(boardId, "local-user", getDb());
      expect(detail.tasks.find((task) => task.id === taskId)?.columnId).toBe(columnB);
    });
  });

  it("does not advance a pending edit's base when a pull skips it", async () => {
    const user = testUser("user-pull-race");
    const clientA = clientFor(user);
    const clientB = clientFor(user);
    const mirrorA = await freshDatabase();
    const mirrorB = await freshDatabase();

    let boardId = "";
    await withApi(mirrorA, user.id, async (origin) => {
      const engine = engineFor(clientA, origin);
      await engine.syncNow("startup");
      const board = await createBoard({ name: "Shared board" }, "local-user", getDb());
      boardId = board.id;
      await engine.syncNow("initial");
    });

    await withApi(mirrorB, user.id, async (origin) => {
      await engineFor(clientB, origin).syncNow("startup");
    });

    await withApi(mirrorA, user.id, async (origin) => {
      await updateBoard(boardId, { name: "A edit" }, "local-user", getDb());
      await engineFor(clientA, origin).syncNow("a-edit");
    });

    // A local edit lands on B while its pull is in flight. The skipped remote
    // change must not rewrite the edit's causal base, or the follow-up push
    // would silently overwrite A.
    await withApi(mirrorB, user.id, async (origin) => {
      const engine = engineFor(clientB, origin);
      const release = remote.holdNextPull();
      const cycle = engine.syncNow("pull-race");
      await remote.waitForPullStart();
      await updateBoard(boardId, { name: "B edit" }, "local-user", getDb());
      release();
      await cycle;

      const conflicts = await listSyncConflicts();
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0]).toMatchObject({
        entityType: "board",
        entityId: boardId,
        incomingData: expect.objectContaining({ name: "B edit" }),
        winningData: expect.objectContaining({ name: "A edit" }),
      });
    });

    expect(remote.entity(user.id, "board", boardId)?.data.name).toBe("A edit");
  });

  it("converges concurrent whiteboard saves without conflicts", async () => {
    const user = testUser("user-whiteboard");
    const client = clientFor(user);
    const mirrorA = await freshDatabase();
    const mirrorB = await freshDatabase();
    const scene = (label: string) =>
      JSON.stringify({
        elements: [{ id: label, version: 1 }],
        appState: {},
        files: {},
      });

    let boardId = "";
    await withApi(mirrorA, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      await engine.syncNow("startup");
      const board = await createBoard(
        { name: "Shared canvas", type: "whiteboard" },
        "local-user",
        getDb(),
      );
      boardId = board.id;
      await engine.syncNow("local-change");
    });

    await withApi(mirrorB, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("startup");
    });

    await withApi(mirrorA, user.id, async (origin) => {
      await saveWhiteboardScene(boardId, scene("cloud"), "local-user", getDb());
      await engineFor(client, origin).syncNow("local-change");
    });

    // B's snapshot is based on a stale revision. The server must accept it
    // (last-write-wins) instead of recording a whiteboard conflict, and saving
    // a scene must not queue a phantom board change.
    await withApi(mirrorB, user.id, async (origin) => {
      await saveWhiteboardScene(boardId, scene("local"), "local-user", getDb());
      const pending = await getClient().execute("select entity_type from sync_changes");
      expect(pending.rows.map((row) => row.entity_type)).toEqual(["whiteboard"]);

      await engineFor(client, origin).syncNow("local-change");
      expect(await listSyncConflicts()).toEqual([]);
    });

    await withApi(mirrorA, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("pull");
      const result = await getClient().execute({
        sql: "select scene from whiteboards where board_id = ?",
        args: [boardId],
      });
      expect(String(result.rows[0]?.scene)).toBe(scene("local"));
    });
  });

  it("syncs markdown note sources across devices without modification", async () => {
    const user = testUser("user-markdown");
    const client = clientFor(user);
    const mirrorA = await freshDatabase();
    const mirrorB = await freshDatabase();

    const richDocument = JSON.stringify([
      {
        id: "block-1",
        type: "heading",
        props: { level: 1 },
        content: [{ type: "text", text: "Title", styles: {} }],
        children: [],
      },
    ]);
    const sourceA = "# Title\n\n**bold** and ![shot](/api/images/image-1)\n\n- one\n- two\n";
    const noteRow = async (boardId: string) => {
      const result = await getClient().execute({
        sql: "select document, format, markdown from notes where board_id = ?",
        args: [boardId],
      });
      return result.rows[0];
    };

    let boardId = "";
    await withApi(mirrorA, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      await engine.syncNow("startup");
      const board = await createBoard(
        { name: "Markdown notes", type: "note" },
        "local-user",
        getDb(),
      );
      boardId = board.id;
      await saveNoteDocument(boardId, richDocument, "local-user", getDb());
      await engine.syncNow("local-change");
    });

    await withApi(mirrorB, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("startup");
      const row = await noteRow(boardId);
      expect(String(row?.format)).toBe("rich");
      expect(String(row?.document)).toBe(richDocument);
      expect(row?.markdown).toBeNull();
    });

    await withApi(mirrorA, user.id, async (origin) => {
      await saveNoteContent(
        boardId,
        { format: "markdown", markdown: sourceA },
        "local-user",
        getDb(),
      );
      await engineFor(client, origin).syncNow("local-change");
    });

    // B pulls the exact source and format, and the rich document is untouched.
    await withApi(mirrorB, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("pull");
      const row = await noteRow(boardId);
      expect(String(row?.format)).toBe("markdown");
      expect(String(row?.markdown)).toBe(sourceA);
      expect(String(row?.document)).toBe(richDocument);
    });

    const sourceB = "# Title\n\nEdited on B\n";
    await withApi(mirrorB, user.id, async (origin) => {
      await saveNoteContent(
        boardId,
        { format: "markdown", markdown: sourceB },
        "local-user",
        getDb(),
      );
      const pending = await getClient().execute("select entity_type from sync_changes");
      expect(pending.rows.map((row) => row.entity_type)).toEqual(["note"]);
      await engineFor(client, origin).syncNow("local-change");
    });

    await withApi(mirrorA, user.id, async (origin) => {
      await engineFor(client, origin).syncNow("pull");
      const row = await noteRow(boardId);
      expect(String(row?.format)).toBe("markdown");
      expect(String(row?.markdown)).toBe(sourceB);
      expect(String(row?.document)).toBe(richDocument);
    });
  });

  it("reports syncing and then idle for a successful cycle", async () => {
    const user = testUser("user-status");
    const mirror = await freshDatabase();
    const statuses: SyncStatus[] = [];

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(clientFor(user), origin, {
        onStatus: (status) => statuses.push(status),
      });
      await engine.syncNow("startup");
    });

    expect(statuses.map((status) => status.phase)).toEqual(["syncing", "idle"]);
    expect(statuses.at(-1)).toMatchObject({ pendingChanges: 0, lastError: null });
  });

  it("reports revoked project ids in the status after revocation tombstones", async () => {
    const user = testUser("user-revoked");
    const mirror = await freshDatabase();
    const statuses: SyncStatus[] = [];
    const removedDir = mkdtempSync(join(tmpdir(), "masar-removed-e2e-"));

    process.env.MASAR_BACKUP_DIR = removedDir;
    let projectId = "";
    try {
      await withApi(mirror, user.id, async (origin) => {
        const engine = engineFor(clientFor(user), origin, {
          onStatus: (status) => statuses.push(status),
        });
        await engine.syncNow("startup");
        const project = await createProject({ name: "Shared" }, "local-user", getDb());
        projectId = project.id;
        await getDb().insert(projectMemberships).values({
          projectId: project.id,
          userId: user.id,
          role: "editor",
          name: "Member",
          email: "member@example.test",
        });
        await engine.syncNow("local-change");
      });

      // The owner removes the member; the fake remote delivers the tombstone.
      await remote.push(
        user.id,
        [
          {
            entityType: "project",
            entityId: projectId,
            deleted: true,
            data: {},
            updatedAt: new Date().toISOString(),
            baseRevision: -1,
          },
        ],
        "remote-device",
      );

      await withApi(mirror, user.id, async (origin) => {
        await engineFor(clientFor(user), origin, {
          onStatus: (status) => statuses.push(status),
        }).syncNow("interval");
      });

      // The last completed cycle carries the revocation for the renderer gate.
      expect(statuses.at(-1)!.revokedProjectIds).toEqual([projectId]);
      // The local copy is gone.
      const projects = await getClient().execute("select id from projects");
      expect(projects.rows).toHaveLength(0);
    } finally {
      delete process.env.MASAR_BACKUP_DIR;
      rmSync(removedDir, { recursive: true, force: true });
    }
  });
});

describe("sync engine failure handling", () => {
  it("does not contact the server while offline", async () => {
    const user = testUser("user-offline");
    const mirror = await freshDatabase();

    await withApi(mirror, user.id, async (origin) => {
      await createBoard({ name: "Offline board" }, "local-user", getDb());
      const status = await engineFor(clientFor(user), origin, {
        isOnline: () => false,
      }).syncNow("offline");

      expect(status.phase).toBe("error");
      expect(status.lastError).toMatch(/offline/i);
      expect(remote.entityCount(user.id)).toBe(0);
    });
  });

  it("expires the session on 401 and reports the rejected client", async () => {
    const user = testUser("user-unauthorized");
    const mirror = await freshDatabase();
    const client = {
      ...clientFor(user),
      async me(): Promise<never> {
        throw new PremiumApiError("Unauthorized", 401);
      },
    };
    const rejected: unknown[] = [];

    await withApi(mirror, user.id, async (origin) => {
      const status = await engineFor(client, origin, {
        onUnauthorized: (rejectedClient) => rejected.push(rejectedClient),
      }).syncNow("startup");

      expect(rejected).toEqual([client]);
      expect(status).toMatchObject({
        phase: "error",
        lastError: "Your premium session expired. Sign in again.",
        pendingChanges: 0,
      });
    });
  });

  it("keeps local changes pending when the account is not entitled", async () => {
    const user = testUser("user-not-entitled");
    const mirror = await freshDatabase();
    const base = clientFor(user);
    const client = {
      ...base,
      async entitlement() {
        const billing = await base.entitlement();
        return {
          ...billing,
          entitlement: { ...billing.entitlement, entitled: false },
        };
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      await createBoard({ name: "Unpaid board" }, "local-user", getDb());
      const status = await engineFor(client, origin).syncNow("startup");

      expect(status.phase).toBe("subscription_required");
      expect(status.pendingChanges).toBeGreaterThan(0);
      expect(status.pendingChanges).toBe(await pendingChanges(origin));
      expect(remote.entityCount(user.id)).toBe(0);
    });
  });

  it("reports subscription_required when a push is rejected with 402", async () => {
    const user = testUser("user-payment-required");
    const mirror = await freshDatabase();
    const client = {
      ...clientFor(user),
      async pushChanges(): Promise<never> {
        throw new PremiumApiError("Payment required", 402);
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      await createBoard({ name: "Lapsed board" }, "local-user", getDb());
      const status = await engineFor(client, origin).syncNow("startup");

      expect(status.phase).toBe("subscription_required");
      expect(status.lastError).toBeNull();
      expect(status.pendingChanges).toBe(await pendingChanges(origin));
      expect(status.pendingChanges).toBeGreaterThan(0);
    });
  });

  it("treats replication_in_progress as an expected intermediate state", async () => {
    const user = testUser("user-transient");
    const mirror = await freshDatabase();
    const statuses: SyncStatus[] = [];
    let throwOnce = true;
    const client = {
      ...clientFor(user),
      async pullChanges(since: number, limit?: number) {
        if (throwOnce) {
          throwOnce = false;
          throw new PremiumApiError(
            "The project is still being replicated. Try again shortly.",
            503,
            "replication_in_progress",
          );
        }
        return remote.pull(user.id, since, limit ?? 500);
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      await engineFor(client, origin, {
        onStatus: (status) => statuses.push(status),
      }).syncNow("interval");
    });

    // An expected intermediate state never surfaces as "Sync needs
    // attention": the status stays in the syncing phase with no error.
    expect(statuses.at(-1)!.phase).toBe("syncing");
    expect(statuses.at(-1)!.lastError).toBeNull();
  });

  it("retries once on a network timeout before reporting an error", async () => {
    const user = testUser("user-retry-timeout");
    const mirror = await freshDatabase();
    let attempts = 0;
    let failFirst = true;
    const client = {
      ...clientFor(user),
      async pullChanges(since: number, limit?: number) {
        attempts += 1;
        if (failFirst) {
          failFirst = false;
          throw new PremiumApiError("The sync server took too long to respond.", 0);
        }
        return remote.pull(user.id, since, limit ?? 500);
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      const status = await engineFor(client, origin).syncNow("startup");
      // The transient timeout recovered within the same cycle: no error.
      expect(status.phase).toBe("idle");
      expect(status.lastError).toBeNull();
      expect(attempts).toBe(2);
    });
  });

  it("reports a genuine error when timeouts persist across the retry", async () => {
    const user = testUser("user-timeout-error");
    const mirror = await freshDatabase();
    let attempts = 0;
    const client = {
      ...clientFor(user),
      async pullChanges(): Promise<never> {
        attempts += 1;
        throw new PremiumApiError("The sync server took too long to respond.", 0);
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      const status = await engineFor(client, origin).syncNow("startup");
      expect(status.phase).toBe("error");
      expect(status.lastError).toMatch(/too long/i);
      expect(attempts).toBe(2);
    });
  });

  it("keeps genuine server errors visible", async () => {
    const user = testUser("user-server-error");
    const mirror = await freshDatabase();
    const client = {
      ...clientFor(user),
      async pullChanges(): Promise<never> {
        throw new PremiumApiError("The sync server exploded.", 500);
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      const status = await engineFor(client, origin).syncNow("startup");
      expect(status.phase).toBe("error");
      expect(status.lastError).toBe("The sync server exploded.");
    });
  });

  it("clears a sync error after a later cycle succeeds", async () => {
    const user = testUser("user-error-recovery");
    const mirror = await freshDatabase();
    let failOnce = true;
    const client = {
      ...clientFor(user),
      async pullChanges(since: number, limit?: number) {
        if (failOnce) {
          failOnce = false;
          throw new PremiumApiError("The sync server exploded.", 500);
        }
        return remote.pull(user.id, since, limit ?? 500);
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      const failed = await engine.syncNow("startup");
      expect(failed.phase).toBe("error");

      const recovered = await engine.syncNow("manual");
      expect(recovered.phase).toBe("idle");
      expect(recovered.lastError).toBeNull();
    });
  });

  it("converges a replicated project across pull pages without parent skips or re-homing", async () => {
    const user = testUser("user-large-converge");
    const mirror = await freshDatabase();
    const suffix = `${Date.now()}`;
    const projectId = `project-large-${suffix}`;
    const boardId = `board-large-${suffix}`;
    const columnId = `column-large-${suffix}`;

    // Seed the remote parent-first, exactly as the server's replication now
    // assigns revisions (project → board → column → tasks).
    remote.simulateRemoteEdit(user.id, "project", projectId, {
      id: projectId,
      name: "Large",
      position: 0,
      created_at: 1_700_000_000_000,
      updated_at: 1_700_000_000_000,
    });
    remote.simulateRemoteEdit(user.id, "board", boardId, {
      id: boardId,
      name: "Board",
      position: 0,
      project_id: projectId,
      type: "kanban",
      created_at: 1_700_000_000_000,
      updated_at: 1_700_000_000_000,
    });
    remote.simulateRemoteEdit(user.id, "column", columnId, {
      id: columnId,
      board_id: boardId,
      name: "To do",
      position: 0,
      is_done: 0,
      created_at: 1_700_000_000_000,
      updated_at: 1_700_000_000_000,
    });
    for (let index = 0; index < 600; index += 1) {
      const taskId = `task-large-${suffix}-${index}`;
      remote.simulateRemoteEdit(user.id, "task", taskId, {
        id: taskId,
        board_id: boardId,
        column_id: columnId,
        title: `Task ${index}`,
        priority: "none",
        position: index,
        completed_at: null,
        created_at: 1_700_000_000_000,
        updated_at: 1_700_000_000_000,
      });
    }

    let status: SyncStatus;
    await withApi(mirror, user.id, async (origin) => {
      status = await engineFor(clientFor(user), origin).syncNow("startup");
    });

    // One cycle converged the whole project: idle, no permanent skips.
    expect(status!.phase).toBe("idle");
    expect(status!.skippedChanges).toBe(0);
    // The board kept its project instead of being re-homed to the default.
    const boardRows = await getClient().execute({
      sql: "select project_id from boards where id = ?",
      args: [boardId],
    });
    expect(boardRows.rows).toHaveLength(1);
    expect(boardRows.rows[0]?.project_id).toBe(projectId);
    const taskCount = await getClient().execute("select count(*) as n from tasks");
    expect(Number(taskCount.rows[0]?.n)).toBe(600);
  });

  it("follows pull pages until the server reports no more changes", async () => {
    const user = testUser("user-pagination");
    const source = await freshDatabase();
    const target = await freshDatabase();
    const names = ["One", "Two", "Three", "Four", "Five"];

    await withApi(source, user.id, async (origin) => {
      const engine = engineFor(clientFor(user), origin);
      await engine.syncNow("startup");
      for (const name of names) {
        await createBoard({ name }, "local-user", getDb());
      }
      await engine.syncNow("local-change");
    });

    const pulls: number[] = [];
    const pagedClient = {
      ...clientFor(user),
      async pullChanges(since: number) {
        pulls.push(since);
        return remote.pull(user.id, since, 2);
      },
    };
    await withApi(target, user.id, async (origin) => {
      const status = await engineFor(pagedClient, origin).syncNow("startup");
      expect(status.phase).toBe("idle");
    });

    expect((await boardNames(target)).sort()).toEqual([...names].sort());
    expect(pulls.length).toBeGreaterThan(2);
    expect(pulls).toEqual([...pulls].sort((a, b) => a - b));
  });

  it("restarts the pull cursor when the server's revision moves backwards", async () => {
    const user = testUser("user-cursor-reset");
    const mirror = await freshDatabase();
    const logs: string[] = [];

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(clientFor(user), origin, {
        log: (line) => logs.push(line),
      });
      await engine.syncNow("startup");
      const board = await createBoard({ name: "Before restore" }, "local-user", getDb());
      for (const name of ["Edit 1", "Edit 2"]) {
        await updateBoard(board.id, { name }, "local-user", getDb());
        await engine.syncNow("local-change");
      }

      remote.resetWorkspace(user.id);
      remote.simulateRemoteEdit(user.id, "board", board.id, {
        id: board.id,
        owner_id: "local-user",
        project_id: board.projectId,
        type: board.type,
        name: "Restored",
        description: null,
        position: board.position,
        created_at: new Date(board.createdAt).getTime(),
        updated_at: Date.now(),
      });

      const status = await engine.syncNow("after-restore");
      expect(status.phase).toBe("idle");
    });

    expect(logs.some((line) => line.includes("moved backwards"))).toBe(true);
    expect(await boardNames(mirror)).toEqual(["Restored"]);
  });
});

describe("sync pause during a workspace restore", () => {
  it("syncNow returns the current status without starting a cycle while paused", async () => {
    const paused = true;
    let cycles = 0;
    const client = {
      me: async () => {
        cycles += 1;
        throw new Error("cycle ran while paused");
      },
    };
    const engine = engineFor(client, "http://127.0.0.1:1", {
      getClient: () => (paused ? null : (client as unknown as PremiumApiClient)),
    });

    const status = engine.getStatus();
    await expect(engine.syncNow("restore")).resolves.toBe(status);
    expect(cycles).toBe(0);
    expect(engine.getStatus()).toBe(status);
    // idle() drains nothing because no cycle is in flight.
    await engine.idle();
    expect(cycles).toBe(0);
  });

  it("does not queue a debounced cycle while paused, and queues again after resuming", async () => {
    vi.useFakeTimers();
    try {
      let paused = true;
      let cycles = 0;
      const client = {
        me: async () => {
          cycles += 1;
          throw new Error("debounced cycle");
        },
      };
      const engine = engineFor(client, "http://127.0.0.1:1", {
        getClient: () => (paused ? null : (client as unknown as PremiumApiClient)),
      });

      engine.notifyDataChanged();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(cycles).toBe(0);

      paused = false;
      engine.notifyDataChanged();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(cycles).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("initial sync gating state", () => {
  it("defaults to false on a fresh engine", () => {
    const engine = engineFor(clientFor(testUser("user-initial-default")), "http://127.0.0.1:1");

    expect(engine.getStatus().initialSync).toBe(false);
  });

  it("setInitialSync broadcasts the flag through onStatus", () => {
    const statuses: SyncStatus[] = [];
    const engine = engineFor(clientFor(testUser("user-initial-set")), "http://127.0.0.1:1", {
      onStatus: (status) => statuses.push(status),
    });

    engine.setInitialSync(true);

    expect(engine.getStatus().initialSync).toBe(true);
    expect(statuses.at(-1)?.initialSync).toBe(true);
  });

  it("clears the flag when a cycle completes idle", async () => {
    const user = testUser("user-initial-idle");
    const mirror = await freshDatabase();

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(clientFor(user), origin);
      engine.setInitialSync(true);
      await engine.syncNow("login");

      expect(engine.getStatus().phase).toBe("idle");
      expect(engine.getStatus().initialSync).toBe(false);
    });
  });

  it("clears the flag when a cycle ends subscription_required", async () => {
    const user = testUser("user-initial-subscription");
    const mirror = await freshDatabase();
    const base = clientFor(user);
    const client = {
      ...base,
      async entitlement() {
        const billing = await base.entitlement();
        return { ...billing, entitlement: { ...billing.entitlement, entitled: false } };
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      engine.setInitialSync(true);
      await engine.syncNow("login");

      expect(engine.getStatus().phase).toBe("subscription_required");
      expect(engine.getStatus().initialSync).toBe(false);
    });
  });

  it("keeps the flag when a cycle fails", async () => {
    const user = testUser("user-initial-error");
    const mirror = await freshDatabase();
    const base = clientFor(user);
    const client = {
      ...base,
      async me() {
        throw new PremiumApiError("Boom", 500);
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      engine.setInitialSync(true);
      await engine.syncNow("login");

      expect(engine.getStatus().phase).toBe("error");
      expect(engine.getStatus().initialSync).toBe(true);
    });
  });

  it("dismissInitialSync clears the flag immediately", () => {
    const statuses: SyncStatus[] = [];
    const engine = engineFor(clientFor(testUser("user-initial-dismiss")), "http://127.0.0.1:1", {
      onStatus: (status) => statuses.push(status),
    });

    engine.setInitialSync(true);
    engine.dismissInitialSync();

    expect(engine.getStatus().initialSync).toBe(false);
    expect(statuses.at(-1)?.initialSync).toBe(false);
  });

  it("disconnect resets the flag", () => {
    const engine = engineFor(clientFor(testUser("user-initial-disconnect")), "http://127.0.0.1:1");

    engine.setInitialSync(true);
    engine.disconnect();

    expect(engine.getStatus().phase).toBe("disconnected");
    expect(engine.getStatus().initialSync).toBe(false);
  });

  it("keeps the initial-sync state when a cycle is cut off before the download completes", async () => {
    const user = testUser("user-initial-cutoff");
    const mirror = await freshDatabase();
    const base = clientFor(user);
    // The server keeps reporting more data (`hasMore`) so the engine hits its
    // per-cycle page cap: the cycle must NOT report a completing idle.
    const client = {
      ...base,
      async pullChanges() {
        return { workspaceRevision: 5, nextRevision: 0, hasMore: true, changes: [] };
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      engine.setInitialSync(true);
      const status = await engine.syncNow("login");

      expect(status.phase).toBe("syncing");
      expect(status.initialSync).toBe(true);
    });
  });

  it("clears the initial-sync state once a later cycle completes the download", async () => {
    const user = testUser("user-initial-resume");
    const mirror = await freshDatabase();
    const base = clientFor(user);
    let cutOff = true;
    const client = {
      ...base,
      async pullChanges() {
        if (cutOff) return { workspaceRevision: 5, nextRevision: 0, hasMore: true, changes: [] };
        return { workspaceRevision: 5, nextRevision: 5, hasMore: false, changes: [] };
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      engine.setInitialSync(true);
      await engine.syncNow("login");
      expect(engine.getStatus()).toMatchObject({ phase: "syncing", initialSync: true });

      cutOff = false;
      const status = await engine.syncNow("queued");

      expect(status.phase).toBe("idle");
      expect(status.initialSync).toBe(false);
    });
  });

  it("settles the status when the user dismisses during the between-cycle lull", async () => {
    const user = testUser("user-initial-dismiss-lull");
    const mirror = await freshDatabase();
    const base = clientFor(user);
    const client = {
      ...base,
      async pullChanges() {
        return { workspaceRevision: 5, nextRevision: 0, hasMore: true, changes: [] };
      },
    };

    await withApi(mirror, user.id, async (origin) => {
      const engine = engineFor(client, origin);
      engine.setInitialSync(true);
      await engine.syncNow("login");
      expect(engine.getStatus()).toMatchObject({ phase: "syncing", initialSync: true });

      engine.dismissInitialSync();

      expect(engine.getStatus()).toMatchObject({ phase: "idle", initialSync: false });
    });
  });
});
