# Tasks: UI/UX Audit & Quality Improvement

Source spec: spec/SPEC-ui-audit.md

## Phase 0: Impeccable integration

- [x] Task 1: Official install + generated-file inspection
  - Acceptance: `npx impeccable install --providers=claude,opencode --scope=project`
    completes; every generated file reviewed (skill, agents, settings.json hooks,
    opencode commands/skills, `.impeccable/`); hook commands/conditions/timeouts
    match the official config; no existing configuration was overwritten
  - Verify: file diff review; hook config checked line by line
  - Files: `.claude/**`, `.opencode/**`, `.impeccable/**`
  - Note (deviation): the skill-bundle CDN (impeccable.style) is unreachable from
    this machine; installed the identical pinned release (skill-v4.13.24 @
    3218a37) via the official `npx impeccable link` + documented manual copy of
    `.claude/agents`, `.claude/settings.json`. Files verified byte-identical to
    the pinned checkout; engine 0.1.59 fetched and working.

- [x] Task 2: Git plumbing + telemetry off
  - Acceptance: targeted `.gitignore` exceptions commit `.claude/skills/impeccable`
    without changing generated-symlink behaviour for other skills; impeccable's
    `.impeccable/` ignore block appended; `"telemetry": false` in
    `.impeccable/config.json`; `node scripts/sync-claude-skills.mjs` still links
    `.agents` skills (impeccable skip warning documented); `git status` shows only
    intended files
  - Verify: sync script run; `git status` review
  - Files: `.gitignore`, `.impeccable/config.json`
  - Note: also excluded the vendored payload from eslint/prettier/lint-staged
    (byte-identical-to-upstream convention, mirroring `.agents/skills/`).

- [x] Task 3: Discovery + detector verification
  - Acceptance: Claude Code structural discovery check passes (SKILL.md at
    `.claude/skills/impeccable/SKILL.md` with valid frontmatter; settings.json
    hook paths correct); OpenCode files present (`.opencode/skills/impeccable/`,
    `.opencode/commands/impeccable.md`); `npx impeccable detect --list-rules`
    prints rules; baseline `npx impeccable detect src/` run recorded; detector
    works with telemetry off
  - Verify: baseline output saved for the report; discovery checklist documented
  - Files: verification notes → `docs/ui-audit.md` (draft)
  - Note: baseline `detect src/` = 0 pattern-rule findings (element rules need a
    rendered page — Phase 1 URL scan); mutation check on a synthetic slop file
    produced 3 findings (gradient-text, ai-color-palette ×2), proving the
    detector fires; OpenCode discovery verified live (skill visible in harness).

- [x] Task 4: Document + commit
  - Acceptance: AGENTS.md gains an Impeccable section (install/update path,
    design-hook behaviour + one-time engine download, telemetry decision,
    OpenCode `/impeccable` command); Phase 0 committed as its own change
  - Verify: `npm run format:check`; `npm run verify` green (no app code touched)
  - Files: `AGENTS.md`

## Checkpoint: After Tasks 1-4

- [x] Official install committed, hook enabled, telemetry off, baseline recorded,
      all suites green

## Phase 1: Audit

- [x] Task 5: PRODUCT.md + DESIGN.md
  - Acceptance: `/impeccable init` context written to `PRODUCT.md` (local-first
    desktop PM app, offline-first, premium sync); `/impeccable document` captures
    the existing visual system in `DESIGN.md` (tokens, radii, typography,
    shadows, chips, both themes); both committed at repo root
  - Verify: root files match `src/styles/globals.css` spot-checks
  - Files: `PRODUCT.md`, `DESIGN.md`
  - Note: user settled positioning (one workspace, multiple ways to work),
    audience (team-first, solo as on-ramp), brand commitments and WCAG 2.2 AA
    as durable standard; North Star "The Quiet Path"; Trail Green / Paper
    Warmth / Stone naming; light-lift elevation. `.impeccable/design.json`
    sidecar written + stamped.

- [x] Task 6: Rendered inspection setup
  - Acceptance: seeded dev DB + dev server; Playwright screenshot script captures
    all 8 routes × light/dark × 1280×720/834×1112/390×844 plus interaction
    spot-checks (keyboard nav, focus rings, dialogs/sheets/popovers)
  - Verify: screenshots exist for every route/viewport/theme combination
  - Files: `scripts/audit-screenshots.ts`, staging output
  - Note: `scripts/audit-setup.ts` ensures the local user row + seeds sample
    data (2 boards, 18 tasks, 10 labels); 78 screenshots captured; CDP
    Chromium on :9222 for impeccable rendered scans.

- [x] Task 7: Detector + heuristics + critique/audit
  - Acceptance: full `npx impeccable detect src/` triaged (intentional waivers
    documented); impeccable critique/audit applied per surface (overview,
    sidebar, board, calendar, project, note/whiteboard themed areas, account,
    conflicts, overlays); manual WCAG 2.2 AA pass (contrast, keyboard, labels,
    touch targets); URL-detect attempted via `CHROME_PATH` (fallback documented)
  - Verify: findings list with evidence (rule ids, file:line, screenshots)
  - Files: findings notes → `docs/ui-audit.md` draft
  - Note: source detect = 0 pattern findings (verified detector fires via a
    synthetic slop file); rendered scans via `detect --cdp 9222` (CHROME_PATH
    URL mode couldn't attach — CDP mode used instead); DOM audit + console
    trace + independent vision-model review of 24 screenshots; findings
    consolidated in the report.

- [x] Task 8: Audit report draft
  - Acceptance: `docs/ui-audit.md` with methodology, scope, findings (ID,
    route/component, files, evidence, impact, principle, severity, recommended
    fix, dependency/risk), systemic-vs-isolated section, proposed implementation
    phases
  - Verify: user reviews; findings + phase assignment approved
  - Files: `docs/ui-audit.md`

## Checkpoint: After Tasks 5-8

- [ ] Findings, severities and phase assignment reviewed and approved by user
      (no application code changed before this)

## Phase 2: Design-system foundations (refined per approved findings)

- [x] Task 9: Typography scale — `text-2xs`/`text-body` tokens, all sizes
      <15px consolidated, tailwind-merge configured (F1), `tests/cn.test.ts`,
      DESIGN.md + sidecar restamped
- [x] Task 10: Chip/count primitives — assessed: single-consumer duplication;
      unified paddings directly, extraction deferred (noted in report)
- [x] Task 11: Surface discipline — effort tiles flattened, column lanes
      borderless, empty-state blur blob removed (I1/I2)
- [x] Task 12: Systemic a11y fixes — label palette contrast (S6), sidebar hit
      targets (S4), heading order (S5), kickers (S7)

## Phase 3: Route-level fixes

- [x] Task 13: Calendar route group (S2) — chip leading/spacing pass;
      detector 59 → 0
- [x] Task 14: Overview (I3 stragglers via text-balance) + dnd sensor
      stabilisation (S3)
- [x] Task 15: I5 sidebar overflow — verified gone; I4 deferred by user
      decision; I2 accepted as intentional (documented)

## Phase 4: Verification & report

- [x] Task 17: Full verification + evidence archive — verify green, e2e 164
      passed (1 pre-existing flake F2), detector re-scans (table in report),
      before/after pairs archived + independently reviewed
- [x] Task 18: Finalise docs/ui-audit.md + statuses + backlog

## Checkpoint: After Tasks 9-18

- [ ] Final user review of the audit report and evidence
