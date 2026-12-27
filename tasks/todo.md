# Tasks: Task Dependencies

- [ ] Task 1: Schema + migration 0018 — `task_dependencies` table + outbox triggers
  - Acceptance: table with composite PK, cascade FKs, `depends_on_task_id` index; sync triggers capture insert/delete into outbox
  - Verify: `npm run db:generate` reviewed, `db:migrate` on scratch DB, migration test passes
  - Files: `src/db/schema.ts`, `drizzle/0018_*.sql`, `drizzle/meta/`, `tests/`
- [ ] Task 2: Sync core — `task_dependency` entity type in `src/sync/local.ts`
  - Acceptance: entity in type set, bootstrap, conflictContext, dependencyRank, deleteEntity, applyUpsert, junction special-cases
  - Verify: `npx vitest run tests/sync-local.test.ts`
- [ ] Task 3: Service + validation + routes (TDD)
  - Acceptance: create/remove with all rejection paths (self, duplicate, cycle, archived target, cross-owner), candidates endpoint
  - Verify: `npx vitest run tests/task-dependencies.test.ts`, typecheck
- [ ] Task 4: Read model — `isBlocked`/`waitingOnCount` on task payloads + detail dependency lists
  - Acceptance: batched derivation in `fetchTasks`; `getTaskDetail` returns `dependencies`/`dependents`
  - Verify: unit tests, typecheck
- [ ] Task 5: Import support — `TABLES` + endpoint/cycle filters in `src/sync/import-local.ts`
  - Acceptance: edges copied after tasks; dangling and cycle-forming edges skipped and counted; repeated import no-op
  - Verify: import coverage in `tests/sync-routes.test.ts` / `tests/sync-e2e.test.ts`
- [ ] Task 6: Board card badge + list view indicator + "Blocked" filter
  - Acceptance: badge with count on cards, chip in list view, filter in filter bar
  - Verify: `npm run build`, Playwright
- [ ] Task 7: Detail sheet dependencies section + search picker
  - Acceptance: "Depends on" add/remove, "Blocked by" read-only, picker exclusions
  - Verify: `npm run build`, e2e
- [ ] Task 8: masar-api acceptance + `docs/api-contracts/sync-protocol.md`
  - Acceptance: sibling repo accepts `task_dependency`; contract doc updated
  - Verify: masar-api test suite, `tests/sync-e2e.test.ts`
- [ ] Task 9: E2E + GLOSSARY + final verify + code review
  - Acceptance: `e2e/task-dependencies.spec.ts`, glossary entry, `npm run verify` + `test:e2e` green, review performed
  - Verify: full suite

## Checkpoint: After Tasks 1-5

- [ ] `npm run verify` green
- [ ] API-level flows covered by tests

## Checkpoint: After Tasks 6-7

- [ ] Full user flow works end-to-end

## Checkpoint: After Tasks 8-9

- [ ] All success criteria met; code review done
