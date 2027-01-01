# Spec: UI/UX Audit & Quality Improvement — V1

Status: implemented (2027-01-01)

## Objective

Bring Masar's UI to a consistently high professional product-design standard —
**without redesigning it**. Two deliverables:

1. **Impeccable integration** — the official Impeccable skill installed into the
   repo at project scope (Claude Code + OpenCode providers), committed so it is
   available in future project sessions and to teammates, with the official
   design hook enabled and telemetry disabled.
2. **Comprehensive UI/UX audit + improvement** — audit every route, page, shared
   component, layout and interactive state across visual design, UX/interaction,
   responsive design, accessibility (WCAG 2.2 AA) and design-system coherence;
   then implement approved fixes incrementally (systemic first) and verify them
   in a real browser. All findings tracked in `docs/ui-audit.md`.

Scope note: no separate capability map — this initiative is a linear pipeline
(integrate → audit → approve findings → implement in phases → verify → report).
Cutting any phase breaks the request; each phase is the sequencing unit.

## Users and Stakeholders

- Masar desktop users (local-first project management, offline-first, premium sync).
- Engineering team: permanent quality bar, design hook in Claude Code, documented
  design-system conventions.

## Commands

- Dev: `npm run dev` (seed first: `npm run db:seed`)
- Typecheck: `npm run typecheck`
- Lint/format: `npm run lint` / `npm run format:check`
- Unit tests: `npm test` (single: `npx vitest run tests/<file>`)
- E2E: `npm run test:e2e` (build + reset e2e DB + Playwright)
- Full: `npm run verify` (lint + typecheck + test + build)
- Impeccable: `npx impeccable install` / `update` / `detect src/` / `detect <url>`

## Project Structure (relevant)

- `src/styles/globals.css` — all design tokens (Tailwind 4 `@theme inline`,
  `:root` light, `.dark` dark), custom utilities, reduced-motion kill-switch
- `src/components/ui/` — shadcn-style primitives; `shared/` — shared components;
  feature folders `board/ note/ whiteboard/ calendar/ account/ project/ search/`
- `src/pages/` — 8 routes (see `src/App.tsx`)
- `src/components/note/note-theme.css`, `whiteboard/whiteboard-theme.css` —
  BlockNote / Excalidraw token mapping (touch cautiously)
- `e2e/` (Playwright), `tests/` (Vitest), `docs/` (docs, decisions), `spec/` (specs)
- `tasks/{plan,todo}.md` — plan/task lists; `docs/ui-audit.md` — audit report

## Code Style

Existing Prettier config (double quotes, semicolons, trailing commas, printWidth
100, LF), kebab-case files, PascalCase components, `cn()` + cva variants, `@/`
alias, TypeScript strict. UI changes are class/token/JSX-only unless a logic
change demands TDD.

## Testing Strategy

- Existing suites are the regression net: Vitest (unit/component), Playwright
  e2e (38 specs, chromium, desktop + 390×844 mobile viewports).
- Visual verification: Playwright screenshot passes at 1280×720, 834×1112 and
  390×844, light + dark, before and after each phase; archived under
  `docs/assets/ui-audit/`. No visual-snapshot test infra exists; screenshots are
  the evidence, e2e is the behavioural guard.
- Impeccable detector: `npx impeccable detect src/` baseline + re-runs after
  fixes (expect decreasing finding counts). URL-detect against the dev server is
  attempted (needs a Chrome/Edge binary — Playwright's chromium will be tried via
  `CHROME_PATH`); fallback is Playwright screenshots + DOM/computed-style checks.
- No coverage thresholds.

## Boundaries

**Always**

- Preserve Masar's brand identity, tokens and intentional decisions; no palette
  or radius-scale redesign without explicit approval.
- Fix systemic/shared-component problems before isolated cosmetic ones.
- Keep all existing tests green; run `npm run verify` + `npm run test:e2e`.
- WCAG 2.2 AA where applicable; never weaken a11y for looks.
- No new runtime dependencies; reuse `components/ui` + existing tokens/hooks.
- No business-logic, API-contract, DB or architecture changes
  (`CONSTRAINTS.md`).

**Ask first**

- Any change to brand-defining styles (palette values, radius scale, font choice,
  chip pill shape).
- Adding dependencies, CI changes, or a detector job in CI.
- Changes inside BlockNote/Excalidraw theme CSS beyond token mapping.
- Route-level redesign beyond fixing a specific approved finding.

**Never**

- Redesign the app from scratch; invent generic AI patterns; fabricate findings
  or verification results; claim visual verification without performing it;
  modify released migrations; bypass architectural constraints.

## Success Criteria (testable)

1. Impeccable installed via the official installer, project scope, `claude` +
   `opencode` providers; skill/agents/commands/hook config committed with
   targeted `.gitignore` exceptions; `scripts/sync-claude-skills.mjs` unaffected
   for other skills; no existing config overwritten.
2. Hook config is the official one (SessionStart / PostToolUse Edit|Write / Stop,
   official timeouts); verified to not fire on non-UI files and to no-op when the
   engine binary is absent; no effect on OpenCode, CI or Husky.
3. `.impeccable/config.json` committed with `"telemetry": false`; detector and
   audit functionality verified working with telemetry off.
4. Claude Code discovery verified structurally (skill at
   `.claude/skills/impeccable/SKILL.md`, valid frontmatter, hooks reference the
   right path); OpenCode discovery verified (`.opencode/skills/impeccable/` +
   `.opencode/commands/impeccable.md`); update path documented in `AGENTS.md`.
5. Baseline `npx impeccable detect src/` run recorded; PRODUCT.md + DESIGN.md
   created and committed (repo root, official convention).
6. Audit covers all 8 routes + layout shell + shared components + overlays
   (command palette, dialogs, sheets, popovers, toasts) + loading/empty/error/
   success states, both themes, desktop/tablet/mobile — using impeccable's
   critique/audit + detector + rendered-browser inspection.
7. `docs/ui-audit.md` contains every finding with ID, route/component, source
   files, evidence, why it matters, design principle, severity
   (Critical/High/Medium/Low), recommended fix, dependencies/regression risk —
   with systemic findings called out separately.
8. Implementation proceeds in approved phases, systemic fixes first; each finding
   ends with an explicit status: Fixed / Partially fixed / Deferred / Not
   reproducible.
9. Before/after screenshots, responsive testing and interaction testing performed
   for implemented fixes; `npm run verify` and `npm run test:e2e` green.
10. Final report includes scope/methodology, statuses, evidence, tests and
    verification results, outstanding concerns, and permanent design-system/
    engineering guidelines adopted (or recommended) to prevent recurrence.

## Out of Scope (Deferred)

- Full design-system rebuild (storybook, separate token package, redesign) — V2.
- Redesign of BlockNote/Excalidraw editor internals beyond existing theme mapping.
- Impeccable detector in CI — proposed as a recommendation; needs separate approval.
- i18n/localisation; marketing site (masar-website); masar-api surfaces.

## Open Questions / Honest Limits

- Claude Code is not installed on this machine → discovery verification is
  structural, not a live `claude` run. (No open question; stated limit.)
- Impeccable URL-detect needs a Chrome/Edge binary; will attempt with Playwright's
  chromium via `CHROME_PATH`, otherwise fall back to Playwright screenshots + DOM.
- Whether pill-shaped chips (`rounded-full` badges/counts) are intentional brand
  → surfaced at the findings-review checkpoint, not assumed.
