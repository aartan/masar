import { createHash } from "node:crypto";

import { ApiError } from "@/lib/api";
import { checkImageBytes } from "@/lib/image-file";
import { imageStorageEnabled } from "@/lib/server/images";

/**
 * Profile picture operations against the Premium API. Avatar bytes live in
 * R2 behind `/v1/profile/avatar`; the local API never holds R2 credentials —
 * it forwards with the session token Electron passes in.
 */

export interface ProfileView {
  id: string;
  name: string;
  email: string;
  imageUrl: string | null;
}

export interface ProfileClientConfig {
  apiUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  uploadTimeoutMs?: number;
  requestTimeoutMs?: number;
}

export interface ProfileClient {
  getProfile(options?: { timeoutMs?: number }): Promise<ProfileView>;
  uploadAvatar(
    input: {
      bytes: Uint8Array;
      contentType: string;
      filename?: string;
    },
    options?: { idempotencyKey?: string },
  ): Promise<ProfileView>;
  removeAvatar(): Promise<ProfileView>;
}

function normalizeApiUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function createProfileClient(config: ProfileClientConfig): ProfileClient {
  const apiUrl = normalizeApiUrl(config.apiUrl);
  const fetchImpl = config.fetchImpl ?? fetch;
  const requestTimeoutMs = config.requestTimeoutMs ?? 20_000;
  const uploadTimeoutMs = config.uploadTimeoutMs ?? 60_000;

  async function send(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    let response: Response;
    try {
      response = await fetchImpl(`${apiUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${config.token}`,
          ...init.headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message =
        error instanceof Error && error.name === "TimeoutError"
          ? "Profile storage took too long to respond."
          : "Could not reach profile storage. Check your connection.";
      throw new ApiError(message, 502);
    }

    if (!response.ok) {
      let body: { error?: string } | null = null;
      try {
        body = (await response.json()) as { error?: string };
      } catch {
        body = null;
      }
      throw new ApiError(
        body?.error ?? `Profile storage returned ${response.status}.`,
        response.status,
      );
    }
    return response;
  }

  return {
    async getProfile(options = {}) {
      const response = await send(
        "/v1/auth/me",
        { method: "GET" },
        options.timeoutMs ?? requestTimeoutMs,
      );
      const payload = (await response.json()) as { user?: ProfileView };
      if (!payload.user?.id) {
        throw new ApiError("Profile storage returned no profile.", 502);
      }
      return payload.user;
    },

    async uploadAvatar(input, options = {}) {
      const check = checkImageBytes(input.bytes, input.contentType);
      if (!check.ok) {
        throw new ApiError(check.message, check.status);
      }

      const form = new FormData();
      form.append(
        "file",
        new Blob([input.bytes as BlobPart], { type: check.contentType }),
        input.filename ?? "avatar",
      );

      // Prefer the caller's attempt-scoped key. Older callers omit it, so the
      // byte-derived fallback keeps the API contract and lets the Premium API
      // invalidate stale responses when the avatar changes.
      const idempotencyKey =
        options.idempotencyKey?.trim() ||
        createHash("sha256")
          .update("kind=avatar\n")
          .update(input.bytes as Uint8Array)
          .digest("hex");

      const response = await send(
        "/v1/profile/avatar",
        {
          method: "POST",
          body: form,
          headers: { "Idempotency-Key": idempotencyKey },
        },
        uploadTimeoutMs,
      );
      const payload = (await response.json()) as { profile: ProfileView };
      return payload.profile;
    },

    async removeAvatar() {
      const response = await send("/v1/profile/avatar", { method: "DELETE" }, requestTimeoutMs);
      const payload = (await response.json()) as { profile: ProfileView };
      return payload.profile;
    },
  };
}

export function profileClientFromEnv(env: NodeJS.ProcessEnv = process.env): ProfileClient | null {
  const apiUrl = env.MASAR_API_URL?.trim();
  const token = env.MASAR_SYNC_TOKEN?.trim();
  if (!apiUrl || !token) return null;
  return createProfileClient({ apiUrl, token });
}

/** The availability check shared by the profile proxy and renderer UI. */
export function premiumProfileClient(env: NodeJS.ProcessEnv = process.env): ProfileClient | null {
  if (!imageStorageEnabled(env)) return null;
  return profileClientFromEnv(env);
}
