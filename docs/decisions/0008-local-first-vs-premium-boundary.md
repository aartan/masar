# 0008 — Local-first core vs. premium online services

- **Status:** accepted
- **Date:** 2026-12-30

## Context

Masar is a public, local-first desktop application. Online capabilities are
paid premium features implemented by the private sibling service
(`masar-api`, package `masar-sync-api`). Architecture reviews repeatedly
produced proposals that blurred this line (access gating, notification
state, sync contracts), so the boundary is recorded as a first-class
constraint.

## Decision

Repository responsibilities are split:

**Public desktop (`masar`)**

- Local-first project/document functionality: SQLite, offline operation,
  boards, notes, whiteboards.
- Local persistence machinery sync depends on: outbox capture, cursor,
  pull application, conflict application, backup/restore, revocation export.
- Device-local UX state (UI gating, plus the account-scoped local pending
  queue and monotonic overlay for cloud-owned notification state).
- A clearly defined integration layer for premium capabilities: the
  loopback API (renderer/Hono), the premium wire client, and the Electron
  main process's sync engine.

**Private premium service (`masar-api`)**

- Online synchronization authority: revision assignment, causal
  resolution, conflict storage, fan-out replication.
- Collaboration: membership, invitations, revocation, roles, and authoritative
  per-account notification read/dismissed state.
- Entitlements and subscription enforcement.
- Notification generation, dedupe, delivery, recipient scoping.
- Auth and session issuance.

## Principles

- Premium online functionality must never become a prerequisite for core
  local-first functionality; the app stays fully useful offline and
  unauthenticated.
- Online business logic lives in `masar-api` wherever appropriate; the
  desktop never duplicates it.
- The desktop interacts with premium through explicit, stable, typed
  contracts only: `docs/api-contracts/sync-protocol.md` (canonical copy in
  `masar-api`, mirrored here) and `desktop/src/premium/client.ts` (the
  desktop's typed mirror). Never shared source modules between repos.
- Private service implementation details stay private; the desktop mirrors
  contracts, not implementations.
- Local access rules (e.g. archived) and premium collaboration Roles are
  distinct concepts; the desktop may combine them into a UX-only Access
  gate (see GLOSSARY.md) but must never derive membership from them.
- Premium enforcement is authoritative on the server. Client-side checks
  are UX only — an unresolved Role gates as read-only, never as owner.
- Desktop-internal conventions (e.g. the `invite:` notification id space)
  never cross the premium API boundary.
- Every proposed module extraction is evaluated against this boundary
  before implementation.

## Consequences

- Architecture reviews must weigh ownership before deepening modules.
- Cross-repo changes follow the wire-contract procedure (sync-protocol.md
  change procedure); no unilateral contract drift.
- ADR-0006/0007 collaboration decisions remain consistent with this
  boundary (desktop holds caches for offline gating; server authoritative).
