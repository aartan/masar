import { z } from "zod";

/**
 * The local loopback sync contract between the Electron main process's sync
 * engine and the Hono routes (`/api/sync/*`). Platform-neutral by design:
 * types, constants and validation schemas only — no database access, no
 * runtime logic beyond the entity-type guard. Both halves ship together, so
 * breaking changes land atomically; the remote premium wire contract stays
 * `docs/api-contracts/sync-protocol.md` + `desktop/src/premium/client.ts`.
 */

/**
 * Entity types that sync. Canonical definition for the desktop: the remote
 * wire contract lists the same types (`docs/api-contracts/sync-protocol.md`,
 * "Push"), and `masar-api` owns the authoritative enum. Adding a type is a
 * coordinated three-place change.
 */
export const SYNC_ENTITY_TYPES = [
  "project",
  "folder",
  "board",
  "column",
  "task",
  "label",
  "task_label",
  "task_dependency",
  "subtask",
  "comment",
  "whiteboard",
  "note",
  "task_image",
] as const;

export type SyncEntityType = (typeof SYNC_ENTITY_TYPES)[number];

const SYNC_ENTITY_TYPE_SET: ReadonlySet<string> = new Set(SYNC_ENTITY_TYPES);

/** Runtime guard for the entity-type union. */
export function assertSyncEntityType(value: string): SyncEntityType {
  if (!SYNC_ENTITY_TYPE_SET.has(value)) {
    throw new Error(`Unknown sync entity type: ${value}`);
  }
  return value as SyncEntityType;
}

/** Outbox row as read from the loopback `/api/sync/pending` endpoint. */
export interface LocalSyncChange {
  id: number;
  entityType: SyncEntityType;
  entityId: string;
  deleted: boolean;
  data: Record<string, unknown>;
  updatedAt: string;
  /**
   * The server revision this entity was at when this local snapshot was
   * queued, or null when the entity has never round-tripped through the cloud
   * (a brand-new local creation). Captured at insert time; a later pull must
   * not rewrite it.
   */
  baseRevision: number | null;
}

/** Remote change applied through `/api/sync/apply`. */
export interface RemoteSyncChange {
  entityType: SyncEntityType;
  entityId: string;
  deleted: boolean;
  data: Record<string, unknown>;
  updatedAt: string;
  revision?: number;
  /** The authoritative workspace for replicated rows; null/absent for own rows. */
  sourceWorkspaceId?: string | null;
}

/** `/api/sync/state` and `/api/sync/prepare` response view. */
export interface SyncStateView {
  deviceId: string;
  remoteUserId: string | null;
  lastRevision: number;
  lastSyncedAt: string | null;
  bootstrapped: boolean;
  pendingChanges: number;
  conflictCount: number;
}

/** Server-side conflict snapshot as recorded through `/api/sync/conflicts/record`. */
export interface RemoteConflict {
  id: string;
  entityType: SyncEntityType;
  entityId: string;
  incomingDeleted: boolean;
  incomingData: Record<string, unknown>;
  incomingUpdatedAt: string;
  winningDeleted: boolean;
  winningData: Record<string, unknown>;
  winningUpdatedAt: string;
  revision: number;
  createdAt: string;
}

/** Conflict row as listed through `/api/sync/conflicts`, with UI context. */
export interface LocalConflictView extends RemoteConflict {
  projectId: string | null;
  projectName: string | null;
  boardId: string | null;
  boardName: string | null;
  entityLabel: string | null;
}

/** Latest cloud entity snapshot passed to `/api/sync/conflicts/:id/apply-cloud`. */
export interface RemoteEntitySnapshot {
  deleted: boolean;
  data: Record<string, unknown>;
  updatedAt: string;
  revision: number;
}

/** Revision recording input for `/api/sync/ack`. */
export interface AcceptedSyncChange {
  entityType: SyncEntityType;
  entityId: string;
  revision: number;
}

/** `/api/sync/apply` response. */
export interface ApplyResult {
  applied: number;
  skipped: Array<{ entityType: string; entityId: string; reason: string }>;
  lastRevision: number;
  /** Project ids whose access was revoked by this batch's tombstones. */
  revokedProjectIds: string[];
}

/** Wire caps for the loopback endpoints; validated by the zod schemas below. */
export const SYNC_APPLY_CHANGES_MAX = 2_000;
export const SYNC_ACK_CHANGES_MAX = 2_000;
export const SYNC_RECORD_CONFLICTS_MAX = 2_000;
/** `/api/sync/pending` query bounds. */
export const SYNC_PENDING_LIMIT_MIN = 1;
export const SYNC_PENDING_LIMIT_MAX = 1_000;

const entityTypeSchema = z.enum(SYNC_ENTITY_TYPES);
const entityIdSchema = z.string().min(1).max(120);

export const remoteChangeSchema = z.object({
  entityType: entityTypeSchema,
  entityId: entityIdSchema,
  deleted: z.boolean(),
  data: z.record(z.string(), z.unknown()).default({}),
  updatedAt: z.string().datetime({ offset: true }),
  revision: z.number().int().nonnegative().optional(),
  sourceWorkspaceId: entityIdSchema.nullable().optional(),
});

export const prepareSchema = z.object({
  remoteUserId: entityIdSchema,
  resetCursor: z.boolean().optional().default(false),
});

export const applySchema = z.object({
  nextRevision: z.number().int().nonnegative(),
  changes: z.array(remoteChangeSchema).max(SYNC_APPLY_CHANGES_MAX),
});

export const ackSchema = z.object({
  throughId: z.number().int().nonnegative(),
  accepted: z
    .array(
      z.object({
        entityType: entityTypeSchema,
        entityId: entityIdSchema,
        revision: z.number().int().nonnegative(),
      }),
    )
    .max(SYNC_ACK_CHANGES_MAX)
    .optional()
    .default([]),
});

export const remoteConflictSchema = z.object({
  id: entityIdSchema,
  entityType: entityTypeSchema,
  entityId: entityIdSchema,
  incomingDeleted: z.boolean(),
  incomingData: z.record(z.string(), z.unknown()).default({}),
  incomingUpdatedAt: z.string().datetime({ offset: true }),
  winningDeleted: z.boolean(),
  winningData: z.record(z.string(), z.unknown()).default({}),
  winningUpdatedAt: z.string().datetime({ offset: true }),
  revision: z.number().int().nonnegative(),
  createdAt: z.string().datetime({ offset: true }),
});

export const recordConflictsSchema = z.object({
  conflicts: z.array(remoteConflictSchema).max(SYNC_RECORD_CONFLICTS_MAX),
});

const latestEntitySchema = z.object({
  deleted: z.boolean(),
  data: z.record(z.string(), z.unknown()).default({}),
  updatedAt: z.string().datetime({ offset: true }),
  revision: z.number().int().nonnegative(),
});

export const applyCloudConflictSchema = z.object({
  current: latestEntitySchema.nullable().optional(),
});

export const keepLocalConflictSchema = z.object({
  revision: z.number().int().nonnegative(),
});

export const pendingChangesQuerySchema = z.object({
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce
    .number()
    .int()
    .min(SYNC_PENDING_LIMIT_MIN)
    .max(SYNC_PENDING_LIMIT_MAX)
    .default(200),
});
