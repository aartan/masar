# Spec: Task Identifiers (MAS-XXXXXX) — V1

**Status: implemented** (2026-12-27)

## Objective

Every task receives a permanent, human-friendly identifier — e.g. `MAS-K7F291` —
referenceable in UI, search, discussion, and future MCP integration. The identifier is a
task's public identity within a workspace; the internal UUID remains the source of truth
for relationships, sync, and database operations.

## Decisions (from clarification)

1. **Scope**: workspace-global uniqueness. Identity ≠ location: moving tasks never
   changes identifiers.
2. **Format**: `MAS-` + 6 Crockford Base32 chars (excludes I, L, O, U), uppercase
   canonical, no internal separator.
3. **Derivation**: `first 6 chars of Base32-Crockford( SHA-256( task UUID ) )` — pure,
   deterministic, no counters, fully offline.
4. **Collision handling**: one canonical rule (below) at every site; import preserves
   existing identifiers; conflicts never shrink codes.
5. **UI**: detail sheet (small, muted, copyable), search results and command palette.
6. **API/MCP groundwork**: `code` on all payloads, `GET /api/tasks/by-code/:code`, code
   matching in search, written MCP contract (resolve-then-mutate semantics).

## Identifier scheme

- Stored: bare uppercase chars (`K7F291`), 6–12 chars. Serialized/displayed:
  `MAS-K7F291` (prefix is formatting, not stored).
- Lookup normalization: trim; strip leading `mas` and all hyphens/spaces,
  case-insensitively; uppercase.
- Extension: more chars of the same hash — 6 → 9 → 12.
- **Canonical collision rule** (the single source of truth for assignment): within a set
  of tasks whose derivations collide, process the tasks in ascending UUID order and
  assign each the shortest derivation not yet taken in the set. Equivalent, for a pair:
  the **larger UUID** is re-coded; the smaller keeps its 6-char code. A pure function of
  the UUID set — no device, path, or arrival order appears in it.
- **Reconcile before write**: reconciliation computes final codes before any row is
  written — no transaction ever contains an intermediate state that violates the unique
  index.

## Collision handling by site

- **Creation / duplicate / draft publish** (all inside the create transaction, captured
  by normal triggers): insert with the derived code; on collision, reconcile the
  colliding group per the canonical rule — which may re-code the _existing_ task when
  the new UUID is smaller (rare, visible, required for convergence).
- **Sync apply**: on collision with a different UUID, reconcile per canonical and
  **explicitly queue the correction** to the outbox (reusing the `defaultProjectForTx`
  re-queue; triggers are suppressed during apply). Additionally, applying a change never
  _shrinks_ an existing code — the longer code of the same UUID wins.
- **Conflict resolution** (keep cloud/local): the code column is excluded from LWW; the
  longer code survives.
- **Import**: the incoming task is always extended when its code is taken — existing
  mirror identifiers are never re-coded (safe because import is one-way: no second
  device ever computes the pair). All adjustments counted and reported via
  `ImportLocalResult.codesAdjusted`.

**Convergence**: because assignment is a pure function of the UUID set, every device
reaches the same result; corrections propagate through normal sync; shrink-protection
prevents oscillation; the unique index makes ambiguity structurally impossible on any
device at any time.

**Sticky extensions**: an extension is never reverted (shortened), even if the colliding
task is later deleted — reverting would be a second identifier change (a worse
permanence violation) and would introduce oscillation between devices that still hold
the deleted task transiently. The extension was necessary when the live pair existed,
and happens exactly once.

**Deletion safety**: corrections are ordinary `task` update changes and are governed by
the engine's existing per-entity revision ordering (`sync_entity_revisions`): a stale
correction can never resurrect a deleted task or revert its tombstone — no new machinery.

## Data model

`tasks.code` — `text`, nullable at the SQLite level (rationale: no NOT NULL add without
a rebuild, no unique-capable SQL default; NULLs are distinct under the unique index,
making backfill order-safe). Drizzle schema declares it nullable, honestly matching the
database; the app layer always writes it. **`uniqueIndex("tasks_code_unique")`** — the
database-level enforcement point.

## Migration & backfill

- `db:generate` emits migration `0021` (add nullable column + unique index);
  hand-appended trigger recreation (0012/0017/0018 precedent) adds `code` to the
  `sync_tasks_*` `json_object` payloads. Released migrations are never edited.
- TS backfill in `src/db/migrate.ts` after `migrate()` (0014-style precedent): rows
  where `code IS NULL`, in ascending UUID order, canonical collision-aware assignment.
  **Deterministic** (pure function of the UUID set), **idempotent** (`WHERE code IS
NULL`), **resumable** (single write transaction; interruption rolls back atomically
  and re-running fills what remains). Runs at every startup before the API serves
  requests. The derive function is injectable so migration tests can force collisions.

## API

- `Task` / `TaskDetail` payloads gain `code` (formatted `MAS-K7F291`) via
  `serializeTask`; nullable at the type level, always populated after backfill.
- `GET /api/tasks/by-code/:code`: normalize → **exact match first**; on miss, prefix
  match — 0 results → `404`; **exactly 1 → return it; more than 1 → `409` with an
  explicit ambiguity response** (`{ error: "ambiguous_identifier", matches: [{ code,
taskId, title }] }`). Never an arbitrary pick — important for MCP.
- `/api/search`: `searchTasks` gains a `code` match term (escaped LIKE, existing
  pattern); `SearchResult` gains `code`.

## UI

- Detail sheet: `MAS-K7F291` in the meta line, small muted secondary typography,
  with a copy button.
- Board cards do not show the identifier.
- Command palette: code shown (muted) in task result rows.
- Components render the code only when present (defensive for the nullable type).

## Sync

- Payload plumbing: `code` in trigger payloads, `bootstrapChanges`,
  `queueCurrentEntity`, and the `applyUpsert` task case.
- Apply-time reconciliation and corrections as specified above; no new conflict types;
  invariants preserved (outbox integrity, idempotent pushes, trigger suppression,
  offline-first).
- `docs/api-contracts/sync-protocol.md`: one line — `code` is a task field; the server
  treats it as opaque and enforces no uniqueness. No `masar-api` code changes, _unless_
  its task payload validation strips unknown fields (then a tiny additive passthrough is
  required — verify in Phase 2).

## Workspace model & import

Import copies tasks preserving UUIDs and codes; collisions resolved by extending
incoming tasks (never existing ones); `codesAdjusted` reported. Existing identifiers in
the mirror are preserved absolutely.

## Backup & restore

- `code` joins the explicit task column lists in `src/backup/export.ts`,
  `src/backup/format.ts` (optional field — old backups remain valid), and
  `src/backup/restore.ts`.
- Restoring a **pre-feature backup**: codes derived from the preserved UUIDs, canonical
  collision-aware over the restored set — forward-compatible.

## Edge cases

- Collision at creation with existing task (either UUID order): canonical
  reconciliation, existing task possibly re-coded — visible, rare.
- Collision across two offline devices: canonical + sticky corrections converge all
  devices regardless of pull order; transient divergence is ordinary eventual
  consistency.
- Deletion mid-convergence: sticky corrections still propagate; stale corrections cannot
  resurrect deleted tasks (revision ordering).
- Same-task code shrink via stale apply: prevented by longest-wins.
- Lookup: normalized variants resolve; multiple prefix matches return the explicit
  ambiguity response; empty/over-long input → 422.
- Deleted identifiers never reassigned (UUIDs never reused).

## MCP tool contract (documented now, built later)

- `task_get(code)`: normalize → exact → unique-prefix → `TASK_NOT_FOUND` (0 matches) or
  `AMBIGUOUS_IDENTIFIER` (candidates attached). Returns full detail including `id`.
- `task_search(query)`: matches code and title.
- `task_update(code, {…})`: **resolves the public code to the internal UUID first**
  (by-code semantics, including ambiguity refusal), then performs the update via the
  internal identity (`PATCH /api/tasks/:taskId`). Public codes are never used as the
  mutation key.
- All tools normalize identifiers (case/separator/prefix-tolerant); the MCP server will
  call the loopback API scoped to the active workspace. Not built in this feature.

## Success criteria

- [ ] Every new task (create, draft publish, duplicate) gets a code; visible in the
      detail sheet and command palette (not on board cards).
- [ ] `by-code` resolves normalized variants; exact beats prefix; 0 → 404, >1 → explicit
      ambiguity response.
- [ ] Searching a code in the command palette finds the task.
- [ ] Migration backfill deterministic, idempotent, resumable; colliding groups assigned
      per canonical rule.
- [ ] Sync payloads carry `code`; apply-time reconciliation queues corrections; codes
      never shrink; conflicts keep the longer code.
- [ ] Backup/restore round-trips preserve codes; pre-feature backups restore with
      derived codes.
- [ ] Import extends incoming codes only, and reports `codesAdjusted`.
- [ ] Existing suites + new tests pass; `npm run verify` green.

## Out of scope (deferred)

MCP server implementation; identifiers for non-task entities; editable/custom codes; FTS
search; codes in calendar/list/project/dashboard views and the dependency picker;
`masar-api` uniqueness enforcement; DB-level NOT NULL rebuild.

## Open questions

None.
