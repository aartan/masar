# Implementation Plan: Profile Customisation & Profile Pictures

Source spec: spec/SPEC-profile-pictures.md (approved 2026-12-31)

## Overview

Premium users get a profile picture (upload/preview/replace/remove) stored in the
existing masar-api R2 + sharp image pipeline behind a new `avatar` image kind and
`users.avatar_image_id`. The assignment directory starts returning real `imageUrl`
values; the desktop propagates them through the existing membership-refresh
machinery plus a new `profile_changed` SSE event. Users without pictures get a
deterministic userId-derived background colour on the unified `UserAvatar`.

## Architecture Decisions

- **Storage**: reuse masar-api images pipeline (R2 + sharp + idempotency);
  `avatar` kind + `users.avatar_image_id` FK (`ON DELETE SET NULL`); objects
  under the existing `users/<userId>/` prefix so account deletion already wipes
  them. No binaries in SQLite, no per-task copies.
- **Processing**: dedicated avatar branch — static first frame, `fit: cover`
  centre crop 512x512, WebP quality 85; 5 MiB cap (existing generic images stay
  as-is).
- **API**: new `/v1/profile` routes (`POST/DELETE /v1/profile/avatar`, auth +
  entitlement + 5 MiB bodyLimit + Idempotency-Key); `/v1/auth/me` gains
  `imageUrl`; avatar images readable by any authenticated user (others stay
  owner-scoped).
- **Propagation**: `profile_changed { userId }` via the existing SSE hub to the
  user + all shared-project members; desktop forwards over a new IPC channel and
  refreshes directory caches; sync-completion healing is the offline backstop.
- **URLs**: premium returns `/v1/images/<id>`; desktop rewrites to local
  `/api/images/<id>` (renderer has no premium token); small avatars use
  `?variant=thumb`; image-id change on replace busts caches.
- **Colours**: pure client module — 10-colour accessible palette, FNV-1a hash of
  `userId`, consistent-hash ring with fixed per-colour anchors (palette-order
  independent, append-only stable). No DB field, no server state.

## Task List

### Phase 1: profile-images foundation (masar-api)

- [ ] T1 Migration: widen `images_kind_check` to `'avatar'`; add
      `users.avatar_image_id text NULL` FK -> `images(id)` ON DELETE SET NULL.
- [ ] T2 `IMAGE_KINDS` + avatar processing branch (static, 512px cover-crop,
      quality 85); replace the "avatar rejected" test with acceptance tests.
- [ ] T3 Profile service + routes (`POST/DELETE /v1/profile/avatar`);
      `/v1/auth/me` + `publicUser` gain `imageUrl`; old-image cleanup; publish
      `profile_changed`.
- [ ] T4 Avatar visibility rule in image GET (any authenticated user for kind
      avatar); `listAssignmentDirectory` returns real `imageUrl` (deleted stays
      null).
- [ ] T5 Contract docs update; account deletion wipes avatar (assertion test).

### Checkpoint: API foundation — `cd ../masar-api && npm test` green

### Phase 2: avatar-colors (desktop)

- [ ] T6 `src/lib/avatar-colors.ts` (TDD): palette, FNV-1a, consistent-hash
      selection, determinism/order-independence/append stability tests.
- [ ] T7 `UserAvatar` `userId` prop + coloured fallback; deleted tombstone
      regression tests.
- [ ] T8 Thread `userId` through task-assignee/task-card; replace `AuthorAvatar`
      with `UserAvatar` in comment-threads; delete name-hash avatar code.

### Checkpoint: avatar colours — focused tests + typecheck green

### Phase 3: profile-ui (desktop)

- [ ] T9 Local loopback `POST/DELETE /api/profile/avatar` (5 MiB, byte-sniff,
      proxy, Idempotency-Key, 409 when not premium) + client upload helper.
- [ ] T10 Propagation plumbing: `profile_changed` through events/main/preload/
      bridge/useMembershipEvents; `PremiumUser.imageUrl`; `refreshProjectMembers`
      premium-URL rewrite.
- [ ] T11 `ProfilePictureCard` in account page (upload/preview/replace/remove,
      busy/error states) + avatars in collaborators dialog.
- [ ] T12 GLOSSARY entry; desktop contract mirror; short ADR
      `docs/decisions/0008-profile-pictures.md`.

### Checkpoint: profile UI — end-to-end verified in dev

### Phase 4: verify & review

- [ ] T13 `npm run verify` + `npm run test:e2e` in masar; full suite in
      masar-api; code-review pass; spec status -> implemented.

## Risks and Mitigations

| Risk                                                             | Impact | Mitigation                                               |
| ---------------------------------------------------------------- | ------ | -------------------------------------------------------- |
| Circular FK users<->images (SET NULL side)                       | Med    | Migration test asserts behaviour                         |
| Animated input flattening                                        | Low    | Processing tests cover it                                |
| Own-avatar staleness in cached `me()`                            | Low    | Avatar ops refresh premium status                        |
| `profile_changed` fan-out cost                                   | Low    | Bounded to project members; rare event                   |
| Browser cache retains deleted users' avatar bytes until eviction | Low    | Same property as task images; source deleted server-side |
| No live premium backend in Playwright e2e                        | Med    | Vitest integration tests + manual dev verification       |

## Open Questions

None — all product decisions settled in grilling; engineering details resolved
during implementation with tests.
