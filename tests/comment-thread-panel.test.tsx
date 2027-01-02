// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { CommentThreadPanel } from "@/components/shared/comment-thread-panel";
import { api } from "@/lib/client-api";
import type { Comment } from "@/lib/types";

vi.mock("@/lib/client-api", () => ({
  api: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

const mockedApi = vi.mocked(api);

function comment(id: string, overrides: Partial<Comment> = {}): Comment {
  return {
    id,
    taskId: "task-1",
    whiteboardId: null,
    noteId: null,
    author: "Alice",
    authorId: "user-alice",
    parentId: null,
    body: `Body of ${id}`,
    deleted: false,
    createdAt: "2026-06-01T12:00:00.000Z",
    edited: false,
    canEdit: true,
    canDelete: true,
    ...overrides,
  };
}

function renderPanel(
  comments: Comment[],
  rootId = "root",
  extra: Partial<{ canComment: boolean; onCommentsChange: (next: Comment[]) => void }> = {},
) {
  return render(
    <CommentThreadPanel
      comments={comments}
      rootId={rootId}
      createCommentPath="/api/tasks/task-1/comments"
      canComment={extra.canComment ?? true}
      onCommentsChange={extra.onCommentsChange ?? (() => {})}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
});

describe("CommentThreadPanel", () => {
  it("pins the root and renders replies chronologically", () => {
    renderPanel([
      comment("root"),
      comment("r2", {
        parentId: "root",
        body: "Second",
        createdAt: "2026-06-01T12:02:00.000Z",
      }),
      comment("r1", {
        parentId: "root",
        body: "First",
        createdAt: "2026-06-01T12:01:00.000Z",
      }),
    ]);

    expect(screen.getByText("Body of root")).toBeTruthy();
    expect(screen.getByText("First")).toBeTruthy();
    expect(screen.getByText("Second")).toBeTruthy();
    const rows = Array.from(document.querySelectorAll("[data-comment-id]")).map((row) =>
      row.getAttribute("data-comment-id"),
    );
    expect(rows).toEqual(["root", "r1", "r2"]);
  });

  it("posts replies directly against the root", async () => {
    const onCommentsChange = vi.fn();
    mockedApi.mockResolvedValue({
      comment: comment("new-reply", { parentId: "root", body: "New reply", authorId: "user-me" }),
    });
    renderPanel([comment("root"), comment("r1", { parentId: "root" })], "root", {
      onCommentsChange,
    });

    fireEvent.change(screen.getByPlaceholderText("Reply to Alice…"), {
      target: { value: "New reply" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));

    expect(mockedApi).toHaveBeenCalledWith(
      "/api/tasks/task-1/comments",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ body: "New reply", parentId: "root" }),
      }),
    );
    await waitFor(() =>
      expect(onCommentsChange).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: "new-reply" })]),
      ),
    );
  });

  it("keeps composing after a posted reply updates the comments", async () => {
    function Harness() {
      const [comments, setComments] = React.useState<Comment[]>([comment("root")]);
      return (
        <CommentThreadPanel
          comments={comments}
          rootId="root"
          createCommentPath="/api/tasks/task-1/comments"
          canComment
          onCommentsChange={setComments}
        />
      );
    }
    mockedApi
      .mockResolvedValueOnce({
        comment: comment("r1", { parentId: "root", body: "One", authorId: "user-me" }),
      })
      .mockResolvedValueOnce({
        comment: comment("r2", { parentId: "root", body: "Two", authorId: "user-me" }),
      });
    render(<Harness />);

    const composer = screen.getByRole("textbox", { name: "Reply in thread" });
    fireEvent.change(composer, { target: { value: "One" } });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(screen.getByText("One")).toBeTruthy());

    fireEvent.change(composer, { target: { value: "Two" } });
    expect((composer as HTMLTextAreaElement).value).toBe("Two");
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(screen.getByText("Two")).toBeTruthy());
  });

  it("closes the composer for a soft-deleted root", () => {
    renderPanel([
      comment("root", { deleted: true, body: "This comment was deleted." }),
      comment("r1", { parentId: "root" }),
    ]);

    expect(screen.getByText("This comment was deleted.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Reply in thread" })).toBeNull();
    expect(screen.getByText("Replies are closed for this deleted comment.")).toBeTruthy();
  });

  it("edits and deletes replies through the shared comment API", async () => {
    const onCommentsChange = vi.fn();
    mockedApi.mockResolvedValueOnce({
      comment: comment("r1", { parentId: "root", body: "Edited reply", edited: true }),
    });
    renderPanel(
      [comment("root"), comment("r1", { parentId: "root", author: "Bob", authorId: "user-bob" })],
      "root",
      { onCommentsChange },
    );

    const replyRow = document.querySelector('[data-comment-id="r1"]')!;
    fireEvent.click(within(replyRow as HTMLElement).getByRole("button", { name: "Edit comment" }));
    fireEvent.change(screen.getByLabelText("Edit comment body"), {
      target: { value: "Edited reply" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(mockedApi).toHaveBeenCalledWith(
      "/api/comments/r1",
      expect.objectContaining({ method: "PATCH" }),
    );

    mockedApi.mockResolvedValueOnce({ ok: true, softDeleted: false });
    const editedRow = document.querySelector('[data-comment-id="r1"]')!;
    fireEvent.click(
      within(editedRow as HTMLElement).getByRole("button", { name: "Delete comment" }),
    );
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete comment" }),
    );
    expect(mockedApi).toHaveBeenCalledWith("/api/comments/r1", { method: "DELETE" });
  });

  it("highlights the targeted reply", () => {
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    render(
      <CommentThreadPanel
        comments={[comment("root"), comment("r1", { parentId: "root", body: "Target reply" })]}
        rootId="root"
        createCommentPath="/api/tasks/task-1/comments"
        canComment
        targetCommentId="r1"
        onCommentsChange={() => {}}
      />,
    );

    const target = document.querySelector('[data-comment-id="r1"] .comment-target-highlight');
    expect(target?.textContent).toContain("Target reply");
  });
});
