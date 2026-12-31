# 0008 — Profile pictures: avatar storage, identity propagation and deterministic fallback colours

- **Status:** accepted
- **Date:** 2026-12-31

## Context

Premium accounts need a profile picture that renders consistently wherever
user identities appear (task owners, assignees, collaborator lists, comments),
and accounts without one need an improved initials-based fallback avatar. The
requirements exclude avatar libraries, name-derived colours, image binaries in
SQLite or task records, and any database field that merely stores a derived
colour.

## Decision

### Storage and delivery

- Avatar pictures reuse the existing masar-api image pipeline: images of kind
  `avatar` live under the same per-user R2 prefix (`users/<userId>/`), with
  `users.avatar_image_id` referencing the current picture
  (`ON DELETE SET NULL`). Account deletion therefore already wipes the objects
  (`deleteAllForUser`) and the metadata row cascades; no new storage
  infrastructure.
- New endpoints `POST /v1/profile/avatar` (multipart, 5 MiB cap,
  `Idempotency-Key` bytes-fingerprinted like images) and
  `DELETE /v1/profile/avatar`; both session-authenticated and entitlement
  gated. Replacing or removing a picture deletes the previous image.
- `GET /v1/images/:imageId` serves `avatar`-kind images to any authenticated
  user (profile data), while every other kind remains owner-scoped. Delivery
  stays on the existing private authenticated proxy — no public URLs, no CDN.
- Avatars are processed square: static first frame, centre `cover` crop to
  ≤512px, WebP quality 85 — never animated, never upscaled from small sources.

### Identity propagation

- The assignment directory (`GET /v1/projects/:projectId/assignment-directory`)
  is the single channel for other users' pictures: identities carry `imageUrl`
  (`/v1/images/<imageId>` or null). Deleted identities keep the tombstone
  (`name: null, imageUrl: null`). Nothing enters sync entities, task rows or
  the outbox.
- A `profile_changed { userId }` SSE event (same hub as `membership_changed`)
  reaches the account and every shared-project collaborator; the desktop
  refreshes the affected directory caches over a new IPC channel, with the
  existing sync-completion healing as the offline backstop.
- The desktop rewrites premium-relative paths to the local loopback proxy
  (`/api/images/<imageId>`) when caching identities; the account page renders
  the user's own picture from `GET /v1/auth/me` (`imageUrl`), re-fetched on
  status refresh.

### Deterministic fallback colours

- A pure client module (`src/lib/avatar-colors.ts`) maps the stable user id to
  one of 10 curated accessible colours (white text, ~≥4.5:1 contrast) via
  FNV-1a + a Murmur-style avalanche, selected by consistent hashing over fixed
  per-colour anchors. Assignments are independent of palette ordering, and
  appending colours in future releases only re-assigns users near the new
  anchor. No database field, no server state, no randomness at render time.
- `UserAvatar` takes the user id, the comment surface unifies onto it (legacy
  comments without `author_id` keep the muted fallback), and deleted users
  always render the generic tombstone icon — never initials, pictures or
  palette colours.

## Consequences

- No new dependencies or infrastructure; both repos stay deployable
  independently (new fields are additive and ignored by older clients).
- Profile pictures are premium-only: free/local workspaces have no account to
  store them against.
- Former collaborators keep their picture (their account still exists);
  deleted accounts lose it everywhere.
