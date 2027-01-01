# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary (commercial audience):** small teams and collaborative knowledge
  workers who need a shared environment to organise projects, information and
  work. They adopt Masar as a team, via premium sync and shared projects.
- **Secondary (acquisition channel):** individual knowledge workers —
  developers, researchers, planners — running their own free local workspace.
  The solo experience must remain genuinely useful as a standalone product and
  make the transition to team collaboration natural and valuable.

## Product Purpose

Masar is a workspace for organising projects, knowledge and work: group related
work into projects, choose a Kanban space, a whiteboard, or a note for each
space, and keep tasks, due dates and progress in one place. Success means teams
and individuals reach for Masar daily to plan, track and discuss their work —
and premium collaboration feels worth paying for without the free workspace
ever feeling crippled.

## Positioning

Primary value proposition: **"Bring projects, tasks, ideas and notes together.
Switch between boards, whiteboards and notes to organise work your way."** The
defining proposition is workflow flexibility without fragmentation — one
connected workspace, multiple ways of working.

- **Product differentiator:** connected projects, tasks, ideas, notes and
  visual working methods (Kanban, whiteboards, notes) in one place.
- **Technical advantage:** local-first architecture and personal data
  ownership (supporting claim, not the headline).
- **Commercial model:** individual entry point (free local workspace, no
  account) with premium team collaboration (sync, shared projects, roles) as
  the upgrade proposition.

Preserve the existing website messaging unless a separate marketing review is
explicitly requested.

## Operating Context

- Desktop application (macOS, Windows, Linux), distributed via GitHub Releases.
- Used for real work: planning sprints and personal projects, brainstorming on
  whiteboards, writing specs and meeting notes, scheduling work on a calendar,
  tracking tasks with priorities, effort sizes, labels, subtasks, dependencies
  and comments.
- Core functionality works fully offline; SQLite on the device is the source of
  truth. Premium users sync across devices and collaborate through shared
  projects with owner/editor/viewer roles.

## Capabilities and Constraints

- Hierarchy: Workspace → Projects → Folders (optional, unlimited depth) →
  Spaces (Kanban / Whiteboard / Note) → Tasks. Terminology is canonical in
  `GLOSSARY.md`.
- Tasks: title, description, status column, priority, effort size, due date,
  labels, images (up to 20), subtasks, dependencies (blocked state is
  informational), comments.
- Workspace overview dashboard (metrics, effort breakdown, projects, upcoming,
  space progress, workload by priority, recent activity); calendar month/week/
  day views with drag-to-schedule; Cmd/Ctrl+K search; keyboard shortcuts.
- Backup & restore: versioned JSON export; restore replaces (never merges),
  confirmed by typing `RESTORE`.
- Cloud sync: free local workspace vs premium per-account mirror; causal,
  conflict-aware sync; conflicts resolved cloud/local per entity. A sync
  failure never corrupts local data or blocks local use.
- Architecture: Electron + React + Vite + Tailwind CSS 4 + Hono loopback API +
  Drizzle/SQLite. Renderer never touches the database or Node APIs directly.
  Premium sync, auth and entitlements live in the sibling `masar-api` repo.
- Deliberately absent: auth/Stripe/entitlement logic in this repo; in-app
  marketing content beyond account/billing flows.

## Brand Commitments

- Preserve the **Masar** name and the path metaphor (مسار — direction, purpose,
  the journey from idea to achievement).
- Calm, warm-neutral visual palette with dark green as the primary brand
  colour; established system typography; restrained, purposeful, professional
  tone.
- Avoid flashy gradients, neon colours, excessive decoration, and playful or
  toy-like aesthetics.
- Preserve existing brand tokens and intentional design decisions; improve
  consistency and execution without redesigning or reinterpreting the
  established identity.

## Evidence on Hand

- Product copy and feature descriptions: `README.md`.
- Domain vocabulary: `GLOSSARY.md`.
- Rendered screenshots: `docs/assets/*.png` (projects, overview, board, task
  details, calendar, notes, whiteboard).
- Specs and decisions: `spec/*.md`, `docs/decisions/*.md`, `docs/architecture.md`.
- No user testimonials, pricing benchmarks, or press to reference; do not
  fabricate any.

## Product Principles

1. **One workspace, many ways to work.** Connected projects, tasks, ideas and
   notes; boards, whiteboards and notes are equal citizens.
2. **Local-first always.** Everything works offline; data belongs to the user;
   sync and collaboration are additive, never prerequisites.
3. **The free workspace is a real product.** Individual use stands on its own
   and is the natural path to team adoption — never a crippled demo.
4. **Calm over spectacle.** Restrained, professional surfaces that let the work
   be the focus.
5. **Accessible by default.** WCAG 2.2 AA is the standing bar for every surface.

## Accessibility & Inclusion

WCAG 2.2 AA is Masar's permanent accessibility standard, applied to all future
features, components and interface improvements — keyboard navigation, focus
visibility, contrast, semantic structure, accessible names, form feedback and
interactive component behaviour, considered through design, implementation and
verification.
