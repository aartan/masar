# Implementation Plan: Task Dependencies

Source spec: spec/SPEC-task-dependencies.md

## Overview

Add task-to-task finish-to-start dependencies to Masar. A new `task_dependencies`
junction table (with sync outbox triggers), a `task_dependency` sync entity type, thin
API routes with validation (no self/duplicate/cycle/archived-target edges), derived
`isBlocked`/`waitingOnCount` on task payloads, blocked UI on cards/list/filter/detail
sheet with a search picker, import support in `src/sync/import-local.ts`, and mirror
acceptance in the sibling `masar-api` repo.

## Architecture Decisions

- Junction mirrors `task_labels`: composite PK, cascade FKs, no timestamps,
  insert/delete-only sync with remote-wins.
- Blocked state is derived server-side (batch-loaded like labelIds) — no triggers, no
  status field changes.
- Cycle prevention: interactive creation validates via BFS reachability; import skips
  cycle-forming edges against the target graph; derivation is cycle-safe.
- Archived-project tasks are excluded as dependency targets in API and picker.
- Import preserves ids (existing behavior), copies edges after tasks, filters dangling
  and cycle-forming edges.

## Task List

### Phase 1: Foundation

- [ ] Task 1: Schema + migration 0018 (table + outbox triggers)
- [ ] Task 2: Sync core — task_dependency entity in src/sync/local.ts
- [ ] Task 3: Service + validation + routes (TDD)
- [ ] Task 4: Read model — isBlocked/waitingOnCount + detail dependency lists
- [ ] Task 5: Import support in src/sync/import-local.ts

### Checkpoint: Foundation

- [ ] `npm run verify` green; API-level flows covered by tests

### Phase 2: UI

- [ ] Task 6: Board card badge + list view indicator + "Blocked" filter
- [ ] Task 7: Detail sheet dependencies section + search picker

### Checkpoint: UI

- [ ] Full user flow works end-to-end in the browser

### Phase 3: Parity + docs

- [ ] Task 8: masar-api acceptance + docs/api-contracts/sync-protocol.md
- [ ] Task 9: E2E + GLOSSARY + final verify + code review

### Checkpoint: Complete

- [ ] All acceptance criteria met; ready for review

## Risks and Mitigations

| Risk                                   | Impact | Mitigation                                               |
| -------------------------------------- | ------ | -------------------------------------------------------- |
| Sync wire-contract drift between repos | High   | Task 8 runs the masar-api test suite                     |
| N+1 in blocked derivation              | Med    | Batched fetch pattern (task 4)                           |
| Cycle on remote apply / import         | Med    | Cycle-safe derivation + import-time cycle filter + tests |
| Import FK violation on dangling edges  | High   | Endpoint-existence filter before insert (task 5)         |

## Open Questions

None.
