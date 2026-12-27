# Spec: Task Dependencies — V1

Status: implemented (approved 2026-12-27)

## Objective

Users define finish-to-start dependencies between tasks: "Task A must be completed
before Task B can begin". A task is **blocked** whenever any of its dependencies is
not yet completed; users see which tasks are blocked, what they're waiting for, and
manage edges in the task detail sheet. Works across projects and boards within the
user's workspace. Blocked state is derived and informational — it never blocks edits,
so local-first offline editing and the causal sync invariants are untouched.

## Decisions (from clarification)

1. **Derived soft-block**: blocked badge computed from dependencies; no locks on status
   changes.
2. **Scope**: cross-project within the user's workspace (owner-scoped). Cross-workspace
   is impossible by ADR 0002.
3. **UI surfaces**: task detail sheet (manage) + board-card badge + list view indicator +
   "Blocked" filter in the filter bar.
4. **Premium sync**: dependency edges sync in v1 (new entity type, this repo + sibling
   `masar-api`).
5. **Archived projects**: tasks in archived projects are excluded as dependency targets
   (prevents permanent blocks).

## Assumptions

- "Done" = task in an `isDone` column (`completedAt` set). A dependency is satisfied
  when its task is done.
- Deleting a task cascades its dependency edges (both directions) — matches every
  existing FK in the schema; no warning dialog in v1.
- Duplicating a task does **not** copy dependency edges.
- AND semantics: a task is blocked while _any_ dependency is incomplete.
- Moving a task between boards does not affect edges (task ids are stable).
- The blocked badge applies only to tasks that are not themselves completed.
- Concurrent edits across synced devices of one online account may rarely create a
  cycle; derivation must be cycle-safe (visited set) and users break cycles by
  removing an edge.
- Offline workspaces never sync and never merge automatically into online workspaces.

## Data model

New junction table `task_dependencies`:

- `task_id` (dependent) + `depends_on_task_id` (prerequisite) — composite PK, both FKs
  `ON DELETE CASCADE`.
- Index on `depends_on_task_id` (reverse lookups for "Blocked by").
- **No timestamps** — `task_labels` precedent: insert/delete-only, remote-wins on sync
  conflict.
- Sync entity type `task_dependency`, entity id = `task_id || ':' || depends_on_task_id`,
  insert/delete triggers into `sync_changes` (mirroring `sync_task_labels_*` in `0003`).

## API

Thin routes in `src/server/routes/tasks.ts` → `src/lib/server/task-dependencies.ts`:

- `POST /tasks/:taskId/dependencies` `{ dependsOnTaskId }` → 201. Validates: task exists
  and writable (archived dependent rejected via `assertTaskWritable`), target exists and
  readable, not self, not duplicate, target **not in an archived project**, no cycle
  (BFS reachability). `422` + `fieldErrors` on violation.
- `DELETE /tasks/:taskId/dependencies/:dependsOnTaskId` → removes edge.
- `GET /tasks/:taskId/dependency-candidates?q=` → search candidates with project name;
  server-side excludes archived-project tasks, self, existing dependencies, and
  cycle-forming tasks.
- `GET /tasks/:taskId` detail gains `dependencies[]` (title, board, column/status,
  project, done-state) and `dependents[]`.
- Board list payloads (`fetchTasks` → `serializeTask`): each task gains `isBlocked` and
  `waitingOnCount`, batch-loaded like `labelIds` (no N+1).

Derivation: `isBlocked = completedAt IS NULL AND ∃ edge where dependency's column
isDone = false`. Cycle-safe (visited set).

## UI

- **Board card** (`task-card.tsx`): "Blocked" badge with `waitingOnCount` next to the
  existing chips.
- **List view** (`board-list-view.tsx`): blocked chip on the task title; **filter bar**
  gains a "Blocked" filter (client-side on `isBlocked`).
- **Task detail sheet**: "Dependencies" section — "Depends on…" (add via search picker,
  remove per edge, done deps shown as satisfied) and "Blocked by…" (read-only). Picker
  shows each candidate's project/board for cross-project legibility.

## Sync

- `src/sync/local.ts`: `task_dependency` in the `SyncEntityType` set, `bootstrapChanges`,
  `conflictContext` (label = dependency title), `dependencyRank` (after `task`, before
  `task_label`), `deleteEntity`, `applyUpsert` (insert `on conflict do nothing`), plus
  junction special-cases (`queueCurrentEntity` false, no `localTimestamp`).
- Mirror acceptance in sibling `masar-api` (changes schema, revisions, restore) and
  update `docs/api-contracts/sync-protocol.md` in the same commit.
- Task deletes cascade edges locally; delete triggers tombstone each edge; remote task
  deletes rely on FK cascade in the mirror.

## Workspace model & import

- Offline workspaces (`data/app.db`, never synced) and online workspaces (mirror DBs,
  premium sync) are independent. `POST /sync/import-local` is the only path between
  them and is always user-initiated.
- Import copies `task_dependencies` after `tasks` in the FK-safe `TABLES` order in
  `src/sync/import-local.ts`. Task IDs are preserved on import (no remapping).
- Imported edges are inserted only when both referenced tasks exist in the target and
  only when the edge does not create a cycle in the target graph (same validation
  semantics as interactive creation). Skipped edges are counted and reported via
  `ImportLocalResult.dependencies`.
- Imported edges are captured by the mirror's outbox triggers and pushed normally — no
  special sync path.

## Edge cases

- Self-dependency, duplicate edges, cycles → rejected (422) on creation.
- Edge to an archived-project task → rejected in API and hidden in picker.
- Delete/duplicate/move semantics per assumptions above.
- Cycle from concurrent device edits or import → rendered safely (visited set); user
  breaks it manually.

## Success criteria

- [ ] Creating/removing edges via the sheet works; blocked badge appears/disappears when
      the dependency completes.
- [ ] Cross-project dependency shows the other project's name in sheet and picker.
- [ ] "Blocked" filter lists only incomplete tasks waiting on incomplete deps.
- [ ] Cycles, self-links, duplicates, archived targets all rejected with field errors.
- [ ] Edges sync end-to-end (local ⇄ masar-api mirror): bootstrap, apply, delete,
      conflict contexts.
- [ ] Importing an offline workspace preserves edges when both tasks exist; dangling or
      cycle-forming edges are skipped without aborting import.
- [ ] Repeated import remains a no-op and never duplicates edges.
- [ ] Existing suites + new tests pass; `npm run verify` green.

## Out of scope (deferred)

Typed relations (blocks/blocks-by distinctions beyond display), notifications for
unblocking, board ordering/scheduling effects, blocked indicators on
calendar/dashboard/search, bulk dependency editing.
