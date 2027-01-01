import { Hono } from "hono";
import { z } from "zod";

import { ApiError, handleRouteError, jsonOk } from "@/lib/api";
import { MAX_AVATAR_UPLOAD_BYTES } from "@/lib/image-file";
import { requireApiUser } from "@/lib/server/auth";
import { premiumProfileClient } from "@/lib/server/profile";

const idempotencyKeySchema = z.string().trim().min(1).max(200);

/** Proxies profile-picture operations to the Premium API. */
export const profileRoutes = new Hono();

function requireProfileClient() {
  const client = premiumProfileClient();
  if (!client) {
    throw new ApiError("Sign in to premium sync to change your profile picture.", 409);
  }
  return client;
}

profileRoutes.post("/profile/avatar", async (c) => {
  try {
    await requireApiUser();
    const client = requireProfileClient();

    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw new ApiError("Send the image as multipart/form-data.", 400);
    }

    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError('Attach the image as the "file" field.', 422);
    }
    if (file.size === 0) {
      throw new ApiError("The uploaded file is empty.", 422);
    }
    if (file.size > MAX_AVATAR_UPLOAD_BYTES) {
      throw new ApiError("This profile picture is too large to upload.", 413);
    }

    const rawIdempotencyKey = c.req.header("idempotency-key");
    const idempotencyKey =
      rawIdempotencyKey === undefined ? undefined : idempotencyKeySchema.parse(rawIdempotencyKey);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const profile = await client.uploadAvatar(
      {
        bytes,
        contentType: file.type,
        filename: file.name,
      },
      { idempotencyKey },
    );
    return jsonOk({ profile }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
});

profileRoutes.delete("/profile/avatar", async (_c) => {
  try {
    await requireApiUser();
    const client = requireProfileClient();
    const profile = await client.removeAvatar();
    return jsonOk({ profile });
  } catch (error) {
    return handleRouteError(error);
  }
});
