---
name: masar-sync-development
description: Masar's premium sync architecture (outbox, revisions, cursors, conflicts, workspace scoping). Use when changing sync code in src/sync/, desktop/src/premium/, or /api/sync routes, touching sync_changes triggers, debugging sync conflicts, or working with the premium sync API. Data integrity rules in this skill override convenience; read it before any sync change.
---

# Masar Sync Development

Premium sync mirrors the local SQLite workspace to the cloud API (sibling repo
`masar-api`, package `masar-sync-api`). Read `docs/api-contracts/sync-protocol.md`
for the wire contract and `docs/decisions/0003-sync-protocol.md` for why the
protocol looks the way it does.

## Architecture map

- **Local SQLite is the source of truth.** Every local mutation is captured by
  SQLite triggers into the `sync_changes` outbox (migration `0003`). Do not
  write around the triggers: any new table that syncs needs outbox capture.
- **The sync engine runs in Electron main** (`desktop/src/premium/sync-engine.ts`)
  and talks only to the loopback API (`/api/sync/*`: state, pending, prepare,
  apply, ack) through the typed `LocalSyncClient`
  (`desktop/src/premium/local-sync.ts`). The local API is the only writer to
  SQLite.
- **Remote client** (`desktop/src/premium/client.ts`) talks to `masar-api`:
  `GET/POST /v1/sync/changes`, `/v1/sync/conflicts*`, `/v1/sync/restore*`.
- **Entities:** project, folder, board, column, task, label, task_label,
  subtask, comment, whiteboard, note, task_image (`src/sync/contract.ts`).

## Invariants — do not break these

- **Outbox integrity.** `base_revision` and `client_sequence` are captured when
  the outbox row is created and never recomputed at push time. Pulls must not
  rewrite `base_revision` of unsent rows.
- **Cursor and outbox move together.** A pulled batch applies and the cursor
  advances in the same transaction (`/api/sync/apply`); keep it that way. If a
  pull fails mid-batch, the cursor must not advance past applied data.
- **Idempotency.** Pushes carry an `Idempotency-Key` header; duplicate pushes
  are replayed, not re-applied. Local apply logic must be safe to retry.
- **Causal resolution.** The server resolves changes against `base_revision`
  and `client_sequence` (`X-Device-Id`), never client clocks; accepted
  changes are stamped with the server's own clock. Whiteboard snapshots
  converge last-write-wins by arrival order. Remote wins for `task_label`
  relationships during pull (they have no own timestamp). A pulled change
  older than a newer unsynced local row keeps the local row and requeues it.
- **Workspace scoping.** The local API refuses sync writes unless
  `MASAR_SYNC_SCOPE` matches (`src/server/routes/sync.ts`). Each premium
  account gets its own mirror DB at `sync/<user-id>.db`; sync can never touch
  `data/app.db` (the free local workspace) or another account's mirror.
- **Trigger suppression.** Applying remote changes must suppress the outbox
  triggers (echo-loop prevention) — do not bypass the suppression flags.
- **Offline-first.** Sync failure must never corrupt or block local use; the
  app works fully offline. Pending changes just stay queued.

## Workflow for sync changes

1. State the invariants your change touches and how it preserves each one.
2. Follow the existing layering: SQLite/triggers → `src/sync/` modules
   (`contract.ts` types and validation, `outbox.ts`, `apply.ts`,
   `conflicts.ts`, `bootstrap.ts`) → `/api/sync` routes → `sync-engine.ts`
   (via `local-sync.ts`) → `PremiumApiClient` → `masar-api`.
3. Mirror any change here against the sibling `masar-api` repo
   (`../masar-api`) — the desktop and API must agree on the wire contract.
   If they drift, both tests and production sync break.
4. Test with the existing suites, in order:
   - `npx vitest run tests/sync-local.test.ts tests/sync-routes.test.ts tests/sync-e2e.test.ts tests/conflict-diff.test.ts tests/note-sync-guards.test.ts tests/premium-restore.test.ts tests/restore-journal.test.ts`
   - E2E: `npm run test:e2e` (covers account, conflicts, backup flows against the
     local API).
5. For contract changes, update `docs/api-contracts/sync-protocol.md` in the
   same commit.

## Gotchas

- `workspaceRevision < cursor` (server rolled back) forces a cursor reset via
  `/api/sync/prepare` — keep that recovery path intact.
- Conflict rows must be persisted before outbox rows are acknowledged, so a
  crash between push and ack cannot lose conflicts.
- Restore (`/v1/sync/restore`) returns per-entity revisions so the mirror can
  seed its revision table instead of re-pushing — preserve that contract.
- Never log token material or raw auth headers; see `AGENTS.md` security rules.
