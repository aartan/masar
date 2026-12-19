import { beforeEach, describe, expect, it } from "vitest";

import {
  forgetPendingDocument,
  pendingDocumentCount,
  rememberPendingDocument,
  resetPendingDocuments,
  takePendingDocument,
} from "@/lib/note-pending-document";

describe("pending note documents", () => {
  beforeEach(() => {
    resetPendingDocuments();
  });

  it("hands the unsaved content to the next mount of the same board only", () => {
    rememberPendingDocument("board-a", "rich", "doc-a");
    rememberPendingDocument("board-b", "markdown", "# heading");

    expect(takePendingDocument("board-a", "persisted-a")).toEqual({
      format: "rich",
      content: "doc-a",
    });
    expect(takePendingDocument("board-b", "persisted-b")).toEqual({
      format: "markdown",
      content: "# heading",
    });
  });

  it("clears an entry that matches the persisted content", () => {
    rememberPendingDocument("board-a", "rich", "doc-a");
    expect(takePendingDocument("board-a", "doc-a")).toBeNull();
    expect(pendingDocumentCount()).toBe(0);
  });

  it("clears entries explicitly through forget", () => {
    rememberPendingDocument("board-a", "rich", "doc-a");
    forgetPendingDocument("board-a");
    expect(takePendingDocument("board-a", "persisted")).toBeNull();
    expect(pendingDocumentCount()).toBe(0);
  });

  it("keeps entries until a save confirms or the content matches", () => {
    rememberPendingDocument("board-a", "rich", "doc-a");
    rememberPendingDocument("board-b", "markdown", "doc-b");

    // Taking returns the content; the entry stays registered until the
    // resumed save confirms it (the caller forgets it on "saved").
    expect(takePendingDocument("board-a", "persisted-a")).toEqual({
      format: "rich",
      content: "doc-a",
    });
    expect(pendingDocumentCount()).toBe(2);

    forgetPendingDocument("board-a");
    expect(pendingDocumentCount()).toBe(1);

    forgetPendingDocument("board-b");
    expect(pendingDocumentCount()).toBe(0);
  });
});
