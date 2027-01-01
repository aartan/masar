# Masar UI/UX Audit

Status: **implementation in progress — Phase 2 and Phase 3 fixes landed (2027-01-01)**
Scope: all 8 routes, layout shell, shared components and overlays, light + dark
themes, desktop (1280×720) / tablet (834×1112) / mobile (390×844).
Spec: `spec/SPEC-ui-audit.md` · Plan: `tasks/plan.md` · Brand: `DESIGN.md` ·
Product: `PRODUCT.md`.

## Methodology

1. **Source detection** — `npx impeccable detect src/` (63 deterministic rules):
   **0 pattern-rule findings** (no gradients, glows, hex-in-components, emoji,
   overused fonts). Verified the detector fires with a synthetic slop file
   (3 findings).
2. **Rendered detection** — impeccable engine attached to a live Chromium
   (CDP, Playwright's build) scanning each route at 1280×720 and 390×844:
   contrast and typography computed from rendered pixels.
3. **Browser inspection** — Playwright screenshot harness (`scripts/
audit-screenshots.ts`, 9 routes × 2 themes × 3 viewports + interaction
   states) and DOM audit (touch targets, heading order, overflow, accessible
   names, focus indicators, console errors).
4. **Visual review** — independent vision-model review of 24 screenshots
   (initial pass) and before/after comparison of 9 pairs (verification pass).
5. **Manual WCAG 2.2 AA pass** on top of the above.

Honest limits: no human eye has reviewed the screenshots (the reviewer model
reports what it sees; all captures are archived under `docs/assets/ui-audit/`
for your inspection). Claude Code hooks were not exercised (no Claude Code on
this machine). Electron-native window states (frameless drag band, traffic
lights) were not rendered; the web SPA in a desktop-sized viewport was.

## Findings and status

Severity: **Critical** (blocks task completion) · **High** (significant
difficulty or WCAG AA failure) · **Medium** (annoyance/workaround or systemic
drift) · **Low** (polish).

### Systemic

| ID  | Sev  | Finding                                                                                                                     | Where                                                 | Status                                                                                                                                                                                                                                                                                                                                                                      |
| --- | ---- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | High | No typographic scale: 356 arbitrary `text-[Npx]` values, functional text down to 10px (~180 detector hits)                  | every route                                           | **Fixed** — `text-2xs` (11px) + `text-body` (13px) tokens in `@theme`; all sizes <15px consolidated (193/109 instances); tailwind-merge configured so the custom tokens don't swallow text-colour classes (see F1 below)                                                                                                                                                    |
| S2  | High | Calendar month grid illegibility: 10px labels, cramped cells (57 detector hits)                                             | `components/calendar/*`                               | **Fixed** — chip text 11px with looser leading (`leading-3.5`), `py-0.5`, `gap-1` cell spacing; detector: calendar 59 → **0**; e2e calendar specs green                                                                                                                                                                                                                     |
| S3  | Med  | dnd-kit sensor arrays recreated every render (console flood, attach/detach churn)                                           | `sidebar.tsx:402`, `board-view.tsx:341`               | **Fixed** — stable module-level options + memoized sensor arrays; console noise reduced from dozens per render to one dev-mode warning per DndContext mount (upstream `useSensorSetup` deps design — documented residual)                                                                                                                                                   |
| S4  | Med  | Sidebar icon buttons 20×20 below WCAG 2.5.8                                                                                 | `sidebar.tsx`                                         | **Fixed** — hit areas now 24px; DOM audit: 0 undersized targets, 0 circle overlaps (was 1)                                                                                                                                                                                                                                                                                  |
| S5  | Med  | Heading skip h1→h3 on boards                                                                                                | `board-column.tsx`, `task-card.tsx`, `board-view.tsx` | **Fixed** — columns h2, task titles h3; detector `skipped-heading` gone                                                                                                                                                                                                                                                                                                     |
| S6  | Med  | Label palette contrast: all 6 label colours failed 4.5:1 in both themes (2.9–3.7:1; detector only surfaced amber at 4.46:1) | `globals.css` label tokens                            | **Fixed** — light fg darkened / dark bg deepened per colour; all 12 pairs now ≥4.6:1 (computed)                                                                                                                                                                                                                                                                             |
| S7  | Low  | Kicker-above-heading pattern (10.5px uppercase labels above h1s)                                                            | overview, account, conflicts, project                 | **Partially fixed** — kickers removed from account, conflicts and project; the overview date kicker above "Good afternoon." was **restored as an intentional, overview-specific design choice** (user decision, 2027-01-01) using the 11px `text-2xs` token; the rendered-detector `kicker-above-heading` rule carries a scoped ignore for that element (reason documented) |

### Isolated

| ID  | Sev | Finding                                                                  | Where                                            | Status                                                                                                                                                                                                                       |
| --- | --- | ------------------------------------------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | Low | Nested cards (effort tiles in card; board columns read as cards)         | `overview-page.tsx`, `board-column.tsx`          | **Fixed** — effort tiles flattened (no border/bg); column lanes borderless tinted regions; empty-state decorative blur blob removed (brand anti-glow)                                                                        |
| I2  | Low | Side-tab accent border on rounded element                                | `project-overview-parts.tsx`, `project-view.tsx` | **Not reproducible** — the flagged elements are a folder-tree connector line and a segmented-control divider, both intentional affordances; removing them would harm hierarchy. Recorded as a detector over-match, accepted. |
| I3  | Low | Mobile stragglers (single-word last lines)                               | `overview-page.tsx`                              | **Fixed** — `text-balance` on section descriptions and metric details                                                                                                                                                        |
| I4  | Low | 409 GET /api/sync/conflicts in local mode (console noise; UI handles it) | `src/server/routes/sync.ts`                      | **Deferred** (user decision — sync boundary)                                                                                                                                                                                 |
| I5  | Low | Sidebar list rows overflowing container by ~8px                          | `sidebar.tsx`                                    | **Fixed / not reproducible** — current DOM audit shows zero overflowing elements; sidebar 263/263px                                                                                                                          |

### Found during implementation

| ID  | Sev  | Finding                                                                                                                                                                                                            | Status                                                                                                                         |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| F1  | High | tailwind-merge misclassified the new `text-body`/`text-2xs` font-size tokens as text colours, silently dropping `text-primary-foreground` — the primary "New task" button rendered Ink-on-Trail-Green at **1.8:1** | **Fixed** — `extendTailwindMerge` with an explicit `font-size` classGroup for `2xs`/`body`; regression test `tests/cn.test.ts` |
| F2  | Low  | Pre-existing flaky e2e: `board.spec.ts:581` (card drag under sort orders) fails intermittently on this machine — reproduced identically with and without the audit changes; passes with retry                      | **Documented** — pre-existing, not caused by this initiative; flagged for the team                                             |
| F3  | Low  | Residual dnd-kit mount-time dev warning (upstream `useSensorSetup` maps sensors into effect deps; their source carries a TO-DO)                                                                                    | **Documented** — cosmetic dev-only; no runtime churn                                                                           |

### Not reproducible / checked clean

- Mobile horizontal overflow: **none** on overview, calendar, conflicts,
  account, project at 390×844 (DOM audit).
- Unnamed controls: **none** — every icon-only button carries an accessible
  name.
- Focus visibility after Tab: ring visible; global `:focus-visible` outline
  exists.
- Source pattern slop (gradients, glows, hex, emoji, Inter/Roboto,
  ai-color-palette): **clean**.
- Reduced-motion kill-switch present in `globals.css`.

## Detector before → after (rendered scans)

| Route                                  | Before                                                            | After                                              |
| -------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------- |
| Overview                               | 43 (37 undersized, kicker, tiny-text, low-contrast, nested-cards) | 1 (11px meta row at the approved floor — accepted) |
| Space/board                            | 29 (25 undersized, nested-cards ×3, skipped-heading)              | **0**                                              |
| Calendar                               | 59 (57 undersized, tiny-text)                                     | **0**                                              |
| Account / conflicts / delete / project | 3–18 each                                                         | **0**                                              |
| Mobile overview / space                | 44 / 16                                                           | **0**                                              |

## Strengths to preserve

- Disciplined token usage (oklch palette, radius scale, label palette,
  elevation tokens); themes switch cleanly.
- Radix-based overlays with titles/descriptions, focus rings, `sr-only` labels.
- Empty/loading/error states are consistent and accessibly labelled.
- No decorative gradients/glows anywhere; calm, on-brand surfaces.

## Verification performed

- `npm run verify` green (lint, typecheck, 1159 unit tests, build) after each
  increment.
- `npm run test:e2e`: **165 passed** (final run; the one flaky test F2 passed
  in this run — pre-existing flake, not a regression).
- Rendered detector re-scans: see table above.
- DOM audits: touch targets 0 violations, heading order fixed, sidebar overflow
  cleared, mobile overflow none.
- Before/after screenshot pairs archived in `docs/assets/ui-audit/{before,after}/`
  (9 pairs, light theme, desktop + mobile). Independent vision review of the
  pairs: **8 of 9 pairs judged better, 1 unchanged, zero visual regressions**
  (typography hierarchy, calendar spacing, mobile overview consolidation,
  cleaner error states). Note: the reviewer is a small local vision model and
  flagged differing board names between captures (same DB, different default
  board) — the review focused on visual qualities, not content.
- Label palette contrast recomputed: all 12 fg/bg pairs ≥4.6:1.

## Remaining backlog (deferred)

- I4: skip the conflicts fetch in non-sync workspaces (sync boundary).
- Optional: extract a shared `CountChip` once it has a second real consumer
  (currently single-consumer duplication; padding unified instead).
- Consolidate the remaining arbitrary sizes ≥15px (display numerals) into
  tokens opportunistically.
- Consider the impeccable detector in CI (`--sarif` + CodeQL upload) as a
  permanent quality gate.

## Evidence index

- Screenshots: `docs/assets/ui-audit/before/`, `docs/assets/ui-audit/after/`.
- Detector scans: `/tmp/opencode/detect/<route>[-after].json` (rule ids,
  selectors, computed ratios).
- Console/DOM audits: `/tmp/opencode/ui-audit/errors.json`,
  `/tmp/opencode/dom-audit.json`.
- Reproduce: `npm run audit:setup`, `npm run dev`, `npm run audit:screenshots`,
  `npx impeccable detect --cdp 9222 --target "Masar" --json`.
