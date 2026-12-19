import { describe, expect, it } from "vitest";

import { shouldApplyRemoteDocument } from "@/lib/note-sync-guards";

const DOC = JSON.stringify([
  { id: "block-1", type: "paragraph", content: [{ type: "text", text: "Hi" }] },
]);

function decision(overrides: Partial<Parameters<typeof shouldApplyRemoteDocument>[0]>) {
  return shouldApplyRemoteDocument({
    pendingDocument: null,
    saving: false,
    remote: DOC,
    lastSavedDocument: DOC,
    boardId: "board-1",
    remoteUpdatedAt: "t1",
    savedUpdatedAt: "t1",
    ...overrides,
  });
}

describe("shouldApplyRemoteDocument", () => {
  it("never replaces an editor with pending local edits", () => {
    expect(
      decision({
        pendingDocument: "unsaved",
        lastSavedDocument: "older",
        remote: "newer",
      }),
    ).toBe(false);
  });

  it("never replaces an editor with an in-flight save", () => {
    expect(
      decision({ saving: true, lastSavedDocument: "older", remote: "newer" }),
    ).toBe(false);
  });

  it("skips remote content identical to the persisted document", () => {
    expect(decision({})).toBe(false);
    expect(decision({ remoteUpdatedAt: "t2", savedUpdatedAt: "t1" })).toBe(false);
  });

  it("applies changed content even when the revision matches", () => {
    expect(decision({ lastSavedDocument: "[]" })).toBe(true);
  });

  it("skips content-equivalent documents that differ only in image serving URLs", () => {
    const withImage = (url: string) =>
      JSON.stringify([{ id: "b", type: "image", props: { url } }]);
    expect(
      decision({
        remoteUpdatedAt: "t2",
        savedUpdatedAt: "t1",
        remote: withImage("/api/boards/board-1/images/img-1/cache"),
        lastSavedDocument: withImage("/api/images/img-1"),
      }),
    ).toBe(false);
  });

  it("applies a genuinely changed remote document", () => {
    expect(
      decision({
        remoteUpdatedAt: "t2",
        savedUpdatedAt: "t1",
        remote: DOC,
        lastSavedDocument: "[]",
      }),
    ).toBe(true);
  });

  it("falls back to a content comparison when revisions are unknown", () => {
    expect(
      decision({
        remoteUpdatedAt: null,
        savedUpdatedAt: null,
        remote: DOC,
        lastSavedDocument: "[]",
      }),
    ).toBe(true);
  });

  it("uses the supplied comparison for markdown sources", () => {
    const plain = (a: string, b: string) => a === b;
    expect(
      decision({
        remoteUpdatedAt: "t2",
        remote: "![x](/api/boards/board-1/images/img-1/cache)",
        lastSavedDocument: "![x](/api/images/img-1)",
        isEquivalent: plain,
      }),
    ).toBe(true);
    expect(
      decision({
        remoteUpdatedAt: "t2",
        remote: "# Title",
        lastSavedDocument: "# Title",
        isEquivalent: plain,
      }),
    ).toBe(false);
  });
});
