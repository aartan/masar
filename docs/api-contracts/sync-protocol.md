# Premium Sync API — wire contract

Contract between the Masar desktop (`desktop/src/premium/client.ts`) and the
premium sync API (sibling repo `masar-api`, package `masar-sync-api`). Verified
against both codebases. Keep this file in sync with the sibling repo; a drift
breaks sync in production.

## Basics

- Base URL: configured per user (stored in Electron settings), normalised by
  `desktop/src/api-config.ts`.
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

### Pull — `GET /v1/sync/changes?since=<rev>&limit=<1..1000>`

Response: `{ workspaceRevision, nextRevision, hasMore, changes: Array<SyncChange
& { revision: number }> }`. The desktop applies pages in order and advances its
cursor to `nextRevision`; if `workspaceRevision < cursor` it resets the cursor
to 0 and re-pulls.

### Conflicts

| Method | Path                                            | Body                                 | Response                              |
| ------ | ----------------------------------------------- | ------------------------------------ | ------------------------------------- |
| GET    | `/v1/sync/conflicts?limit=` (1–100, default 20) | —                                    | `{ conflicts: RemoteConflictView[] }` |
| GET    | `/v1/sync/conflicts/:id`                        | —                                    | `{ conflict, current }`               |
| POST   | `/v1/sync/conflicts/:id/resolve`                | `{ resolution: "cloud" \| "local" }` | `{ conflict, current }`               |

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

## Desktop-side notes

- The sync engine (`desktop/src/premium/sync-engine.ts`) talks to the remote
  API only through `PremiumApiClient`; all local application happens via the
  loopback API (`/api/sync/state|pending|prepare|apply|ack`).
- Pushes batch outbox rows (≤50 batches per cycle), keep the idempotency key
  stable per batch, and only acknowledge after the server response.
- `base_revision`/`client_sequence` are captured when the outbox row is
  created and are never recomputed at push time.
