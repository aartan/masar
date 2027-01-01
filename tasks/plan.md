# Implementation Plan: UI/UX Audit & Quality Improvement

Source spec: spec/SPEC-ui-audit.md (approved 2027-01-01)

## Overview

Official Impeccable integration (Claude Code + OpenCode, project scope, committed,
hook on, telemetry off) → comprehensive rendered + static audit of the whole app →
findings report in `docs/ui-audit.md` → approved fixes implemented in phases
(systemic/shared first) → browser verification → final report with per-finding
status and permanent guidelines.

## Architecture Decisions

- **Integration**: `npx impeccable install --providers=claude,opencode --scope=project`
  (official lifecycle, `npx impeccable update` for upgrades). Committed via targeted
  `.gitignore` exceptions under the generated-symlink ignore rule
  (`!/.claude/skills/`, `!/.claude/skills/impeccable/**`); `.claude/settings.json`,
  `.claude/agents/`, `.opencode/skills/`, `.opencode/commands/` are not ignored and
  are committed as-is. `.agents/skills/` vendoring + `sync-claude-skills.mjs`
  untouched (impeccable is not an `.agents` skill; no symlink conflict since
  `.claude/skills/impeccable` is a real directory the script will skip, verified).
- **Hooks**: official settings.json committed unchanged (3 hooks, official
  timeouts). Verified: PostToolUse matcher is Edit|Write with internal UI-file
  filtering in `scripts/impeccable hook` (checked at install time); the `[ ! -f
… ] ||` guard makes hooks no-op when the skill is absent; no OpenCode/CI/Husky
  interaction.
- **Privacy**: `"telemetry": false` in `.impeccable/config.json` (committed);
  verified detect/audit unaffected.
- **Audit method**: impeccable critique/audit per surface + `npx impeccable
detect` (source + dev-server URL if a Chrome binary is usable) + Playwright
  rendered inspection (3 viewports × 2 themes) + manual WCAG 2.2 AA pass.
  Evidence-first: every finding carries file:line, rule id and/or screenshot.
- **Fix strategy**: systemic design-system fixes first (type scale, chip/count
  primitives, surface discipline), then route-level fixes; class/token/JSX-only
  changes unless logic changes (then TDD). Brand-sensitive changes gated at the
  findings-review checkpoint.
- **Docs**: `docs/ui-audit.md` (report), `docs/assets/ui-audit/` (screenshots),
  `PRODUCT.md` + `DESIGN.md` at repo root (impeccable convention), AGENTS.md
  note for integration/update path, spec at `spec/SPEC-ui-audit.md`.

## Task List

### Phase 0: Impeccable integration

- [ ] T1 Run `npx impeccable install --providers=claude,opencode --scope=project`;
      inspect every generated file (skill, agents, settings.json hooks, opencode
      commands/skills, `.impeccable/`); confirm hook commands/conditions/timeouts
      match the official config; confirm no existing config was overwritten.
  - Verify: file diff review; hook config spot-checked line by line.
- [ ] T2 Git plumbing: targeted `.gitignore` exceptions for
      `.claude/skills/impeccable`; append impeccable's `.impeccable/` ignore
      block; set `"telemetry": false` in `.impeccable/config.json`; run
      `node scripts/sync-claude-skills.mjs` and confirm other skills still link
      (impeccable skip warning expected and documented); `git status` shows only
      intended files.
  - Verify: sync script run; `git status` review.
- [ ] T3 Verification: Claude Code structural discovery check (SKILL.md
      frontmatter + settings.json path references); OpenCode discovery check
      (`.opencode/skills/impeccable/` + `commands/impeccable.md`; note if a
      session restart is needed for hot discovery); `npx impeccable detect
    --list-rules` + baseline `npx impeccable detect src/` (record counts);
      confirm telemetry-off does not affect detection.
  - Verify: baseline recorded for the report; discovery checklist documented.
- [ ] T4 Document + commit: AGENTS.md section (integration, `npx impeccable
    update`, hook behaviour + one-time engine download, telemetry decision,
      OpenCode `/impeccable` command); commit Phase 0 as its own change.
  - Verify: `npm run format:check`; `npm run verify` still green (no app code
    touched).

### Checkpoint: integration

- [ ] Official install committed, hook enabled, telemetry off, baseline recorded,
      docs in place, all suites green.

### Phase 1: Audit

- [ ] T5 Product/design context: run `/impeccable init` (answers from repo facts:
      local-first desktop PM app, offline-first, premium sync) → `PRODUCT.md`;
      run `/impeccable document` → `DESIGN.md` capturing the existing visual
      system (tokens, radii, typography, shadows, chips, both themes). Commit.
  - Verify: root files match `src/styles/globals.css` spot-checks.
- [ ] T6 Rendered inspection setup: seeded dev DB + dev server; add a dev-only
      Playwright screenshot script (all 8 routes × light/dark ×
      1280×720/834×1112/390×844) + interaction spot-checks (keyboard nav, focus
      rings, dialogs/sheets/popovers) into a staging area.
  - Verify: screenshots exist for every route/viewport/theme.
- [ ] T7 Detector + heuristics: full `npx impeccable detect src/` triage
      (intentional waivers documented, e.g. label palette, system font);
      impeccable critique/audit passes per surface (overview, sidebar, board,
      calendar, project, note/whiteboard themed areas, account, conflicts,
      overlays); manual WCAG 2.2 AA pass (contrast, keyboard, labels, touch
      targets); attempt URL-detect via `CHROME_PATH` (fallback documented).
  - Verify: findings list with evidence (rule ids, file:line, screenshots).
- [ ] T8 Audit report draft: `docs/ui-audit.md` — methodology, scope, findings
      (ID, route/component, files, evidence, impact, principle, severity,
      recommended fix, dependency/risk), systemic-vs-isolated section, proposed
      implementation phases.
  - Verify: user reviews; findings + phase assignment approved.

### Checkpoint: findings approval

- [ ] Findings, severities and phase assignment reviewed and approved (user gates
      brand-sensitive decisions here).

### Phase 2: Design-system foundations (systemic fixes — refined per approved findings)

- [ ] T9 Typography scale: consolidate the ~356 arbitrary `text-[Npx]` values
      into a small token-based type scale (extended `@theme` utilities); normalise
      fractional sizes; audit `font-display` usage.
  - Verify: grep count of `text-[` drops; e2e green; before/after screenshots.
- [ ] T10 Chip/count primitives: extract duplicated task-count chip, date chip,
      label chip patterns into shared components/utilities; unify chip radii
      (pending brand decision at findings review).
  - Verify: component tests (TDD); e2e green; screenshots.
- [ ] T11 Surface discipline: consistent card/popover/dialog radius, border and
      shadow usage; reduce flagged nested-card noise; no new decorations.
  - Verify: e2e green; before/after screenshots at 3 viewports.
- [ ] T12 Systemic a11y fixes: focus visibility, labels, contrast and touch
      targets flagged across shared components.
  - Verify: keyboard-only pass; e2e green; screenshots.

### Checkpoint: foundations

- [ ] `npm run verify` + `npm run test:e2e` green; visual before/after reviewed;
      detector re-run shows improvement.

### Phase 3: Route-level fixes (per approved findings)

- [ ] T13–T16 One task per route group (overview; board+task surfaces; calendar+
      conflicts; account+project/notes/whiteboards) implementing approved
      findings, each ≤5 files, with acceptance criteria copied from the approved
      report and verified via screenshots + e2e.
  - Verify: per-task focused tests + screenshots; e2e green after each.

### Checkpoint: routes

- [ ] All approved route findings implemented; suites green; responsive + both
      themes re-verified.

### Phase 4: Verification & report

- [ ] T17 Full verification: `npm run verify`, `npm run test:e2e`, before/after
      screenshot comparison archived to `docs/assets/ui-audit/`, responsive +
      interaction re-testing, impeccable re-detection (counts down vs baseline),
      hook sanity note.
  - Verify: all commands green; evidence archived.
- [ ] T18 Finalise `docs/ui-audit.md` (per-finding status: Fixed / Partially
      fixed / Deferred / Not reproducible; tests + verification results;
      outstanding concerns; prevention guidelines); permanent design-system/
      engineering guideline recommendations (incl. optional CI detector job);
      update AGENTS.md pointer; spec status → implemented; archive the completed
      profile-pictures tasks to `tasks/archive/` and write the new
      `tasks/{plan,todo}.md`.

### Checkpoint: complete

- [ ] All success criteria met; final review with user.

## Risks and Mitigations

| Risk                                              | Impact | Mitigation                                                          |
| ------------------------------------------------- | ------ | ------------------------------------------------------------------- |
| Shared-component changes cause visual regressions | High   | e2e suite + before/after screenshots per phase; small tasks         |
| e2e selectors break from markup changes           | Med    | Prefer class/text-level changes; run e2e after each task            |
| Impeccable URL-detect can't find a Chrome binary  | Low    | `CHROME_PATH` attempt; Playwright screenshots + DOM checks fallback |
| OpenCode skill not hot-discoverable mid-session   | Low    | Read SKILL.md directly; note restart; CLI detector always available |
| Brand-sensitive tokens changed without approval   | Med    | Findings-review checkpoint gates palette/radius/font decisions      |
| BlockNote/Excalidraw theme CSS fragile            | Med    | Token-mapping-only changes; e2e covers note/whiteboard flows        |
| Hook noise in future Claude Code sessions         | Low    | Official config; no-op guard when skill absent; documented          |

## Open Questions

- Phase 3 task contents depend on approved findings (structure fixed, tasks filled
  at the findings checkpoint).
- CI detector job: recommend as prevention guideline; needs explicit approval.
- `tasks/plan.md` + `tasks/todo.md` currently hold the completed profile-pictures
  plan → proposed: archive to `tasks/archive/` before writing this plan's tasks.
