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

The `user` object is `{ id, email, name, imageUrl, created_at, updated_at }`.
`imageUrl` is a relative path (`/v1/images/<imageId>`) or `null` when no
profile picture is configured. Clients rewrite the path to their local image
proxy; legacy clients ignore the added field.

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

Task snapshots may carry `assignee_id` and `owner_id` (premium account ids, or
`null`). Legacy snapshots that omit either field preserve its stored value; an
explicit `null` clears it. A newly changed non-null assignee or owner must be an
active member of the task's project; an unchanged value is historical data and
remains valid after a member leaves or their account is deleted. The two fields
resolve independently: an invalid change retains only that field's previous
value, records `assignee_not_active` or `owner_not_active` in
`assignmentRejections`, and does not block changes to the other field or the
rest of the snapshot.

Response: `{ revision, accepted, ignored, rejected, acceptedChanges?[],
resolvedChanges?[], conflicts: [{ id, entityType, entityId, winningUpdatedAt }],
rejectedChanges?[], assignmentRejections?[] }`.
`resolvedChanges` covers every non-conflicting change (including idempotent
ignores); the engine records these before acknowledging so an ambiguous retry
cannot leave local causality stale. Older servers omit `acceptedChanges`.
`rejectedChanges` lists changes the server refused because the workspace lost
access to the entity's project (`code: "access_revoked"`) or because a shared
project task tried to use a label that is not scoped to that project (`code:
"label_not_in_project"`); the desktop acknowledges and drops them from its
outbox rather than retrying them. `assignmentRejections`
lists newly changed assignees or owners that are not active project members
(`{ entityType: "task", entityId, code: "assignee_not_active" | "owner_not_active" }`):
the rest of that task snapshot is accepted, only the rejected person field
retains its previous value, and the authoritative revision converges through the
next pull. When the push cannot
acquire its workspace locks within the server's lock budget it answers `503`
with code `sync_in_progress` (like `replication_in_progress`): clients treat
it as an expected intermediate state and retry on the next cycle.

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
& { revision: number; sourceWorkspaceId: string | null }> }`. The desktop
applies pages in order and advances its cursor to `nextRevision`; if
`workspaceRevision < cursor` it resets the cursor to 0 and re-pulls. Deletions
are tombstones and stay visible in pulls.

`sourceWorkspaceId` is the authoritative workspace for replicated rows and
`null` for a workspace's own rows. It lets a member's client distinguish a
revocation tombstone (foreign provenance, written by the owner's removal
fan-out) from a deletion of its own rows, so revoked projects trigger the
local export-and-gate flow while ordinary single-user deletions keep the
legacy re-parenting behaviour.

A pull whose initial replication cannot acquire its workspace locks within 5
seconds answers `503` with code `replication_in_progress` (SQLSTATE `55P03`)
instead of blocking. Clients treat this — like `409 request_in_progress` —
as an expected intermediate state and retry on the next cycle; it is never a
sync failure.

### Comment entity (collaboration fields)

Comments target exactly one parent kind and carry a server-assigned author
identity:

```ts
interface CommentData {
  id: string;
  task_id: string | null; // exactly one of the three targets
  whiteboard_id: string | null;
  note_id: string | null;
  author: string; // ≤80 chars, server-assigned for new comments
  author_id: string | null; // account id, server-assigned, never client-trusted
  parent_id: string | null; // reply target, must share the same target
  body: string; // 1–2,000 chars
  deleted: boolean; // soft-deleted parent; replies preserved
  edited: boolean; // explicit edit marker; never derived from updated_at
  created_at: number;
  updated_at: number | null;
}
```

The server never trusts client-supplied identity: a **new** comment is
stamped with the session account (`author_id` = user id, `author` = display
name, truncated to 80 chars); an **update** keeps the stored author; legacy
rows without `author_id` stay legacy (no fabricated identities). Only the
stored comment author may update or delete a comment; project roles never
override comment ownership, and legacy comments without `author_id` cannot be
mutated in shared projects. Clients applying comments must render the stored
author identity and must not assume the comment's `author` string identifies
the local account.

`edited` is an explicit, monotonic edit-history marker. Clients set it to
`true` only after a genuine body change and send `false` for a new or untouched
comment. The server preserves a supplied `true`, marks older clients' real body
changes as edited, and never sets `edited` just because it stamped its own
`updated_at`; soft-deletion does not count as an edit. Comments from older
clients or backups that omit `edited` are treated as unedited. For compatibility
with already-installed clients whose SQLite triggers serialized booleans as
numerals, comment `deleted` and `edited` values of `0`/`1` are normalized to
booleans by the server. The server continues to own `updated_at` for timestamps
and conflict resolution.

### Conflicts

| Method | Path                                            | Body                                 | Response                              |
| ------ | ----------------------------------------------- | ------------------------------------ | ------------------------------------- |
| GET    | `/v1/sync/conflicts?limit=` (1–100, default 20) | —                                    | `{ conflicts: RemoteConflictView[] }` |
| GET    | `/v1/sync/conflicts/:id`                        | —                                    | `{ conflict, current }`               |
| POST   | `/v1/sync/conflicts/:id/resolve`                | `{ resolution: "cloud" \| "local" }` | `{ conflict, current }`               |

The server records the resolution first; the desktop then applies the same
side locally.

### Collaboration (project sharing)

All collaboration endpoints require a session; acting endpoints additionally
require the `sync` entitlement. The server enforces membership and roles
authoritatively — the desktop's UI gating is cosmetic.

| Method | Path                                               | Body                                               | Notes                                                                                                                                                                                                                        |
| ------ | -------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/projects/:projectId/members`                  | —                                                  | any member; returns `{ members: [{ userId, name, email, role, joinedAt }] }`                                                                                                                                                 |
| GET    | `/v1/projects/:projectId/assignment-directory`     | —                                                  | any member; active members plus assigned identities as active/former/deleted; identities carry `imageUrl` (relative `/v1/images/<imageId>` or null); deleted identities carry no profile data (`name: null, imageUrl: null`) |
| POST   | `/v1/projects/:projectId/invites`                  | `{ email, role }` (role: `editor`\|`viewer`)       | owner only; one pending invite per (project, email); 7-day expiry                                                                                                                                                            |
| GET    | `/v1/projects/:projectId/invites`                  | —                                                  | owner only                                                                                                                                                                                                                   |
| DELETE | `/v1/projects/:projectId/invites/:inviteId`        | —                                                  | owner only (cancel)                                                                                                                                                                                                          |
| POST   | `/v1/projects/:projectId/invites/:inviteId/resend` | —                                                  | owner only; resets expiry                                                                                                                                                                                                    |
| PATCH  | `/v1/projects/:projectId/members/:userId`          | `{ role }`                                         | owner only; owner role only via transfer                                                                                                                                                                                     |
| DELETE | `/v1/projects/:projectId/members/:userId`          | —                                                  | owner (remove) or self (leave); owners cannot be removed or leave                                                                                                                                                            |
| POST   | `/v1/projects/:projectId/transfer`                 | `{ newOwnerUserId }`                               | owner only; recipient must be a member with an active subscription; previous owner becomes editor                                                                                                                            |
| GET    | `/v1/invites`                                      | —                                                  | pending invites addressed to the caller                                                                                                                                                                                      |
| POST   | `/v1/invites/:inviteId/accept`                     | —                                                  | requires entitlement; only the matching account may claim; acceptance replicates the project into the caller's workspace                                                                                                     |
| POST   | `/v1/invites/:inviteId/decline`                    | —                                                  | matching account only                                                                                                                                                                                                        |
| GET    | `/v1/notifications?limit&offset`                   | —                                                  | recipient-scoped, deduplicated; returns `{ notifications, dismissedInviteIds }`; dismissed rows are omitted and each row carries `read`                                                                                      |
| POST   | `/v1/notifications/state`                          | `{ readIds?, dismissedIds?, dismissedInviteIds? }` | authenticated recipient only; monotonic set-once state, unknown/foreign ids ignored                                                                                                                                          |
| GET    | `/v1/capabilities`                                 | —                                                  | `{ collaboration: true, notificationState: true }` feature gate; older servers omit `notificationState`                                                                                                                      |

Exactly one owner per project is a database invariant (partial unique index).
Deleting an account that owns shared projects is rejected with 409
`owns_shared_projects`.

### Notification recipients

| Event                    | Recipient                                                                                                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `comment`                | The content's creator (`created_by`), if still a project member. The commenter is always excluded. Legacy/imported content without creator metadata produces no comment notification (there is no project-owner fallback).               |
| `reply`                  | The replied-to comment's author, if still a project member. When that author also created the content, only the reply notification is sent.                                                                                              |
| `task_assignee_assigned` | The user newly assigned as task assignee (`assignee_id`), if still a project member and not the actor making the change. Explicit assignment of another user during creation notifies.                                                   |
| `task_assignee_removed`  | The previous task assignee when `assignee_id` is cleared or reassigned to someone else, unless that person is the actor.                                                                                                                 |
| `task_owner_assigned`    | The user newly assigned as task owner (`owner_id`), if still a project member and not the actor making the change. The creator's automatic owner assignment is suppressed; explicit assignment of another user during creation notifies. |
| `task_owner_removed`     | The previous task owner when `owner_id` is cleared or reassigned to someone else, unless that person is the actor.                                                                                                                       |
| `invite`                 | The invited account, when it already exists.                                                                                                                                                                                             |
| `role_changed`           | The member whose role changed.                                                                                                                                                                                                           |
| `removed`                | The removed member.                                                                                                                                                                                                                      |
| `left`                   | The member who removed themselves (voluntary leave).                                                                                                                                                                                     |
| `owner_transferred`      | The previous owner and the new owner.                                                                                                                                                                                                    |

Notification payload fields: `comment`/`reply` notifications carry
`entityType`/`entityId` identifying the **content** the comment belongs to
(`task`, `whiteboard` or `note`) and `commentId` identifying the exact comment
row to highlight — the reply itself for replies, including nested replies.
Task assignment/removal notifications carry `entityType: "task"` and the task
`entityId` (`commentId` is null). A reassignment notifies both the previous
person (removed) and the next person (assigned), and assignee and owner events
are independent even when the same user changes both roles. The authenticated
actor is always excluded: self-assignments and self-removals persist no
notification for the actor while other affected users remain notified. `projectId`/
`projectName` identify the shared project. `boardName` is the name of the
board containing the target and `commentPreview` is the comment body
single-lined and truncated to ~120 characters (`…` suffix); both are resolved
against the **recipient's own workspace rows** and are `null` when the board
or comment no longer exists there (deleted content, or access revoked after
the notification was created) — clients must degrade gracefully when either
field is missing (older servers omit them entirely). `actorName` falls back to
"Deleted account" when the commenter's account is gone. Informational types
(`removed`, `left`, `role_changed`, `owner_transferred`) carry no navigable target:
clients mark them read without resolving a destination; `boardName` and
`commentPreview` are `null` for them. Task assignment/removal notifications
remain navigable to the task when it is locally available.

Comment and reply recipients are resolved against `project_memberships`
inside the apply transaction: a collaborator removed before the comment
arrives receives nothing, and pending delivery never leaks to revoked
members. Notification rows created while a member had access are kept —
history persists, new delivery stops. An `invite` notification row is retired
server-side as soon as its invitation stops being pending (accepted,
declined, cancelled or expired): a resolved invitation never reappears in the
notification list.

Replies may target any comment on the same content (`parent_id`), giving
threads unbounded depth. The wire format imposes no depth limit; renderers
may cap visual indentation, but must render rows at every depth (each row
carries its own id for notification deep-links).

Notifications are never broadcast to every project member. Dedupe keys derive
from the event's natural identity (comment id, audit id, accepted task
revision plus role/action for task people), so retries and replays cannot
create duplicates. Task people notifications are inserted in the same apply
transaction as the accepted task change and ping recipients post-commit.
Notification row writes are best-effort and isolated to a savepoint: a failed
notification insert never rolls back the accepted sync change or membership
lifecycle mutation.

### Notification state

Delivery rows are immutable; read and dismissed state lives in a separate
per-account store and is independent of delivery generation and dedupe.
`GET /v1/notifications` resolves that state for the authenticated recipient in
the same response, omits dismissed notifications, marks read rows with
`read`, and returns `dismissedInviteIds` independently of notification
pagination or retention, and invitation-identity dismissal also suppresses its
remote notification row. Invitation dismissal suppresses the notification only
and never accepts, declines, or cancels the invitation; a later invitation has
a new identity and appears normally.

`POST /v1/notifications/state` is naturally idempotent and monotonic: reading
and dismissal are set-once server-clock timestamps, never cleared or reversed,
and `read` and `dismissed` remain independent. Unknown or foreign ids are
ignored without affecting another account's state. Retrying a stale batch
therefore cannot overwrite newer state or create notifications. Clients queue
unconfirmed transitions offline and only remove them after a `2xx` response;
older clients and servers fall back to local-only state because
`notificationState` is absent from `/v1/capabilities`.

### Events (Server-Sent Events)`GET /v1/events` (session auth) streams lightweight triggers:

`{ type: "project_changed" | "membership_changed", projectId }`,
`{ type: "notification", notificationCount }` and
`{ type: "profile_changed", userId }`. Events never carry data; the
desktop reacts by running the existing incremental sync, refreshing
notifications, or refreshing the assignment-directory caches (a
`profile_changed` event means the named account's picture or identity
changed). Heartbeat `ping` every ~25 s. Missed events recover through
the existing cursors and polling; there is no replay store. Single-instance
deployment assumed.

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

| Method | Path                  | Body                                                                      | Response            |
| ------ | --------------------- | ------------------------------------------------------------------------- | ------------------- |
| POST   | `/v1/images`          | multipart: `file`, `kind` (`general` \| `note` \| `task` \| `whiteboard`) | `{ image: { id } }` |
| GET    | `/v1/images/:imageId` | `variant` query                                                           | image bytes         |
| DELETE | `/v1/images/:imageId` | —                                                                         | —                   |

Uploads require an `Idempotency-Key` header (≤200 chars): an identical retry
after a lost response replays the stored result and returns the same image id
instead of creating a second image. The desktop derives the key from the
uploaded bytes and kind, so automatic retries are naturally idempotent.
Completed upload replays are invalidated in the same transaction as
`DELETE /v1/images/:imageId` when their stored response references that image;
re-uploading identical bytes after deletion therefore creates a fresh image
id, while retries for images that still exist continue to replay.

`masar://<imageId>` references inside whiteboard scenes are a desktop renderer
convention only; they never appear in this wire format.

### Profile pictures

| Method | Path                 | Body              | Response      |
| ------ | -------------------- | ----------------- | ------------- |
| POST   | `/v1/profile/avatar` | multipart: `file` | `{ profile }` |
| DELETE | `/v1/profile/avatar` | —                 | `{ profile }` |

`profile` is `{ id, name, email, imageUrl }` with `imageUrl` a relative
`/v1/images/<imageId>` path or `null`. Both endpoints require a session and
the image-storage entitlement; uploads additionally require an
`Idempotency-Key` (one key per logical upload attempt: the desktop rotates it
for each new selection and reuses it only for retries of that attempt; older
clients may keep using a bytes-derived key) and are capped at
`MAX_AVATAR_BYTES` (default 5 MiB). Avatars are stored as images of kind
`avatar` under the same per-user R2 prefix, square centre-cropped to ≤512px
and flattened to a static WebP; replacing or removing a picture deletes the
previous image.

Replacing or removing an avatar clears prior profile-upload idempotency rows
in the same transaction as the `users.avatar_image_id` update (preserving the
current upload's own row), so a retry cannot replay a deleted `imageUrl` and
re-uploading identical bytes after removal or replacement creates a fresh
avatar image. Retries while the uploaded avatar is still current continue to
replay.

`GET /v1/images/:imageId` serves `avatar`-kind images to **any authenticated
user** (profile data shared with collaborators); every other kind stays
owner-scoped, and deletion stays owner-only. Setting or removing a picture
publishes `profile_changed { userId }` to the account and every
shared-project collaborator. Account deletion wipes the avatar objects and
metadata with the account; deleted identities never carry a picture.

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
