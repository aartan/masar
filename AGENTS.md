# AGENTS.md

## Project Overview

Masar is a **local-first Electron desktop project-management app**. Work is organised as
**Workspace → Projects → Folders → Spaces (Kanban / Whiteboard / Note) → Tasks**.
SQLite is the source of truth and core functionality works fully offline.

Stack: TypeScript 5 (strict), React 19 + Vite 8 (renderer SPA), React Router 7,
Tailwind CSS 4, Hono (loopback local API on `127.0.0.1:4782`), Drizzle ORM +
libSQL/SQLite, Zod, BlockNote (notes), Excalidraw (whiteboards), Radix
UI/shadcn-style components, Vitest + Playwright, Electron 45.

Premium cloud sync lives in the **sibling repo `masar-api`** (package
`masar-sync-api`, one directory up). The marketing site is the sibling
`masar-website`. Do not add auth, Stripe, or entitlement logic here.

**Package manager:** npm (`package-lock.json`, `npm ci` in CI). **Node:** 26 (`.nvmrc`).

## Skills

This repo ships an agent-skill system under `.agents/skills/` (vendored from
Addy Osmani's `agent-skills` and Matt Pocock's `skills`, plus three
Masar-specific skills). Prefer the matching skill for the workflow at hand —
e.g. `grill-me` before building, `spec-driven-development` for features,
`test-driven-development` when writing logic, `masar-database-migrations`,
`masar-sync-development`, or `masar-electron-development` for architecture-
sensitive work. Provenance: `.agents/skills/THIRD-PARTY-SKILLS.md`.
For Claude Code, run `node scripts/sync-claude-skills.mjs` once to link them
into `.claude/skills/`.

**Impeccable** lives outside that store, following its own official layout.
It is vendored from <https://github.com/pbakaus/impeccable> (pinned release
`skill-v4.13.24`, commit `3218a37`) into `.claude/skills/impeccable/`,
`.claude/agents/`, `.claude/settings.json` (design-detector hooks:
SessionStart, PostToolUse on Edit/Write, Stop) and `.opencode/` (skill plus the
`/impeccable` command). The skill is committed despite the `/.claude/skills`
ignore rule (targeted exception in `.gitignore`); it is excluded from
eslint/prettier/lint-staged so it stays byte-identical to upstream. The
detector engine downloads once into `~/.impeccable/bin/` on first use (hooks
no-op while absent). Telemetry is disabled in `.impeccable/config.json`.
Update with `npx impeccable update`; if the skill-bundle CDN is unreachable,
re-copy the pinned release via `npx impeccable link --source=<checkout>
--providers=claude,opencode` and re-pin the release in this file. Use
`/impeccable audit` and `/impeccable critique` before shipping UI work.

## Commands

- `npm run dev` — migrates DB, runs Hono API (:4782) + Vite renderer (:5173, proxies `/api`)
- `npm run dev:web` / `npm run dev:api` — renderer or API alone
- `npm run build` — copy Excalidraw assets + `vite build` → `dist/renderer`
- `npm start` — serve built SPA + API (what packaged desktop runs)
- `npm run typecheck` — `tsc --noEmit` (root + `desktop/tsconfig.json`)
- `npm run lint` / `lint:fix` / `format` / `format:check`
- `npm test` — Vitest once; `npm run test:watch`
- Single test: `npx vitest run tests/<file>` (or `-t "name"`)
- `npm run test:e2e` — build + reset e2e DB + Playwright (chromium, serial); `test:e2e:open` headed
- Single e2e: `npm run build && npx playwright test e2e/<file>.spec.ts`
- DB: `npm run db:generate` / `db:migrate` / `db:seed` / `db:studio` / `db:reset`
- `npm run verify` — lint + typecheck + test + build (mirrors CI)
- Desktop: `npm run desktop:dev`, `desktop:compile`, `desktop:build:linux|mac|win`

## Project Structure

- `src/` — renderer + shared code
  - `pages/` — one component per route (routes in `src/App.tsx`)
  - `components/` — `ui/` (shadcn primitives), feature folders (`board/`, `note/`,
    `whiteboard/`, `calendar/`, `account/`, `project/`, `search/`), `layout/`, `shared/`
  - `lib/` — client utils/hooks; `lib/server/` — business logic, one module per entity
  - `server/` — Hono app (`app.ts`, `entry.ts`) + thin `routes/` handlers
  - `db/` — Drizzle `schema.ts`, `migrate.ts`, `config.ts`
  - `backup/`, `sync/` — backup/restore, local sync state
- `desktop/` — Electron main process (CommonJS, bundled by esbuild); `src/premium/`
  holds the SyncEngine, safeStorage token store, and restore logic
- `scripts/` — dev orchestration, e2e reset, migrations/seed, Excalidraw asset copy
- `drizzle/` — generated SQL migrations (never edit by hand)
- `tests/` (Vitest), `e2e/` (Playwright), `docs/` (architecture, decisions, contracts)

## Architectural Rules

These boundaries are enforced — see `CONSTRAINTS.md`.

- **Renderer never touches SQLite or Node APIs.** It calls the loopback API via
  `api()` in `src/lib/client-api.ts`, or Electron via `window.masarDesktop`.
- **Route handlers stay thin.** `src/server/routes/*` validates (zod via
  `parseJsonBody`) and delegates to `src/lib/server/*`. Business logic never
  lives in route files.
- **Data access goes through `getDb()`** from `@/db` (singleton Drizzle instance).
- **Electron APIs are exposed only through the preload bridge**
  (`window.masarDesktop`); never import `ipcRenderer` in renderer code.
- **Premium sync code stays in `src/sync/`, `desktop/src/premium/`, and
  `/api/sync` routes** — see `masar-sync-development`.
- Every API handler wraps in `try/catch` → `handleRouteError()`; respond with
  `jsonOk()`; `ApiError` = client error, `ZodError` → 422 + `fieldErrors`.

## Local-First and Sync Invariants

- SQLite (`data/app.db`) is the source of truth; everything works offline.
- Local writes are captured by SQLite triggers into the `sync_changes` outbox;
  the cursor and outbox are updated in the same transaction as applied remote
  batches. Never bypass the triggers or split that transaction.
- Sync resolves causally: outbox rows capture `base_revision` and
  `client_sequence` at insert; the server assigns monotonic revisions, stamps
  `updated_at` with its own clock, and rejects stale-base edits into
  `conflicts` (whiteboards converge last-write-wins by arrival order).
  Pushes are idempotent (`Idempotency-Key`). Per-account mirror DBs live at
  `sync/<user-id>.db` guarded by `MASAR_SYNC_SCOPE`.
- A sync failure must never corrupt local data or block local use.

## Database Guidelines

- Schema: `src/db/schema.ts` (Drizzle, turso dialect). Timestamps are epoch
  milliseconds. Run `npm run db:generate` after schema edits and commit the
  generated `drizzle/` files.
- **Never modify a released migration** — Masar has existing user databases.
  Add new migrations; see the legacy-column precedent in `src/db/migrate.ts`
  (`0014_sync_change_base_revision`) and the `masar-database-migrations` skill.
- Tests use `createTestDatabase()` (`tests/helpers/test-db.ts`); never touch
  `./data/app.db` in tests.

## Security Guidelines

- Keep `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- Tokens stay in Electron main, encrypted via `safeStorage`; never expose them
  to the renderer. Validate every IPC input; never log credentials or tokens.
- All API input goes through zod schemas.

## Development Guidelines

- Search existing implementations first; reuse `components/ui`, `lib/server`
  services, and established hooks before writing new ones.
- Follow surrounding patterns (see Code Style); keep changes focused; avoid
  unrelated refactoring and new dependencies.
- Prefer `@/` import alias (configured in tsconfig, vite, vitest, desktop).

## Code Style

- Prettier: double quotes, semicolons, trailing commas, printWidth 100, LF.
- Unused variables are allowed when prefixed `_`.
- Named exports preferred (only `pages/overview-page.tsx` uses default).
- kebab-case files; PascalCase components; hooks named `useX` in `src/lib/`.
- Tailwind utilities + `cn()` from `@/lib/utils`; cva variants co-located with
  components (`buttonVariants`, `badgeVariants`).
- TypeScript strict; zod for API input validation.

## Testing

- **Vitest**: `tests/**/*.test.{ts,tsx}`, node env by default; React hook/component
  tests opt in with `// @vitest-environment jsdom` on line 1.
- **Playwright**: `e2e/*.spec.ts`, chromium, `workers: 1`. The webServer runs
  `scripts/e2e-reset.ts` + the API against `data/e2e.db` with
  `MASAR_NO_SAMPLE_SEED=1` and serves `dist/renderer` — build first. Helpers in
  `e2e/helpers.ts` (API wrappers, `window.masarDesktop` mock, drag helpers).
- No coverage thresholds.

## Definition of Done

Relevant tests pass (new logic gets tests first), `npm run typecheck` and
`npm run lint` pass, formatting is clean (`npm run format:check`), and
`npm run build` succeeds when renderer/packaging files changed. Summarise what
changed and what was verified.

## Git Workflow

- Trunk-based: PRs into `main`, squash-merged. Commits: short imperative
  lowercase summaries with PR number in parens (e.g. `bump version number (#57)`).
- Pre-commit (Husky): lint-staged (eslint --fix + prettier --write), typecheck,
  unit tests. CI runs lint/format/typecheck, unit, and e2e jobs on PRs.
- Never commit `data/` contents or build output.

## Documentation References

- `docs/architecture.md` — history and sync architecture
- `docs/decisions/` — ADRs (0001 local-first, 0002 workspace separation,
  0003 sync protocol, 0004 Electron security, 0005 migration strategy)
- `docs/api-contracts/sync-protocol.md` — premium API wire contract
- `GLOSSARY.md` — canonical domain vocabulary
- `CONSTRAINTS.md` — architectural constraints and how they are verified
