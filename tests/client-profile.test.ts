import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AVATAR_FORMAT_MESSAGE,
  AVATAR_IMAGE_ACCEPT,
  AVATAR_INVALID_MESSAGE,
  AVATAR_SIZE_MESSAGE,
  uploadProfileAvatar,
  validateProfileAvatarFile,
} from "@/lib/client-profile";
import { MAX_AVATAR_UPLOAD_BYTES } from "@/lib/image-file";
import { PNG_BYTES } from "./helpers/image-fixtures";

const GIF_BYTES = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

function fileFrom(bytes: Uint8Array, name: string, type: string): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const UPLOADED_PROFILE = {
  id: "user-1",
  name: "Alice Smith",
  email: "alice@example.test",
  imageUrl: "/v1/images/avatar-2",
};

function stubUploadFetch() {
  const fetchMock = vi.fn(async () =>
    Response.json({ profile: UPLOADED_PROFILE }, { status: 201 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("uploadProfileAvatar", () => {
  it("forwards an explicit upload attempt key to the local proxy", async () => {
    const fetchMock = stubUploadFetch();

    const profile = await uploadProfileAvatar(fileFrom(PNG_BYTES, "avatar.png", "image/png"), {
      idempotencyKey: "attempt-key-1",
    });

    expect(profile).toEqual(UPLOADED_PROFILE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/api/profile/avatar");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "Idempotency-Key": "attempt-key-1" });
    expect(init.body).toBeInstanceOf(FormData);
  });

  it("omits the key header when no attempt key is supplied", async () => {
    const fetchMock = stubUploadFetch();

    await uploadProfileAvatar(fileFrom(PNG_BYTES, "avatar.png", "image/png"));

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toBeUndefined();
  });
});

describe("validateProfileAvatarFile", () => {
  it("exposes the avatar-specific picker formats", () => {
    expect(AVATAR_IMAGE_ACCEPT).toBe("image/jpeg,image/png,image/webp");
  });

  it("accepts a valid PNG profile picture", async () => {
    const file = fileFrom(PNG_BYTES, "avatar.png", "image/png");

    await expect(validateProfileAvatarFile(file)).resolves.toMatchObject({
      ok: true,
      file,
    });
  });

  it("rejects formats outside JPG, PNG and WebP", async () => {
    const gif = fileFrom(GIF_BYTES, "avatar.gif", "image/gif");
    const text = new File(["hello"], "notes.txt", { type: "text/plain" });

    await expect(validateProfileAvatarFile(gif)).resolves.toEqual({
      ok: false,
      message: AVATAR_FORMAT_MESSAGE,
      status: 415,
    });
    await expect(validateProfileAvatarFile(text)).resolves.toEqual({
      ok: false,
      message: AVATAR_FORMAT_MESSAGE,
      status: 415,
    });
  });

  it("rejects files over the 5 MB avatar limit", async () => {
    const oversized = new File([new Uint8Array(MAX_AVATAR_UPLOAD_BYTES + 1)], "large.png", {
      type: "image/png",
    });

    await expect(validateProfileAvatarFile(oversized)).resolves.toEqual({
      ok: false,
      message: AVATAR_SIZE_MESSAGE,
      status: 413,
    });
  });

  it("reports empty and unreadable images with the invalid-image message", async () => {
    const empty = new File([], "empty.png", { type: "image/png" });
    const malformed = fileFrom(Buffer.from("not an image"), "broken.png", "image/png");

    await expect(validateProfileAvatarFile(empty)).resolves.toEqual({
      ok: false,
      message: AVATAR_INVALID_MESSAGE,
      status: 422,
    });
    await expect(validateProfileAvatarFile(malformed)).resolves.toEqual({
      ok: false,
      message: AVATAR_INVALID_MESSAGE,
      status: 422,
    });
  });
});
