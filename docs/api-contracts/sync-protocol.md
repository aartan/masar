# Premium Sync API — wire contract (mirror)

Mirror of the canonical contract owned by the premium sync API (sibling repo
`masar-api`, package `masar-sync-api`, file
`docs/api-contracts/sync-protocol.md` there). Contract between that API and
the Masar desktop (`desktop/src/premium/client.ts`).

The server defines the wire format, so the canonical copy lives in `masar-api`.
Change procedure: update the server code, tests, and the canonical file first;
then copy the canonical file here, update this repo's client and tests, and
land both changes in the same coordination window. A drift between the two
copies, or between either copy and the code, breaks sync in production.

## Basics

- Base URL: configured per user (stored in Electron settings), normalised by
  the desktop's `api-config.ts`.
- Auth: opaque bearer session — `Authorization: Bearer <token>`. Tokens never
  leave the Electron main process.
- Errors: JSON `{ error, code?, fieldErrors? }`. 429 carries a `retry-after`
  header (may arrive with no JSON body from proxies).
- Idempotent writes replay instead of re-executing: the server returns the
  original response with header `Idempotent-Replayed: true`.

## Auth

| Method | Path                              | Body                        | Response                     |
| ------ | --------------------------------- | --------------------------- | ---------------------------- |
| POST   | `/v1/auth/register`               | `{ name, email, password }` | `{ user, token, expiresAt }` |
| POST   | `/v1/auth/login`                  | `{ email, password }`       | `{ user, token, expiresAt }` |
| POST   | `/v1/auth/logout`                 | —                           | —                            |
| GET    | `/v1/auth/me`                     | —                           | `{ user }`                   |
| DELETE | `/v1/auth/account`                | `{ confirmation }`          | `{ deleted: true }`          |
| POST   | `/v1/auth/password-reset/request` | `{ email }`                 | `{ message }`                |

## Billing & entitlement

| Method | Path                   | Response                                           |
| ------ | ---------------------- | -------------------------------------------------- |
| GET    | `/v1/entitlement`      | `{ entitlement, subscription, billingConfigured }` |
| POST   | `/v1/billing/refresh`  | `{ entitlement, subscription, billingConfigured }` |
| POST   | `/v1/billing/checkout` | `{ url }`                                          |
| POST   | `/v1/billing/portal`   | `{ url }`                                          |

## Sync (requires the `sync` entitlement)

### Push — `POST /v1/sync/changes`

Headers: `Idempotency-Key` (required, ≤200 chars), `X-Device-Id` (optional,
≤120 chars). Body: `{ changes: SyncChange[] }` (1–2,000 changes).

```ts
interface SyncChange {
  entityType: string; // project | folder | board | column | task |
  // label | task_label | task_dependency | subtask | comment |
  // whiteboard | note | task_image
  entityId: string;
  deleted: boolean;
  data?: Record<string, unknown>;
  updatedAt: string;
  baseRevision?: number | null; // server revision the change was based on;
  // null/absent = entity never seen server-side;
  // -1 = pre-causality data
  clientSequence?: number | null; // monotonic local outbox id
}
```

Response: `{ revision, accepted, ignored, rejected, acceptedChanges?[],
resolvedChanges?[], conflicts: [{ id, entityType, entityId, winningUpdatedAt }] }`.
`resolvedChanges` covers every non-conflicting change (including idempotent
ignores); the engine records these before acknowledging so an ambiguous retry
cannot leave local causality stale. Older servers omit `acceptedChanges`.

The server resolves changes causally, never by comparing client clocks:
same-device higher sequence, matching base revision, or brand-new entity
applies; an identical retry is ignored; a stale base from another device is
rejected and stored in `conflicts` with the losing payload; multiple snapshots
of one entity in a single push are coalesced to the newest sequence.
Whiteboard snapshots are the exception across devices: they converge
last-write-wins by arrival order. Accepted changes are stamped with the
server's own clock, and each receives a monotonic revision.

### Pull — `GET /v1/sync/changes?since=<rev>&limit=<1..1000>`

Response: `{ workspaceRevision, nextRevision, hasMore, changes: Array<SyncChange
& { revision: number }> }`. The desktop applies pages in order and advances its
cursor to `nextRevision`; if `workspaceRevision < cursor` it resets the cursor
to 0 and re-pulls. Deletions are tombstones and stay visible in pulls.

### Conflicts

| Method | Path                                            | Body                                 | Response                              |
| ------ | ----------------------------------------------- | ------------------------------------ | ------------------------------------- |
| GET    | `/v1/sync/conflicts?limit=` (1–100, default 20) | —                                    | `{ conflicts: RemoteConflictView[] }` |
| GET    | `/v1/sync/conflicts/:id`                        | —                                    | `{ conflict, current }`               |
| POST   | `/v1/sync/conflicts/:id/resolve`                | `{ resolution: "cloud" \| "local" }` | `{ conflict, current }`               |

The server records the resolution first; the desktop then applies the same
side locally.

### Restore

| Method | Path                                     | Body                                                 | Response                                                                            |
| ------ | ---------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| POST   | `/v1/sync/restore`                       | `{ backup }` (masar-backup v1 envelope, size-capped) | `{ workspaceRevision, entities: [{ entityType, entityId, revision }], snapshotId }` |
| GET    | `/v1/sync/restore-snapshots/:snapshotId` | —                                                    | `{ id, createdAt, backup }`                                                         |

Restore replaces the whole cloud workspace. The response's per-entity revisions
let the mirror seed its local revision table and resync without re-pushing.
The pre-restore workspace is retained as a recovery snapshot so the desktop can
keep a local copy and undo a cloud restore that could not be mirrored locally.
Restore requires `Idempotency-Key`; the idempotency row is completed inside the
restore transaction so retries replay the original result and snapshot id.

## Images (premium workspaces)

| Method | Path                  | Body                                       | Response            |
| ------ | --------------------- | ------------------------------------------ | ------------------- |
| POST   | `/v1/images`          | multipart: `file`, `kind` (`general` \| …) | `{ image: { id } }` |
| GET    | `/v1/images/:imageId` | `variant` query                            | image bytes         |
| DELETE | `/v1/images/:imageId` | —                                          | —                   |

`masar://<imageId>` references inside whiteboard scenes are a desktop renderer
convention only; they never appear in this wire format.

## Protocol responsibilities

| Desktop (`masar`)                                                                                    | API (`masar-api`, this repo)                                                        |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Local capture: outbox rows, `base_revision`/`client_sequence` captured at insert and never rewritten | Revision assignment: monotonic per-workspace counter, never reset                   |
| Push batching (≤50 batches, ≤200 changes each), stable `Idempotency-Key` per batch                   | Causal resolution, coalescing, server-owned timestamps, conflict storage            |
| Pull application, cursor/outbox atomicity, trigger suppression, conflict UX                          | Pull stream: cursor semantics, tombstone visibility, workspace rollback signal      |
| Import local workspace (explicit, user-initiated; the only path from local to cloud)                 | Restore: validation, transactional replace, recovery snapshots, idempotent response |
| Token storage (Electron main, `safeStorage`), API URL resolution                                     | Auth/session issuance, entitlement enforcement, rate limiting                       |

Neither side may change these shared elements unilaterally: entity types and
id schemes, `SyncChange` fields and limits, conflict resolution semantics,
restore envelope (`masar-backup` v1), and image endpoint shapes.

## Desktop-side notes

- The sync engine (`desktop/src/premium/sync-engine.ts`) talks to the remote
  API only through `PremiumApiClient`; all local application happens via the
  loopback API (`/api/sync/state|pending|prepare|apply|ack`).
- Pushes batch outbox rows (≤50 batches per cycle), keep the idempotency key
  stable per batch, and only acknowledge after the server response.
- `base_revision`/`client_sequence` are captured when the outbox row is
  created and are never recomputed at push time.
- Label entities carry `board_id` (nullable) and `project_id` (nullable) in
  their `data` payload. `board_id` set means a legacy board-scoped label;
  otherwise `project_id` set means a project label and both null a global
  label. The API accepts old board-scoped payloads and new scoped ones, and
  parent checks follow the same rules (board, then project, then none).
- Task entities carry an optional `code` field (bare Crockford base32, 6–12
  chars, e.g. `K7F291`; shown in UI/API as `MAS-K7F291`). The server treats it
  as an opaque field and enforces no uniqueness; each mirror's local database
  owns the `tasks.code` unique index and reconciles collisions
  deterministically (canonical UUID-order rule; corrections ride ordinary task
  updates).
