import { beforeEach, describe, expect, it, vi } from "vitest";

import { ClientApiError } from "@/lib/client-api";
import { uploadNoteImage } from "@/lib/use-note-images";

vi.mock("@/lib/client-image", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  validateImageFile: vi.fn(async () => ({ ok: true as const, file: FILE })),
  uploadImageFile: vi.fn(),
}));

vi.mock("@/lib/client-api", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    api: vi.fn(async () => undefined),
  };
});

vi.mock("@/lib/whiteboard-image-hydration", () => ({
  blobToDataUrl: vi.fn(async () => DATA_URL),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

const FILE = new File(["image-bytes"], "photo.png", { type: "image/png" });
const DATA_URL = "data:image/png;base64,aW1hZ2UtYnl0ZXM=";

import { api } from "@/lib/client-api";
import { uploadImageFile, validateImageFile } from "@/lib/client-image";
import { toast } from "sonner";
import { blobToDataUrl } from "@/lib/whiteboard-image-hydration";

describe("uploadNoteImage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uploads through shared storage, caches the bytes and returns the canonical URL", async () => {
    const onProgress = vi.fn();
    const onStoredInCloud = vi.fn();
    vi.mocked(uploadImageFile).mockImplementation(
      async (_file, _kind, options) => {
        options?.onProgress?.({ phase: "uploading", fraction: 0.5 });
        options?.onProgress?.({ phase: "processing", fraction: null });
        return {
          imageId: "image-1",
          file: FILE,
          contentType: "image/png",
        };
      },
    );

    const url = await uploadNoteImage("board-1", FILE, {
      onProgress,
      onStoredInCloud,
    });

    expect(url).toBe("/api/images/image-1");
    expect(onStoredInCloud).toHaveBeenCalledWith(true);
    expect(onProgress.mock.calls.map(([progress]) => progress.phase)).toEqual([
      "uploading",
      "processing",
      "caching",
    ]);
    expect(api).toHaveBeenCalledWith(
      "/api/boards/board-1/images/image-1/cache",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ dataURL: DATA_URL }),
      }),
    );
  });

  it("reports a local fallback without contacting storage", async () => {
    const onStoredInCloud = vi.fn();
    const url = await uploadNoteImage("board-1", FILE, {
      imageStorageAvailable: false,
      onStoredInCloud,
    });

    expect(url).toBe(DATA_URL);
    expect(onStoredInCloud).toHaveBeenCalledWith(false);
    expect(uploadImageFile).not.toHaveBeenCalled();
  });

  it("still returns the canonical URL when caching the bytes fails", async () => {
    vi.mocked(uploadImageFile).mockResolvedValue({
      imageId: "image-1",
      file: FILE,
      contentType: "image/png",
    });
    vi.mocked(api).mockRejectedValue(new Error("cache down"));

    const url = await uploadNoteImage("board-1", FILE);

    expect(url).toBe("/api/images/image-1");
  });

  it("falls back to an embedded data URL when image storage is unavailable", async () => {
    const onStoredInCloud = vi.fn();
    vi.mocked(uploadImageFile).mockRejectedValue(
      new ClientApiError("Could not reach image storage.", 502),
    );

    const url = await uploadNoteImage("board-1", FILE, { onStoredInCloud });

    expect(url).toBe(DATA_URL);
    expect(blobToDataUrl).toHaveBeenCalledWith(FILE);
    expect(onStoredInCloud).toHaveBeenCalledWith(false);
    expect(api).not.toHaveBeenCalled();
  });

  it("rethrows other upload errors with a toast instead of embedding", async () => {
    const error = new ClientApiError("Unsupported file type.", 415);
    vi.mocked(uploadImageFile).mockRejectedValue(error);

    await expect(uploadNoteImage("board-1", FILE)).rejects.toBe(error);
    expect(blobToDataUrl).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Could not add image",
      expect.objectContaining({ description: "Unsupported file type." }),
    );
  });

  it("suppresses toasts for silent uploads", async () => {
    vi.mocked(uploadImageFile).mockRejectedValue(new ClientApiError("nope", 415));

    await expect(uploadNoteImage("board-1", FILE, { silent: true })).rejects.toThrow();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("rejects invalid files before any upload is attempted", async () => {
    vi.mocked(validateImageFile).mockResolvedValueOnce({
      ok: false,
      message: "This file could not be read.",
      status: 422,
    });

    await expect(uploadNoteImage("board-1", FILE)).rejects.toThrow(
      "This file could not be read.",
    );
    expect(uploadImageFile).not.toHaveBeenCalled();
    expect(blobToDataUrl).not.toHaveBeenCalled();
  });
});
