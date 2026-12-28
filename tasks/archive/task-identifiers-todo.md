# Tasks: Task Identifiers (MAS-XXXXXX)

Source spec: spec/SPEC-task-identifiers.md

- [x] Task 0: Housekeeping — archive Task Dependencies plans, place spec + plan files
  - Acceptance: `tasks/archive/task-dependencies-plan.md` and
    `tasks/archive/task-dependencies-todo.md` exist; `spec/SPEC-task-identifiers.md`,
    `tasks/plan.md`, `tasks/todo.md` contain the approved artifacts
  - Verify: git status shows only the expected renames/new files
  - Files: `tasks/`, `spec/`

- [x] Task 1: `task-codes` module (TDD)
  - Acceptance: `deriveTaskCode(uuid, len)` deterministic, 6/9/12 lengths, Crockford
    alphabet (no I/L/O/U); `normalizeTaskCode` handles case/hyphens/spaces/`MAS-`
    prefix; canonical reconcile assigns ascending-UUID-order shortest-free codes,
    cascade-safe
  - Verify: `npx vitest run tests/task-codes.test.ts`
  - Files: `src/lib/server/task-codes.ts`, `tests/task-codes.test.ts`

- [x] Task 2: Schema + migration 0021
  - Acceptance: `tasks.code` nullable text + `tasks_code_unique` unique index; generated
    migration reviewed (no rebuild); `sync_tasks_insert/update` triggers recreated with
    `code` in the `json_object` payload; meta snapshots committed unedited
  - Verify: `npm run db:generate` review, `npm run db:migrate` on scratch DB, migration
    tests
  - Files: `src/db/schema.ts`, `drizzle/0021_*.sql`, `drizzle/meta/`

- [x] Task 3: Backfill + seed
  - Acceptance: backfill in `migrate.ts` fills `code IS NULL` rows deterministically
    (ascending UUID, canonical), single transaction, idempotent, resumable, injectable
    derive for tests; sample seed sets codes
  - Verify: `npx vitest run tests/migration-task-codes.test.ts` + existing
    `tests/migration.test.ts`
  - Files: `src/db/migrate.ts`, `src/lib/server/sample.ts`,
    `tests/migration-task-codes.test.ts`

## Checkpoint: After Tasks 0-3

- [x] `npm run verify` green
- [x] Migration backfill proven on a legacy-shaped scratch DB (including a forced
      colliding pair)

- [x] Task 4: Sync plumbing + apply reconciliation
  - Acceptance: `code` in `bootstrapChanges` and `queueCurrentEntity` task lists;
    `applyUpsert` task case reconciles before insert (canonical), never shrinks a code,
    explicitly queues corrections; conflict resolution keeps the longer code; sibling
    `masar-api` task payload validation confirmed to preserve the field (additive
    passthrough if it strips)
  - Verify: `npx vitest run tests/sync-local.test.ts tests/conflict-diff.test.ts`
  - Files: `src/sync/local.ts`, possibly `../masar-api`

- [x] Task 5: Sync tests — payload, collision, shrink, conflict, resurrection
  - Acceptance: bootstrap/queue payloads include `code`; apply collision in both UUID
    orders produces canonical codes and queues the correct correction; stale 6-char
    payload cannot shrink a 9-char code; keep-cloud/local keeps the longer code; stale
    correction cannot resurrect a deleted task (revision skip)
  - Verify: `npx vitest run tests/sync-local.test.ts tests/sync-routes.test.ts
tests/sync-e2e.test.ts`
  - Files: `tests/sync-local.test.ts` (+ related suites)

## Checkpoint: After Tasks 4-5

- [x] Sync suites green, including all deletion scenarios from the spec review

- [x] Task 6: Serialization + search
  - Acceptance: `serializeTask` emits formatted `MAS-` code; `Task`/`TaskDetail` gain
    `code: string | null`; `searchTasks` matches code (escaped LIKE); `SearchResult`
    gains `code`
  - Verify: typecheck + query/search tests
  - Files: `src/lib/server/queries.ts`, `src/lib/types.ts`, `src/lib/server/search.ts`

- [x] Task 7: `by-code` route
  - Acceptance: zod param schema; normalization (case/separator/prefix); exact match
    first; unique-prefix fallback; 0 → 404; >1 → 409 with `ambiguous_identifier` +
    candidates; returns full `TaskDetail`
  - Verify: `npx vitest run tests/task-identifiers-routes.test.ts`
  - Files: `src/lib/validation.ts`, `src/server/routes/tasks.ts`,
    `tests/task-identifiers-routes.test.ts`

- [x] Task 8: Import support
  - Acceptance: `code` in import task column list; incoming-only extension on collision;
    `ImportLocalResult.codesAdjusted` reported
  - Verify: import coverage in `tests/sync-routes.test.ts` / `tests/sync-e2e.test.ts`
  - Files: `src/sync/import-local.ts`, result types, tests

- [x] Task 9: Backup/restore
  - Acceptance: `code` in export/format/restore task lists; format field optional
    (legacy backups valid); restore derives codes when absent (canonical over restored
    set); round-trip preserves codes
  - Verify: `npx vitest run tests/backup-export.test.ts tests/backup-restore.test.ts
tests/premium-restore.test.ts`
  - Files: `src/backup/export.ts`, `src/backup/format.ts`, `src/backup/restore.ts`,
    tests

## Checkpoint: After Tasks 6-9

- [x] API, import, and backup flows covered by tests; typecheck clean

- [x] Task 10: UI surfaces
  - Acceptance: detail-sheet meta line shows `MAS-K7F291` with copy button; board card
    shows muted code; command palette result rows show code; null-safe conditional
    rendering
  - Verify: `npm run build` + existing e2e
  - Files: `src/components/board/task-detail-sheet.tsx`,
    `src/components/board/task-card.tsx`,
    `src/components/search/command-palette.tsx`

- [x] Task 11: E2E
  - Acceptance: create task → code visible in sheet and card; command palette search by
    code finds and opens the task; by-code API resolves and 404s correctly
  - Verify: `npm run build && npx playwright test e2e/task-identifiers.spec.ts`
  - Files: `e2e/task-identifiers.spec.ts`

## Checkpoint: After Tasks 10-11

- [x] Full user flow works end-to-end in the browser

- [x] Task 12: Docs + final verify + code review
  - Acceptance: `docs/api-contracts/sync-protocol.md` line (code is an opaque task
    field, no server uniqueness); GLOSSARY entry; spec status set to implemented after
    review; code-review skill pass performed; `npm run verify` and `npm run test:e2e`
    green
  - Verify: full suite + review findings addressed
  - Files: `docs/api-contracts/sync-protocol.md`, `GLOSSARY.md`,
    `spec/SPEC-task-identifiers.md`

## Checkpoint: Complete

- [x] All success criteria met; ready for review
