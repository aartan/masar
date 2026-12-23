import { describe, expect, it } from "vitest";

import {
  assertNoEmbeddedImagesForOnlineRestore,
  backupHasEmbeddedImages,
  EMBEDDED_IMAGES_ONLINE_ERROR,
  findEmbeddedImageReason,
} from "@/backup/embedded-images";
import { parseBackup } from "@/backup/format";
import { makeBackup } from "./helpers/backup-fixtures";

describe("embedded image detection", () => {
  it("accepts a clean cloud backup", () => {
    const backup = parseBackup(makeBackup());
    backup.workspace.task_images[0]!.url = "/api/images/image-1";
    expect(backupHasEmbeddedImages(backup)).toBe(false);
    expect(findEmbeddedImageReason(backup)).toBeNull();
    expect(() => assertNoEmbeddedImagesForOnlineRestore(backup)).not.toThrow();
  });

  it("flags a task image stored as a data URL", () => {
    const backup = parseBackup(makeBackup());
    const reason = findEmbeddedImageReason(backup);
    expect(reason).toContain("Task image image-1");
    expect(backupHasEmbeddedImages(backup)).toBe(true);
  });

  it("flags embedded images inside a whiteboard scene", () => {
    const backup = parseBackup(makeBackup());
    backup.workspace.task_images[0]!.url = "/api/images/image-1";
    backup.workspace.whiteboards[0]!.scene = JSON.stringify({
      elements: [{ src: "data:image/png;base64,AAAA" }],
    });
    expect(findEmbeddedImageReason(backup)).toContain("Whiteboard board-wb");
  });

  it("flags embedded images inside a note document and markdown", () => {
    const backup = parseBackup(makeBackup());
    backup.workspace.task_images[0]!.url = "/api/images/image-1";
    backup.workspace.notes[0]!.document = JSON.stringify([
      { type: "image", src: "data:image/jpeg;base64,BBBB" },
    ]);
    expect(findEmbeddedImageReason(backup)).toContain("Note board-note");

    backup.workspace.notes[0]!.document = "[]";
    backup.workspace.notes[0]!.markdown = "![x](data:image/png;base64,AAAA)";
    expect(findEmbeddedImageReason(backup)).toContain("Note board-note");
  });

  it("still catches data URLs inside unparseable JSON blobs", () => {
    const backup = parseBackup(makeBackup());
    backup.workspace.task_images[0]!.url = "/api/images/image-1";
    backup.workspace.whiteboards[0]!.scene = "{broken data:image/png;base64,CCCC";
    expect(findEmbeddedImageReason(backup)).toContain("Whiteboard board-wb");
  });

  it("throws the online error with a recovery hint", () => {
    const backup = parseBackup(makeBackup());
    expect(() => assertNoEmbeddedImagesForOnlineRestore(backup)).toThrow(
      EMBEDDED_IMAGES_ONLINE_ERROR,
    );
    expect(EMBEDDED_IMAGES_ONLINE_ERROR).toContain("embedded images");
  });
});
