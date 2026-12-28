"use client";

import * as React from "react";
import { Loader2, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { AuthorAvatar } from "@/components/shared/task-meta";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/client-api";
import { formatRelative } from "@/lib/dates";
import type { Comment } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Threaded comment list with reply, edit and delete controls, shared by task
 * details, whiteboards and notes. The owning surface provides the comments
 * (from its task detail or comments endpoint) and receives every mutation
 * result back through `onCommentsChange`.
 */
export function CommentThreads({
  comments,
  createCommentPath,
  readOnly = false,
  canComment,
  onCommentsChange,
  targetCommentId = null,
}: {
  comments: Comment[];
  /** POST endpoint that creates a top-level comment or a reply. */
  createCommentPath: string;
  readOnly?: boolean;
  /** Whether the current user may post comments (viewers can). Defaults to !readOnly. */
  canComment?: boolean;
  onCommentsChange: (next: Comment[]) => void;
  /**
   * The comment (or reply) a notification pointed at. Its row gets a brief
   * highlight; the owning surface scrolls it into view once rendered.
   */
  targetCommentId?: string | null;
}) {
  const mayComment = canComment ?? !readOnly;
  const [commentBody, setCommentBody] = React.useState("");
  const [replyBody, setReplyBody] = React.useState("");
  const [replyTo, setReplyTo] = React.useState<{ id: string; author: string } | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editBody, setEditBody] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  async function addComment(event: React.FormEvent) {
    event.preventDefault();
    const parent = replyTo;
    const body = (parent ? replyBody : commentBody).trim();
    if (!body) return;
    setBusy(true);
    try {
      const { comment } = await api<{ comment: Comment }>(createCommentPath, {
        method: "POST",
        body: JSON.stringify(parent ? { body, parentId: parent.id } : { body }),
      });
      onCommentsChange(
        comments.some((item) => item.id === comment.id) ? comments : [...comments, comment],
      );
      setCommentBody("");
      setReplyBody("");
      setReplyTo(null);
    } catch (error) {
      toast.error("Could not add comment", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  async function editComment(comment: Comment) {
    const body = editBody.trim();
    if (!body) return;
    setBusy(true);
    try {
      const { comment: updated } = await api<{ comment: Comment }>(`/api/comments/${comment.id}`, {
        method: "PATCH",
        body: JSON.stringify({ body }),
      });
      onCommentsChange(comments.map((item) => (item.id === comment.id ? updated : item)));
      setEditingId(null);
      setEditBody("");
    } catch (error) {
      toast.error("Could not edit comment", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  async function deleteComment(comment: Comment) {
    setBusy(true);
    try {
      const result = await api<{ ok: boolean; softDeleted: boolean; comment?: Comment }>(
        `/api/comments/${comment.id}`,
        { method: "DELETE" },
      );
      onCommentsChange(
        result.softDeleted && result.comment
          ? comments.map((item) => (item.id === comment.id ? result.comment! : item))
          : comments.filter((item) => item.id !== comment.id),
      );
    } catch (error) {
      toast.error("Could not delete comment", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  const threads = React.useMemo(() => {
    const parents: Comment[] = [];
    const children = new Map<string, Comment[]>();
    for (const comment of comments) {
      if (comment.parentId) {
        const replies = children.get(comment.parentId) ?? [];
        replies.push(comment);
        children.set(comment.parentId, replies);
      } else {
        parents.push(comment);
      }
    }
    return { parents, children };
  }, [comments]);

  function renderCommentRow(comment: Comment, hoverGroup: string, allowReply: boolean) {
    return (
      <>
        <AuthorAvatar name={comment.author} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[11.5px] font-medium">{comment.author}</span>
            <span className="text-[10px] text-muted-foreground">
              {formatRelative(comment.createdAt)}
            </span>
            {comment.canEdit && !comment.deleted && (
              <button
                type="button"
                onClick={() => {
                  setEditingId(comment.id);
                  setEditBody(comment.body);
                }}
                className={cn(
                  "text-muted-foreground/0 transition-colors hover:text-foreground",
                  `${hoverGroup}:text-muted-foreground`,
                )}
                aria-label="Edit comment"
              >
                <Pencil className="size-3" />
              </button>
            )}
            {comment.canDelete && !comment.deleted && (
              <button
                type="button"
                onClick={() => void deleteComment(comment)}
                className={cn(
                  "text-muted-foreground/0 transition-colors hover:text-destructive",
                  `${hoverGroup}:text-muted-foreground`,
                  !comment.canEdit && "ml-auto",
                )}
                aria-label="Delete comment"
              >
                <Trash2 className="size-3" />
              </button>
            )}
          </div>
          {editingId === comment.id ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void editComment(comment);
              }}
              className="mt-1"
            >
              <Textarea
                value={editBody}
                onChange={(event) => setEditBody(event.target.value)}
                rows={2}
                maxLength={2000}
                className="min-h-[56px] text-[12px]"
                autoFocus
                aria-label="Edit comment body"
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <div className="mt-1.5 flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 text-[11.5px]"
                  onClick={() => {
                    setEditingId(null);
                    setEditBody("");
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="h-7 text-[11.5px]"
                  disabled={!editBody.trim() || busy}
                >
                  {busy && <Loader2 className="size-3 animate-spin" />}
                  Save
                </Button>
              </div>
            </form>
          ) : (
            <p
              className={cn(
                "mt-1 rounded-lg rounded-tl-sm bg-muted/45 px-2.5 py-2 text-[12px] leading-relaxed whitespace-pre-wrap",
                comment.deleted ? "text-muted-foreground/70 italic" : "text-foreground/85",
                targetCommentId === comment.id && "comment-target-highlight",
              )}
            >
              {comment.body}
            </p>
          )}
          {allowReply && mayComment && !comment.deleted && (
            <button
              type="button"
              onClick={() =>
                setReplyTo(
                  replyTo?.id === comment.id ? null : { id: comment.id, author: comment.author },
                )
              }
              className="mt-1 text-[10.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              Reply
            </button>
          )}
          {allowReply && mayComment && !comment.deleted && replyTo?.id === comment.id && (
            <form onSubmit={addComment} className="mt-2">
              <Textarea
                value={replyBody}
                onChange={(event) => setReplyBody(event.target.value)}
                placeholder={`Reply to ${replyTo.author}…`}
                rows={2}
                maxLength={2000}
                className="min-h-[56px] text-[12px]"
                autoFocus
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <div className="mt-1.5 flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 text-[11.5px]"
                  onClick={() => {
                    setReplyTo(null);
                    setReplyBody("");
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="h-7 text-[11.5px]"
                  disabled={!replyBody.trim() || busy}
                >
                  {busy && <Loader2 className="size-3 animate-spin" />}
                  Post
                </Button>
              </div>
            </form>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <ul className="space-y-4">
        {threads.parents.map((comment) => {
          const replies = threads.children.get(comment.id) ?? [];
          return (
            <li key={comment.id} className="group/comment" data-comment-id={comment.id}>
              <div className="flex gap-2.5">
                {renderCommentRow(comment, "group-hover/comment", true)}
              </div>
              {replies.length > 0 && (
                <ul className="mt-3 ml-[18px] space-y-3 border-l border-border/40 pl-3">
                  {replies.map((reply) => (
                    <li
                      key={reply.id}
                      className="group/reply flex gap-2.5"
                      data-comment-id={reply.id}
                    >
                      {renderCommentRow(reply, "group-hover/reply", false)}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {mayComment && (
        <form onSubmit={addComment} className="mt-3">
          <Textarea
            value={commentBody}
            onChange={(event) => setCommentBody(event.target.value)}
            placeholder="Leave a comment…"
            rows={2}
            maxLength={2000}
            className="min-h-[64px] text-[12px]"
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="mt-1.5 flex items-center justify-between">
            <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
              ⌘↵ to comment
            </span>
            <Button
              type="submit"
              size="sm"
              disabled={!commentBody.trim() || busy}
              className="h-7 text-[11.5px]"
            >
              {busy && <Loader2 className="size-3 animate-spin" />}
              Comment
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
