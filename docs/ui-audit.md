# Masar UI/UX Audit

Status: **draft — findings presented for review (2027-01-01)**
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
audit-screenshots.ts`, 78 captures: 9 routes × 2 themes × 3 viewports +
   interaction states) and DOM audit (touch targets, heading order, overflow,
   accessible names, focus indicators, console errors).
4. **Visual review** — independent vision-model review of 24 key screenshots
   (cramped calendar cells corroborated at all viewports; everything else
   rendered clean).
5. **Manual WCAG 2.2 AA pass** on top of the above.

Honest limits: no human eye has reviewed the screenshots yet (the reviewer
model reports what it sees; you can inspect `docs/assets/ui-audit/` when
archived or the staging set). Claude Code hooks were not exercised (no Claude
Code on this machine). Electron-native window states (frameless drag band,
traffic lights) were not rendered; the web SPA in a desktop-sized viewport was.

## Findings

Severity: **Critical** (blocks task completion) · **High** (significant
difficulty or WCAG AA failure) · **Medium** (annoyance/workaround or systemic
drift) · **Low** (polish).

### Systemic

| ID  | Sev    | Finding                                                                                                                                                    | Where                                                                                                                                                                                     | Evidence                                                                                                                                                |
| --- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | High   | **No typographic scale: 356 arbitrary `text-[Npx]` values**, functional text down to 10px                                                                  | every route; e.g. `sidebar.tsx` ("workspace" 10px), `shared/task-meta.tsx` (10px/10.5px), `calendar/*` (10px), `overview-page.tsx` (10.5px kicker/body), `project-view.tsx` (10.5px meta) | detector: ~180 `undersized-ui-text` + 11 `tiny-text` across 9 scans; DOM audit confirms 10px/10.5px/11px instances                                      |
| S2  | High   | **Calendar month grid illegibility**: 10px task labels, 12px leading, cramped cells, truncation                                                            | `components/calendar/*`                                                                                                                                                                   | detector: 57 findings on calendar alone; vision review: overlapping/cramped labels at desktop, tablet and mobile; dark-mode secondary text hard to read |
| S3  | Medium | **dnd-kit sensor arrays recreated every render** → React dev warning flood + attach/detach churn on each render                                            | `layout/sidebar.tsx:402`, `board/board-view.tsx:341`                                                                                                                                      | console errors on every route load (dozens per session)                                                                                                 |
| S4  | Medium | **Sidebar icon buttons are 20×20** — below WCAG 2.5.8's 24×24 CSS px unless the spacing exception provably applies                                         | `layout/sidebar.tsx` (collapse, add project, add to project, more, reorder, move folder…)                                                                                                 | DOM audit: 10+ instances at 20×20, all routes                                                                                                           |
| S5  | Medium | **Heading skip on boards**: h1 → h3 (column titles) → h4 (task cards), no h2                                                                               | `board/board-column.tsx` (or board view header)                                                                                                                                           | detector `skipped-heading`; DOM audit heading order                                                                                                     |
| S6  | Medium | **Amber text at 4.46:1** — misses WCAG AA 4.5:1 by a hair                                                                                                  | overview metric card ("2 overdue right now"); `--warning` on `bg-warning/10`                                                                                                              | detector `low-contrast`: #bb4d00 on #fbf0df                                                                                                             |
| S7  | Low    | **Kicker-above-heading pattern**: 10.5px uppercase-ish label directly above h1/h2 ("Friday, January 1" / "Good afternoon.", "SETTINGS", "Sync", "Project") | overview, account, conflicts, project pages                                                                                                                                               | detector `kicker-above-heading` ×5 scans                                                                                                                |

### Isolated

| ID  | Sev | Finding                                                                                                                         | Where                                            | Evidence                                                |
| --- | --- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------- |
| I1  | Low | **Nested cards** (card inside card) — overview metric cards; board columns read as cards within the board                       | `overview-page.tsx`, `board/*`                   | detector `nested-cards` ×3 (+4 more) desktop, ×2 mobile |
| I2  | Low | **Side-tab accent border** on a rounded element (project view)                                                                  | `project-view.tsx`                               | detector `side-tab`                                     |
| I3  | Low | **Mobile stragglers**: single-word last lines ("first.", "projects.") in overview metric descriptions                           | `overview-page.tsx`                              | detector `straggler` ×2 at 390×844                      |
| I4  | Low | **409 GET /api/sync/conflicts on every workspace page in local mode** — console noise + wasted request; UI handles the response | `src/server/routes/sync.ts` (`requireSyncScope`) | network trace; errors.json                              |
| I5  | Low | **Sidebar list rows overflow their container by ~8px** (526 > 518)                                                              | `layout/sidebar.tsx`                             | DOM audit; no visible clipping observed on mobile       |

### Not reproducible / checked clean

- Mobile horizontal overflow: **none** on overview, calendar, conflicts,
  account, project at 390×844 (DOM audit).
- Unnamed controls: **none** — every icon-only button carries an accessible
  name.
- Focus visibility after Tab: ring visible (`box-shadow` ring on
  focus-visible); global `:focus-visible` outline exists.
- Source pattern slop (gradients, glows, hex, emoji, Inter/Roboto,
  ai-color-palette): **clean**.
- Reduced-motion kill-switch present in `globals.css`.

### Strengths to preserve

- Disciplined token usage (oklch palette, radius scale, label palette,
  elevation tokens); themes switch cleanly.
- Radix-based overlays with titles/descriptions, focus rings, `sr-only` labels.
- Empty/loading/error states are consistent and accessibly labelled.
- No decorative gradients/glows anywhere; calm, on-brand surfaces.

## Why it matters / design principles

- S1–S2: legibility is the work surface itself (brand principle: "calm over
  spectacle"; PRODUCT.md accessibility commitment; detector's 11px functional
  floor).
- S4–S6: WCAG 2.2 AA is Masar's permanent standard (PRODUCT.md) — 2.5.8 target
  size, 1.4.3 contrast, 1.3.1 heading semantics.
- S7–I2: The Quiet Path — hierarchy and restraint (DESIGN.md Do's and Don'ts:
  no kickers-as-decoration, no nested cards, no accent side-tabs).
- S3: engineering hygiene — console spam masks real errors and churns sensors.

## Proposed implementation phases

- **Phase 2 — Foundations** (systemic): S1 type scale (define a small scale in
  `@theme`, raise functional text to ≥11px, body ≥12.5px — **brand-sensitive:
  requires your approval of the exact scale**), S4 hit targets, S5 heading
  semantics, S6 contrast token (**token change — approval**), S7 kicker
  pattern, I1/I2 surface flattening (**visual-system change — approval**).
- **Phase 3 — Routes**: S2 calendar pass (calendar route group), I3 stragglers
  (overview), S3 dnd sensors (sidebar + board).
- **Deferred / decision needed**: I4 touches the sync boundary
  (`masar-sync-development`); recommend deferring unless you want the API
  change. I5 verify visually; likely scrollbar-gutter, cosmetic.

Each phase runs before/after screenshots + full suites (`npm run verify`,
`npm run test:e2e`), and the detector re-run must show counts dropping.

## Evidence index

- Staging screenshots: `/tmp/opencode/ui-audit/<theme>/<viewport>/*.png`
  (archived to `docs/assets/ui-audit/` at Phase 4).
- Detector scans: `/tmp/opencode/detect/<route>[-mobile].json` (rule ids,
  selectors, computed ratios).
- Console/DOM audit: `/tmp/opencode/ui-audit/errors.json`,
  `/tmp/opencode/dom-audit.json`.
- Reproduce: `npm run audit:setup` (not yet wired; see scripts), `npm run dev`,
  `npx tsx scripts/audit-screenshots.ts`, `npx impeccable detect --cdp 9222
--target "Masar" --json`.
