"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { CommentRow } from "@/components/shared/comment-row";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/client-api";
import { buildCommentThreads, buildImageByAuthor } from "@/lib/comment-threads";
import { scrollElementIntoContainer } from "@/lib/scroll-into-container";
import type { AssigneeIdentity, Comment } from "@/lib/types";

/**
 * Shared thread view content: the root comment stays pinned as context,
 * replies scroll beneath it in chronological order and the reply composer is
 * anchored at the bottom. All replies attach directly to the root.
 */
export function CommentThreadPanel({
  comments,
  rootId,
  createCommentPath,
  canComment,
  identities,
  targetCommentId = null,
  autoFocusComposer = false,
  onCommentsChange,
  onClose,
}: {
  comments: Comment[];
  rootId: string;
  createCommentPath: string;
  canComment: boolean;
  identities?: ReadonlyArray<AssigneeIdentity>;
  targetCommentId?: string | null;
  autoFocusComposer?: boolean;
  onCommentsChange: (next: Comment[]) => void;
  onClose?: () => void;
}) {
  const [replyBody, setReplyBody] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<Comment | null>(null);
  const repliesRef = React.useRef<HTMLDivElement | null>(null);

  const thread = React.useMemo(
    () => buildCommentThreads(comments).find((entry) => entry.root.id === rootId) ?? null,
    [comments, rootId],
  );
  const imageByAuthor = React.useMemo(() => buildImageByAuthor(identities), [identities]);

  React.useEffect(() => {
    if (!targetCommentId || !thread) return;
    const container = repliesRef.current;
    if (!container) return;
    const target = Array.from(container.querySelectorAll<HTMLElement>("[data-comment-id]")).find(
      (row) => row.getAttribute("data-comment-id") === targetCommentId,
    );
    if (!target) return;
    scrollElementIntoContainer(target, container);
  }, [targetCommentId, thread]);

  async function saveEdit(commentId: string, body: string): Promise<boolean> {
    try {
      const { comment: updated } = await api<{ comment: Comment }>(`/api/comments/${commentId}`, {
        method: "PATCH",
        body: JSON.stringify({ body }),
      });
      onCommentsChange(comments.map((item) => (item.id === commentId ? updated : item)));
      return true;
    } catch (error) {
      toast.error("Could not edit comment", { description: errorMessage(error) });
      return false;
    }
  }

  async function postReply(event: React.FormEvent) {
    event.preventDefault();
    const body = replyBody.trim();
    if (!body || !thread) return;
    setBusy(true);
    try {
      const { comment } = await api<{ comment: Comment }>(createCommentPath, {
        method: "POST",
        body: JSON.stringify({ body, parentId: rootId }),
      });
      onCommentsChange(
        comments.some((item) => item.id === comment.id) ? comments : [...comments, comment],
      );
      setReplyBody("");
    } catch (error) {
      toast.error("Could not add reply", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    const comment = deleteTarget;
    if (!comment) return;
    setBusy(true);
    try {
      const result = await api<{ ok: boolean; softDeleted: boolean; comment?: Comment }>(
        `/api/comments/${comment.id}`,
        { method: "DELETE" },
      );
      if (result.softDeleted && result.comment) {
        onCommentsChange(comments.map((item) => (item.id === comment.id ? result.comment! : item)));
      } else {
        onCommentsChange(comments.filter((item) => item.id !== comment.id));
        if (comment.id === rootId) onClose?.();
      }
      setDeleteTarget(null);
    } catch (error) {
      toast.error("Could not delete comment", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  if (!thread) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-4 py-8 text-xs text-muted-foreground">
        This thread is no longer available.
      </div>
    );
  }

  const canReply = canComment && !thread.root.deleted;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-border/50 px-3 py-3">
        <CommentRow
          comment={thread.root}
          imageByAuthor={imageByAuthor}
          highlight={targetCommentId === thread.root.id}
          onSaveEdit={saveEdit}
          onDelete={setDeleteTarget}
        />
      </div>

      <div ref={repliesRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {thread.replies.length === 0 ? (
          <p className="text-xs text-muted-foreground">No replies yet.</p>
        ) : (
          <ul className="space-y-4">
            {thread.replies.map((reply) => (
              <li key={reply.id}>
                <CommentRow
                  comment={reply}
                  imageByAuthor={imageByAuthor}
                  highlight={targetCommentId === reply.id}
                  onSaveEdit={saveEdit}
                  onDelete={setDeleteTarget}
                />
              </li>
            ))}
          </ul>
        )}
      </div>

      {canReply ? (
        <form onSubmit={postReply} className="shrink-0 border-t border-border/60 px-3 py-3">
          <Textarea
            value={replyBody}
            onChange={(event) => setReplyBody(event.target.value)}
            placeholder={`Reply to ${thread.root.author}…`}
            rows={2}
            maxLength={2000}
            className="min-h-[56px] text-xs"
            autoFocus={autoFocusComposer}
            aria-label="Reply in thread"
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              } else if (event.key === "Escape") {
                setReplyBody("");
              }
            }}
          />
          <div className="mt-1.5 flex items-center justify-end gap-1.5">
            <span className="mr-auto text-2xs text-muted-foreground">⌘↵ to reply</span>
            <Button
              type="submit"
              size="sm"
              className="h-7 text-xs"
              disabled={!replyBody.trim() || busy}
            >
              {busy && <Loader2 className="size-3 animate-spin" />}
              Post
            </Button>
          </div>
        </form>
      ) : (
        <p className="shrink-0 border-t border-border/60 px-3 py-3 text-2xs text-muted-foreground">
          {thread.root.deleted
            ? "Replies are closed for this deleted comment."
            : "You do not have permission to reply."}
        </p>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete this comment?"
        description={
          deleteTarget?.id === rootId
            ? "This cannot be undone. Replies in this thread will stay visible."
            : "This cannot be undone."
        }
        confirmLabel="Delete comment"
        onConfirm={() => confirmDelete()}
      />
    </div>
  );
}
