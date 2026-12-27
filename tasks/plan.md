# Implementation Plan: Task Identifiers (MAS-XXXXXX)

Source spec: spec/SPEC-task-identifiers.md (approved 2026-12-27)

## Overview

Add a permanent, human-friendly identifier to every task: `MAS-K7F291` — 6 Crockford
Base32 chars derived from `SHA-256(task UUID)`, stored in a new nullable `tasks.code`
column with a unique index, backfilled deterministically, synced as an ordinary task
field, exposed via `code` on all task payloads, a normalized `/api/tasks/by-code/:code`
route, search matching, and UI display in the detail sheet, board cards, and command
palette. Collisions (rare) resolve through one canonical UUID-order rule at creation and
sync apply, incoming-only extension at import, and longest-wins at apply/conflicts. No
`masar-api` code changes unless its payload validation strips unknown fields.

## Architecture Decisions

- Nullable SQLite column + unique index: NOT NULL requires a table rebuild that must run
  _after_ a TS backfill (no SHA-256 in SQLite), and no SQL default can satisfy the
  unique index (NULLs are the one distinct value). App layer always writes the code.
- Canonical collision assignment = pure function of the UUID set (ascending UUID order,
  shortest free derivation). Applied at creation and apply so devices converge
  regardless of path or arrival order; may re-code an existing task when the new UUID is
  smaller (rare, required for convergence).
- Import is exempt (one-way): always extend the incoming task, never re-code existing
  mirror identifiers; report `codesAdjusted`.
- Corrections made during apply are explicitly queued to the outbox
  (`queueCurrentEntity` precedent, triggers suppressed during apply); extensions are
  sticky and never revert; per-entity revision ordering already prevents stale
  corrections from resurrecting deleted tasks.
- TS backfill in `src/db/migrate.ts` after `migrate()`: `WHERE code IS NULL`, ascending
  UUID order, canonical, single transaction, idempotent; derive function injectable for
  tests.
- `masar-api` treats `code` as an opaque field (docs line); verify it doesn't strip
  unknown fields in its task payload validation (Phase 2).

## Task List

### Phase 0: Housekeeping (first implementation actions)

- [x] Task 0: Archive completed Task Dependencies plans to `tasks/archive/`
      (`task-dependencies-plan.md`, `task-dependencies-todo.md`), then move the approved
      spec into `spec/SPEC-task-identifiers.md` and this plan + checklist into
      `tasks/plan.md` and `tasks/todo.md`.

### Phase 1: Foundation

- [x] Task 1: `task-codes` module (TDD) — `deriveTaskCode`, `normalizeTaskCode`,
      canonical reconcile, constants
- [x] Task 2: Schema + migration 0021 — `code` column + `tasks_code_unique`; trigger
      recreation adding `code` to `sync_tasks_*` payloads
- [x] Task 3: Backfill + seed — idempotent deterministic backfill in `migrate.ts`;
      sample seed writes codes

### Checkpoint: Foundation

- [x] `npm run verify` green; migration tests on a scratch DB

### Phase 2: Sync

- [x] Task 4: Sync plumbing — `code` in `bootstrapChanges`/`queueCurrentEntity`;
      `applyUpsert` task case (reconcile-before-insert, longest-wins, correction queue);
      conflict resolution keeps longer code; verify `masar-api` payload passthrough
- [x] Task 5: Sync tests — payload carries code; apply collision both UUID orders;
      shrink prevented; conflict longer-code; stale correction can't resurrect

### Checkpoint: Sync

- [x] Sync suites green, including deletion scenarios from the spec review

### Phase 3: API

- [x] Task 6: Serialization + search — `code` in `serializeTask`, `Task`/`TaskDetail`
      types, `searchTasks` code term, `SearchResult.code`
- [x] Task 7: `by-code` route — zod param schema; normalize → exact → unique-prefix →
      404/409 ambiguity with candidates

### Phase 4: Import + backup

- [x] Task 8: Import — task column list; incoming-only extension; `codesAdjusted`
- [x] Task 9: Backup/restore — `code` in export/format/restore lists; optional format
      field; derive-on-restore for pre-feature backups

### Phase 5: UI + e2e

- [x] Task 10: UI — detail-sheet meta line + copy button; muted card code; palette
      result code; conditional render
- [x] Task 11: E2E — create → code visible; search by code opens task; by-code API

### Phase 6: Docs + review

- [x] Task 12: `docs/api-contracts/sync-protocol.md` line, GLOSSARY entry, spec status,
      code-review skill pass, full `npm run verify` + `npm run test:e2e`

### Checkpoint: Complete

- [x] All acceptance criteria met; ready for review

## Risks and Mitigations

| Risk                                                                                     | Impact | Mitigation                                                                                                                               |
| ---------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `masar-api` task validation strips unknown `code` field on push → codes lost server-side | High   | Inspect sibling repo's task schema in Task 4; if it strips, add `code` to its accepted schema (additive passthrough only, no uniqueness) |
| Migration snapshot drift from hand-shaped SQL                                            | Med    | Nullable column avoids rebuild; never hand-edit `drizzle/meta/`; review generated SQL                                                    |
| Apply reconciliation order bugs                                                          | Med    | Reconcile-before-insert + Task 5 tests for both UUID orders                                                                              |
| Legacy backups missing `code`                                                            | Med    | Optional zod field + derive-on-restore + round-trip tests                                                                                |
| NULL `code` leaking to UI                                                                | Low    | Conditional render + typecheck                                                                                                           |

## Open Questions

None.
