"use client";

import * as React from "react";
import { Loader2, Pencil, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import { UserAvatar } from "@/components/shared/user-avatar";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/client-api";
import { formatRelative } from "@/lib/dates";
import type { AssigneeIdentity, Comment } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ThreadNode {
  comment: Comment;
  children: ThreadNode[];
}

/**
 * Build the comment tree. Replies nest under their parent at any depth;
 * replies whose parent is missing from the loaded window (deleted elsewhere
 * mid-session) render as roots instead of vanishing.
 */
function buildTree(comments: Comment[]): ThreadNode[] {
  const byId = new Map<string, ThreadNode>();
  for (const comment of comments) byId.set(comment.id, { comment, children: [] });
  const roots: ThreadNode[] = [];
  for (const comment of comments) {
    const node = byId.get(comment.id)!;
    const parent = comment.parentId ? byId.get(comment.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

/**
 * Indentation for a reply list whose parent sits at `parentDepth`. Threads
 * nest freely in the data model; the visual indent flattens after three
 * levels of nesting so deep conversations stay readable.
 */
function replyListClass(parentDepth: number): string {
  if (parentDepth === 0) return "mt-3 ml-[18px] space-y-3 border-l border-border/40 pl-3";
  if (parentDepth < 3) return "mt-2 ml-2.5 space-y-2 border-l border-border/30 pl-2.5";
  return "mt-2 space-y-2 pl-1";
}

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
  identities,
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
  /**
   * Assignment-directory identities, used to resolve comment authors' profile
   * pictures. Surfaces without a directory (or legacy comments without an
   * author id) fall back to the initials avatar.
   */
  identities?: ReadonlyArray<AssigneeIdentity>;
}) {
  const mayComment = canComment ?? !readOnly;
  const [commentBody, setCommentBody] = React.useState("");
  const [replyBody, setReplyBody] = React.useState("");
  const [replyTo, setReplyTo] = React.useState<{ id: string; author: string } | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editBody, setEditBody] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<Comment | null>(null);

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

  async function confirmDelete() {
    const comment = deleteTarget;
    if (!comment) return;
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
      setDeleteTarget(null);
    } catch (error) {
      toast.error("Could not delete comment", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  const tree = React.useMemo(() => buildTree(comments), [comments]);

  const imageByAuthor = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const identity of identities ?? []) {
      if (identity.imageUrl) map.set(identity.userId, identity.imageUrl);
    }
    return map;
  }, [identities]);

  function cancelReply() {
    setReplyTo(null);
    setReplyBody("");
  }

  function renderCommentRow(comment: Comment) {
    return (
      <>
        <UserAvatar
          name={comment.author}
          userId={comment.authorId}
          imageUrl={comment.authorId ? (imageByAuthor.get(comment.authorId) ?? null) : null}
          className="mt-0.5 size-6 ring-2 ring-card"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] font-medium">{comment.author}</span>
            <span className="text-[10px] text-muted-foreground">
              {formatRelative(comment.createdAt)}
            </span>
            {comment.edited && !comment.deleted && (
              <span className="text-[10px] text-muted-foreground italic">Edited</span>
            )}
            {comment.canEdit && !comment.deleted && (
              <button
                type="button"
                onClick={() => {
                  setEditingId(comment.id);
                  setEditBody(comment.body);
                }}
                className={cn(
                  "text-muted-foreground/0 transition-colors hover:text-foreground",
                  "group-hover/comment:text-muted-foreground",
                )}
                aria-label="Edit comment"
              >
                <Pencil className="size-3" />
              </button>
            )}
            {comment.canDelete && !comment.deleted && (
              <button
                type="button"
                onClick={() => setDeleteTarget(comment)}
                className={cn(
                  "text-muted-foreground/0 transition-colors hover:text-destructive",
                  "group-hover/comment:text-muted-foreground",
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
                  } else if (event.key === "Escape") {
                    setEditingId(null);
                    setEditBody("");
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
          {mayComment && !comment.deleted && (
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
          {mayComment && !comment.deleted && replyTo?.id === comment.id && (
            <form onSubmit={addComment} className="mt-2">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[10.5px] text-muted-foreground">
                  Replying to{" "}
                  <span className="font-medium text-foreground/80">{replyTo.author}</span>
                </span>
                <button
                  type="button"
                  onClick={cancelReply}
                  className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  aria-label="Cancel reply"
                >
                  <X className="size-3.5" />
                </button>
              </div>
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
                  } else if (event.key === "Escape") {
                    cancelReply();
                  }
                }}
              />
              <div className="mt-1.5 flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 text-[11.5px]"
                  onClick={cancelReply}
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

  function renderNode(node: ThreadNode, depth: number): React.ReactNode {
    return (
      <li key={node.comment.id} data-comment-id={node.comment.id}>
        <div className="group/comment flex gap-2.5">{renderCommentRow(node.comment)}</div>
        {node.children.length > 0 && (
          <ul className={replyListClass(depth)}>
            {node.children.map((child) => renderNode(child, depth + 1))}
          </ul>
        )}
      </li>
    );
  }

  return (
    <>
      <ul className="space-y-4">{tree.map((node) => renderNode(node, 0))}</ul>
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
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete this comment?"
        description="This cannot be undone. Replies to this comment will stay visible."
        confirmLabel="Delete comment"
        onConfirm={() => confirmDelete()}
      />
    </>
  );
}
