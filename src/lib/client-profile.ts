import { ClientApiError, api } from "@/lib/client-api";
import { sendImageUpload, validateImageFile } from "@/lib/client-image";
import { MAX_AVATAR_UPLOAD_BYTES } from "@/lib/image-file";

export interface ClientProfile {
  id: string;
  name: string;
  email: string;
  imageUrl: string | null;
}

export interface UploadProfileAvatarOptions {
  onProgress?: (fraction: number | null) => void;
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
  if (file.size > MAX_AVATAR_UPLOAD_BYTES) {
    throw new ClientApiError("This profile picture is too large to upload.", 413);
  }
  const validation = await validateImageFile(file);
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

/** Map a premium-relative avatar path to the local image proxy path. */
export function localAvatarUrl(imageUrl: string | null | undefined): string | null {
  if (!imageUrl) return null;
  if (imageUrl.startsWith("/api/")) return imageUrl;
  const prefix = "/v1/images/";
  if (imageUrl.startsWith(prefix)) return `/api/images/${imageUrl.slice(prefix.length)}`;
  return imageUrl;
}
