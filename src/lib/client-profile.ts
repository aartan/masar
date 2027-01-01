import { ClientApiError, api } from "@/lib/client-api";
import { sendImageUpload, validateImageFile } from "@/lib/client-image";
import { MAX_AVATAR_UPLOAD_BYTES } from "@/lib/image-file";

export { localAvatarUrl } from "@/lib/avatar-url";

export const AVATAR_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
export const AVATAR_FORMAT_MESSAGE = "Only JPG, PNG and WebP images are accepted.";
export const AVATAR_SIZE_MESSAGE = "Profile pictures must be 5 MB or smaller.";
export const AVATAR_INVALID_MESSAGE =
  "This image can't be processed. Try selecting a different image.";

const AVATAR_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export type ProfileAvatarValidation =
  { ok: true; file: File } | { ok: false; message: string; status: 413 | 415 | 422 };

/** Validate a profile picture before previewing or uploading it. */
export async function validateProfileAvatarFile(file: File): Promise<ProfileAvatarValidation> {
  if (file.size > MAX_AVATAR_UPLOAD_BYTES) {
    return { ok: false, message: AVATAR_SIZE_MESSAGE, status: 413 };
  }

  const validation = await validateImageFile(file);
  if (!validation.ok) {
    if (validation.status === 415) {
      return { ok: false, message: AVATAR_FORMAT_MESSAGE, status: 415 };
    }
    if (validation.status === 413) {
      return { ok: false, message: AVATAR_SIZE_MESSAGE, status: 413 };
    }
    return { ok: false, message: AVATAR_INVALID_MESSAGE, status: 422 };
  }

  if (!AVATAR_IMAGE_MIME_TYPES.has(validation.contentType)) {
    return { ok: false, message: AVATAR_FORMAT_MESSAGE, status: 415 };
  }

  return { ok: true, file: validation.file };
}

export interface ClientProfile {
  id: string;
  name: string;
  email: string;
  imageUrl: string | null;
}

export interface UploadProfileAvatarOptions {
  onProgress?: (fraction: number | null) => void;
  /** Identifies one logical upload attempt; reused only for retries of it. */
  idempotencyKey?: string;
}

/**
 * Upload a new profile picture. The file is validated client-side (type,
 * content and the tighter avatar size cap), streamed to the local loopback
 * API, and the updated profile comes back with the new `imageUrl`.
 */
export async function uploadProfileAvatar(
  file: File,
  options: UploadProfileAvatarOptions = {},
): Promise<ClientProfile> {
  const validation = await validateProfileAvatarFile(file);
  if (!validation.ok) {
    throw new ClientApiError(validation.message, validation.status);
  }

  const form = new FormData();
  form.append("file", validation.file);

  const result = await sendImageUpload(
    form,
    (progress) => {
      options.onProgress?.(progress.phase === "uploading" ? progress.fraction : null);
    },
    "/api/profile/avatar",
    options.idempotencyKey,
  );
  if (!result.ok) {
    throw new ClientApiError(
      result.payload?.error ?? `Profile picture upload failed (${result.status}).`,
      result.status,
    );
  }

  const profile = result.payload?.profile;
  if (!profile?.id) {
    throw new ClientApiError("Profile picture upload returned no profile.", 502);
  }
  return profile as unknown as ClientProfile;
}

/** Remove the profile picture; the profile comes back with `imageUrl: null`. */
export async function removeProfileAvatar(): Promise<ClientProfile> {
  const response = await api<{ profile: ClientProfile }>("/api/profile/avatar", {
    method: "DELETE",
  });
  return response.profile;
}
