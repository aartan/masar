# Tasks: Profile Customisation & Profile Pictures

Source spec: spec/SPEC-profile-pictures.md

## Phase 1: profile-images foundation (masar-api)

- [x] Task 1: Migration — avatar kind + avatar_image_id
  - Acceptance: new Knex migration widens `images_kind_check` to include
    `'avatar'` (pattern of `20261109_0011_image_kind_task`) and adds
    `users.avatar_image_id text NULL` with FK -> `images(id)` ON DELETE SET
    NULL; up/down covered by a migration test; deleting an image nulls the
    user's avatar reference
  - Verify: `cd ../masar-api && npm test`
  - Files: `masar-api/migrations/`, migration test

- [x] Task 2: Avatar processing branch
  - Acceptance: `IMAGE_KINDS` includes `"avatar"`; `processImage` for avatar
    produces a static 512x512 square WebP (first frame, centre `fit: cover`,
    quality 85) plus the existing thumb; animated inputs flattened; pixel-cap
    and validation errors unchanged; the old "avatar kind rejected" test is
    replaced with acceptance tests
  - Verify: `cd ../masar-api && npm test`
  - Files: `masar-api/src/images/processing.ts`, tests

- [x] Task 3: Profile routes + service
  - Acceptance: `POST /v1/profile/avatar` (multipart, 5 MiB bodyLimit,
    Idempotency-Key, entitlement) uploads kind `avatar`, sets
    `users.avatar_image_id`, deletes the previous avatar best-effort, returns
    `{ profile: { id, name, email, imageUrl } }` and publishes
    `profile_changed`; `DELETE /v1/profile/avatar` clears and deletes; no
    avatar -> 404; `GET /v1/auth/me` and `publicUser` include `imageUrl`
    (`/v1/images/<id>` or null); unauthorised/oversized/invalid rejected
  - Verify: `cd ../masar-api && npm test`
  - Files: `masar-api/src/profile/`, `src/http/routes/profile.ts`,
    `src/auth/service.ts`, `src/app.ts`, tests

- [x] Task 4: Avatar visibility + directory imageUrl
  - Acceptance: `GET /v1/images/:imageId` serves `avatar`-kind images to any
    authenticated user (owner rule unchanged for other kinds; DELETE still
    owner-only); `listAssignmentDirectory` returns `/v1/images/<id>` for
    active and former identities with an avatar, null otherwise, and keeps
    deleted identities at `{ name: null, imageUrl: null }`
  - Verify: `cd ../masar-api && npm test`
  - Files: `masar-api/src/images/service.ts`, `src/collab/service.ts`,
    `src/http/routes/images.ts`, tests

- [x] Task 5: Contract docs + deletion wipe assertion
  - Acceptance: `docs/api-contracts/sync-protocol.md` documents the profile
    endpoints, avatar kind, directory `imageUrl`, `profile_changed`, and the
    deleted-identity invariant; account-deletion test asserts avatar objects +
    metadata are removed
  - Verify: `cd ../masar-api && npm test`
  - Files: `masar-api/docs/api-contracts/sync-protocol.md`, tests

## Checkpoint: After Tasks 1-5

- [x] masar-api full suite green (418/418) + lint/typecheck/build (`npm run verify`)

## Phase 2: avatar-colors (desktop)

- [x] Task 6: `src/lib/avatar-colors.ts` (TDD)
  - Acceptance: pure module — 10-colour accessible palette (white foreground),
    FNV-1a hash of userId, consistent-hash selection via fixed per-colour
    anchors; deterministic across calls/instances; identical-initial users
    spread across colours; palette-order independent; appending a colour only
    re-assigns users nearest the new anchor; `userId` absent -> muted fallback
  - Verify: `npx vitest run tests/avatar-colors.test.ts`
  - Files: `src/lib/avatar-colors.ts`, `tests/avatar-colors.test.ts`

- [x] Task 7: `UserAvatar` upgrade
  - Acceptance: optional `userId` prop; fallback background from
    `avatarColorForUserId(userId)` with white initials (muted only when
    `userId` absent); image rendering unchanged; deleted tombstone (UserX, no
    image/initials) still always wins; aria labels unchanged
  - Verify: `npx vitest run tests/user-avatar.test.tsx`
  - Files: `src/components/shared/user-avatar.tsx`,
    `tests/user-avatar.test.tsx`

- [x] Task 8: Thread userId + unify comment avatars
  - Acceptance: `task-assignee.tsx` and `task-card.tsx` pass `userId` to
    `UserAvatar`; `comment-threads.tsx` renders `UserAvatar` (name from
    comment, userId from `authorId`, imageUrl from an optional `identities`
    prop) replacing `AuthorAvatar`; `AuthorAvatar` + name-hash code removed
    from `task-meta.tsx`; no behavioural regression in deleted/former cases
  - Verify: `npx vitest run tests/task-meta.test.tsx tests/comment-threads.test.tsx` + `npm run typecheck`
  - Files: `src/components/shared/user-avatar.tsx` (imports),
    `src/components/shared/task-assignee.tsx`,
    `src/components/board/task-card.tsx`,
    `src/components/shared/comment-threads.tsx`,
    `src/components/shared/task-meta.tsx`, owning surfaces + tests

## Checkpoint: After Tasks 6-8

- [x] Focused tests + typecheck green

## Phase 3: profile-ui (desktop)

- [x] Task 9: Local profile routes + client helper
  - Acceptance: `POST /api/profile/avatar` (multipart, 5 MiB cap,
    `verifyImageBytes` sniffing, proxied to premium `POST /v1/profile/avatar`
    with content-addressed Idempotency-Key) and `DELETE /api/profile/avatar`;
    409 when premium is disconnected; zod-validated; returns the updated
    profile `imageUrl`; `src/lib/client-profile.ts` upload helper with
    progress + preview support
  - Verify: `npx vitest run tests/profile-routes.test.ts`
  - Files: `src/server/routes/profile.ts`, `src/lib/client-profile.ts`,
    `src/server/app.ts`, tests

- [x] Task 10: Propagation plumbing
  - Acceptance: `profile_changed` added to desktop event types; main forwards
    it over `masar:profile-changed`; preload `onProfileChanged` + bridge type;
    `useMembershipEvents` refreshes shared-project directories on it;
    `PremiumUser` gains `imageUrl` (via `me()`); `refreshProjectMembers`
    rewrites premium `/v1/images/` -> local `/api/images/` (deleted stays
    null); own avatar appears in premium status immediately after change
  - Verify: `npx vitest run tests/premium-types.test.ts tests/collaboration.test.ts` + `npm run typecheck`
  - Files: `desktop/src/premium/events.ts`, `desktop/src/main.ts`,
    `desktop/src/preload.ts`, `src/lib/desktop-bridge.ts`,
    `src/lib/use-membership-refresh.ts`, `src/lib/premium-types.ts`,
    `desktop/src/premium/client.ts`, `src/lib/server/collaboration.ts`, tests

- [x] Task 11: `ProfilePictureCard` + collaborator avatars
  - Acceptance: account page shows a profile section (premium-only) with the
    current avatar, file select + preview, Save/Cancel, Replace, Remove
    (confirm), busy/error/toast states; local state updates on success; the
    collaborators dialog renders a `UserAvatar` per member row; design matches
    existing Card/form patterns
  - Verify: `npx vitest run tests/profile-picture-card.test.tsx` + manual dev check
  - Files: `src/components/account/profile-picture-card.tsx`,
    `src/pages/account-page.tsx`,
    `src/components/project/collaborators-dialog.tsx`, tests

- [x] Task 12: Glossary, contract mirror, ADR
  - Acceptance: GLOSSARY.md gains a profile-picture term; desktop
    `docs/api-contracts/sync-protocol.md` mirrors the API changes; short
    `docs/decisions/0008-profile-pictures.md` records the storage/colour
    decisions
  - Verify: `npm run format:check`
  - Files: `GLOSSARY.md`, `docs/api-contracts/sync-protocol.md`,
    `docs/decisions/0008-profile-pictures.md`

## Checkpoint: After Tasks 9-12

- [x] Upload -> propagate -> render verified end-to-end in dev

## Phase 4: verify & review

- [x] Task 13: Full verification + review
  - Acceptance: `npm run verify` + `npm run test:e2e` green in masar; full
    suite green in masar-api; code-review pass with findings addressed; spec
    status -> implemented
  - Verify: both repos' full suites + review
  - Files: `spec/SPEC-profile-pictures.md` (+ any review fixes)

## Checkpoint: Complete

- [x] All success criteria met; ready for review
  - masar: 1114 unit tests + 153 e2e, lint/typecheck/format/build green
  - masar-api: 418 tests (39 files), lint/typecheck/build green
  - Mutation check: avatar visibility guard verified by failing test
  - Code-review pass: no blocking findings (see report)

## Follow-up: comment-panel pictures + parallel premium status (approved 2026-12-31)

- [x] Comment panels: `projectId` prop flows from whiteboard/note views into
      `CommentsPanel`, which loads the cached assignment directory
      (`/api/projects/:id/assignees`), passes `identities` to `CommentThreads`,
      refetches on `masar:assignees-changed`, and never blocks comments on
      identity data (global spaces skip the fetch entirely)
  - Verify: `npx vitest run tests/comments-panel.test.tsx`
- [x] Premium status: `loadStatusView` (`desktop/src/premium/status.ts`) starts
      the entitlement fetch and the `me()` profile refresh concurrently;
      `getPremiumStatus` uses it
  - Verify: `npx vitest run tests/premium-status.test.ts`
- [x] Full verification: `npm run verify`, `npm run format:check`,
      `npm run test:e2e`
