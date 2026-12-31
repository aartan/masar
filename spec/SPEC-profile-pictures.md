# Spec: Profile Customisation & Profile Pictures — V1

Status: implemented (2026-12-31). Repos: masar (desktop), masar-api (premium sync API).

## Objective

Connected premium users can upload, preview, replace, and remove a profile picture.
Pictures render everywhere user identities appear (task owners, assignees,
collaborator lists, comments). Users without a picture get an improved
initials-based `UserAvatar` whose background colour is deterministic from their
stable `userId` — never from name or initials. Deleted accounts keep the existing
privacy tombstone (generic icon, no initials, no name, no picture, no cached data).

## Settled product decisions (grilling rounds)

- Premium-only uploads (server storage in R2); free/local users keep initials.
- Any authenticated user may fetch avatar image bytes.
- Private R2 delivery through the authenticated API proxy; no public URLs, no CDN.
- No crop/reposition UI; server auto center-crops to square.
- Limits: <= 5 MiB upload; PNG/JPEG/WebP (+ GIF/AVIF, flattened to a static
  frame); output 512x512 WebP avatar + existing 480px thumb for small renders.
- Propagation: new `profile_changed` SSE event (same hub as `membership_changed`)
  - existing sync-completion healing (30 s throttle) as offline backstop.
- Comments unify `AuthorAvatar` into `UserAvatar` (userId colour + picture).
- Collaborator list rows gain avatars.
- Uploads require connectivity; clear error, no offline queue.
- Pictures only — no name/email editing in this release.

## Capability map

| Module         | Responsibility                                                                                                             | Depends on                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| avatar-colors  | Deterministic userId->palette colour; UserAvatar upgrade; comment-avatar unification                                       | —                             |
| profile-images | masar-api: avatar image kind, profile endpoints, visibility rule, directory imageUrl, profile_changed event, deletion wipe | —                             |
| profile-ui     | Desktop: account-page profile section, upload/replace/remove UX, propagation handling, collaborator-list avatars           | avatar-colors, profile-images |

Build order: avatar-colors + profile-images -> profile-ui.

## Architecture decisions (verified against both repos)

1. **Storage reuses the existing masar-api image pipeline.** Add `avatar` to
   `IMAGE_KINDS`; widen the `images_kind_check` CHECK (pattern of migration
   `20261109_0011_image_kind_task`); add `users.avatar_image_id text NULL`
   FK -> `images(id)` ON DELETE SET NULL. Objects live under the existing
   `users/<userId>/` R2 prefix so account deletion already wipes them
   (`deleteAllForUser` + orphan reaper).
2. **Processing:** avatars get a dedicated sharp branch — static (first frame
   only), `fit: cover` centre crop to 512x512, WebP quality ~85. Existing
   `processImage` uses `fit: inside` and keeps GIF/WebP animation — wrong for
   avatars.
3. **Endpoints:** new `src/http/routes/profile.ts` mounted at `/v1/profile`,
   auth + entitlement (as images):
   - `POST /v1/profile/avatar` — multipart, 5 MiB body cap, `Idempotency-Key`
     (same mechanism as the images route); uploads (kind `avatar`), sets
     `users.avatar_image_id`, deletes the previous avatar image (best-effort),
     publishes `profile_changed`. Returns the profile with `imageUrl`.
   - `DELETE /v1/profile/avatar` — clears avatar, deletes image, publishes.
   - `GET /v1/auth/me` and `publicUser` gain `imageUrl`
     (`/v1/images/<id>` or null).
4. **Visibility rule change:** `GET /v1/images/:imageId` allows ANY authenticated
   user when `kind === "avatar"`; all other kinds remain owner-scoped. DELETE
   stays owner-only.
5. **Identity contract:** `listAssignmentDirectory` returns a real `imageUrl`
   (`/v1/images/<id>`, null when absent) for `active` and `former` identities;
   `deleted` stays `{ name: null, imageUrl: null }`. No image data enters sync
   entities, task rows, or the outbox; no per-task profile copies.
6. **Propagation:** `profile_changed { userId }` published (existing
   `RealtimePublisher`) to the user and all members of projects they share;
   desktop forwards via a new IPC channel (`masar:profile-changed`) and
   refreshes the affected directory caches. No reassignment, no restart, no
   full data re-pull. URL change on replace (new image id) busts caches.
7. **Desktop cache translation:** `refreshProjectMembers` rewrites premium
   `/v1/images/<id>` -> local loopback `/api/images/<id>` before storing in
   `project_user_profiles.image_url` (renderer has no premium token). Small
   avatars render with `?variant=thumb`.
8. **Colour strategy (no DB field, no server state):** ~10-colour curated
   accessible palette (dark, white foreground, dark-mode aware); FNV-1a hash of
   `userId`; **consistent hashing** (fixed per-colour anchors in 32-bit ring,
   nearest lower anchor wins) — palette-order independent; appending colours
   later only re-assigns users near the new anchor.
9. **UserAvatar** gains optional `userId`; fallback = palette colour + white
   initials (muted grey only when `userId` absent, e.g. legacy comments with
   `author_id: null`). Deleted tombstone (UserX, no image, no initials) always
   wins. Image shown when `imageUrl` present.

## Success criteria

- Upload, preview, save/cancel, replace, remove all work in the account page.
- Invalid content, wrong format, oversized files, and non-image bytes are
  rejected with clear errors (validated by content sniffing + sharp decode,
  not extensions/MIME).
- Users cannot modify another user's profile (session auth everywhere).
- Own avatar updates immediately; collaborators receive it via
  `profile_changed` + healing without task reassignment or app restart.
- Task owner/assignee avatars update; comment avatars unify; collaborator
  lists show avatars.
- Identical initials can get distinct colours; same user gets the same colour
  across projects/devices/sessions; palette additions don't re-colour
  existing users unnecessarily.
- Deleted users keep tombstone behaviour; account deletion removes avatar
  objects, metadata, and cached references.
- No regression in assignment/ownership flows; offline fallbacks (initials)
  remain; free workspace unaffected.
- Both repos: tests, typecheck, lint, format, build green.

## Boundaries

- **Always:** TDD for new logic; thin route handlers; deleted-user tombstone
  invariant; no binaries in SQLite or task rows; update both sync-protocol
  mirrors; follow masar-database-migrations / masar-electron-development /
  masar-sync-development skills.
- **Ask first:** any schema change beyond this spec; new dependencies (none
  needed); infra/env changes (none — R2 exists).
- **Never:** expose R2 credentials to the renderer; public bucket URLs;
  name/initial-derived colours; avatar libraries/DiceBear; edit released
  migrations; per-task profile copies.

## Out of scope (deferred)

- Crop/reposition UI; name/email editing; local-workspace picture storage;
  offline upload queue; CDN delivery.
