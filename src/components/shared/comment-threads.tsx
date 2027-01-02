"use client";

import * as React from "react";
import { Loader2, MessageSquare } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { CommentRow } from "@/components/shared/comment-row";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/client-api";
import { buildCommentThreads, buildImageByAuthor, summarizeThread } from "@/lib/comment-threads";
import { formatRelative } from "@/lib/dates";
import type { AssigneeIdentity, Comment } from "@/lib/types";

const PREVIEW_PARTICIPANT_LIMIT = 3;
const PREVIEW_SNIPPET_LENGTH = 90;

function snippet(body: string): string {
  const singleLine = body.replace(/\s+/g, " ").trim();
  if (singleLine.length <= PREVIEW_SNIPPET_LENGTH) return singleLine;
  return `${singleLine.slice(0, PREVIEW_SNIPPET_LENGTH - 1)}…`;
}

/**
 * Main comment conversation: only root comments appear here. Roots with
 * replies show a compact thread preview (count, participants, latest reply)
 * and open the dedicated thread panel instead of expanding inline.
 */
export function CommentThreads({
  comments,
  createCommentPath,
  readOnly = false,
  canComment,
  onCommentsChange,
  targetCommentId = null,
  identities,
  unreadThreadIds,
  onOpenThread,
}: {
  comments: Comment[];
  /** POST endpoint that creates a top-level comment. */
  createCommentPath: string;
  readOnly?: boolean;
  /** Whether the current user may post comments (viewers can). Defaults to !readOnly. */
  canComment?: boolean;
  onCommentsChange: (next: Comment[]) => void;
  /** The root comment a notification pointed at; highlighted in the main list. */
  targetCommentId?: string | null;
  /** Assignment-directory identities, used to resolve comment authors' profiles. */
  identities?: ReadonlyArray<AssigneeIdentity>;
  /** Thread roots that currently have unread reply notifications. */
  unreadThreadIds?: ReadonlySet<string>;
  /** Open the dedicated thread panel for a root comment. */
  onOpenThread?: (rootId: string, options: { focusComposer: boolean }) => void;
}) {
  const mayComment = canComment ?? !readOnly;
  const [commentBody, setCommentBody] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<Comment | null>(null);

  const threads = React.useMemo(() => buildCommentThreads(comments), [comments]);
  const imageByAuthor = React.useMemo(() => buildImageByAuthor(identities), [identities]);

  async function addComment(event: React.FormEvent) {
    event.preventDefault();
    const body = commentBody.trim();
    if (!body) return;
    setBusy(true);
    try {
      const { comment } = await api<{ comment: Comment }>(createCommentPath, {
        method: "POST",
        body: JSON.stringify({ body }),
      });
      onCommentsChange(
        comments.some((item) => item.id === comment.id) ? comments : [...comments, comment],
      );
      setCommentBody("");
    } catch (error) {
      toast.error("Could not add comment", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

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

  return (
    <>
      {threads.length > 0 && (
        <ul className="space-y-5">
          {threads.map((thread) => {
            const summary = summarizeThread(thread);
            const unread = unreadThreadIds?.has(thread.root.id) ?? false;
            const latest = summary.latestReply;
            const visibleParticipants = summary.participants.slice(0, PREVIEW_PARTICIPANT_LIMIT);
            const extraParticipants = summary.participants.length - visibleParticipants.length;
            return (
              <li key={thread.root.id}>
                <CommentRow
                  comment={thread.root}
                  imageByAuthor={imageByAuthor}
                  highlight={targetCommentId === thread.root.id}
                  onSaveEdit={saveEdit}
                  onDelete={setDeleteTarget}
                  onReply={
                    mayComment
                      ? () => onOpenThread?.(thread.root.id, { focusComposer: true })
                      : undefined
                  }
                />
                {summary.replyCount > 0 && latest && (
                  <button
                    type="button"
                    onClick={() => onOpenThread?.(thread.root.id, { focusComposer: false })}
                    className="group/thread mt-2 ml-8 flex w-[calc(100%-2rem)] items-center gap-2 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2 text-left transition-colors hover:border-border hover:bg-muted/50"
                    aria-label={`Open thread: ${summary.replyCount} ${summary.replyCount === 1 ? "reply" : "replies"}${unread ? ", unread" : ""}`}
                  >
                    <span className="flex shrink-0 -space-x-1.5">
                      {visibleParticipants.map((participant) => (
                        <UserAvatar
                          key={participant.key}
                          name={participant.name}
                          userId={participant.authorId}
                          imageUrl={
                            participant.authorId
                              ? (imageByAuthor.get(participant.authorId) ?? null)
                              : null
                          }
                          className="size-5 ring-2 ring-background"
                        />
                      ))}
                      {extraParticipants > 0 && (
                        <span className="grid size-5 place-items-center rounded-full bg-muted text-[9px] font-medium text-muted-foreground ring-2 ring-background">
                          +{extraParticipants}
                        </span>
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-2xs">
                        <MessageSquare className="size-3 shrink-0 text-muted-foreground" />
                        <span className="font-medium text-foreground/80">
                          {summary.replyCount} {summary.replyCount === 1 ? "reply" : "replies"}
                        </span>
                        {unread && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-1.5 py-px text-[10px] font-medium text-primary">
                            <span className="size-1.5 rounded-full bg-primary" />
                            New
                          </span>
                        )}
                        <span className="ml-auto shrink-0 text-muted-foreground">
                          {formatRelative(latest.createdAt)}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-2xs text-muted-foreground">
                        <span className="font-medium text-foreground/70">{latest.author}:</span>{" "}
                        {snippet(latest.body)}
                      </span>
                    </span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {mayComment && (
        <form onSubmit={addComment} className={threads.length > 0 ? "mt-4" : "mt-3"}>
          <Textarea
            value={commentBody}
            onChange={(event) => setCommentBody(event.target.value)}
            placeholder="Leave a comment…"
            rows={2}
            maxLength={2000}
            className="min-h-[64px] text-xs"
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="mt-1.5 flex items-center justify-between">
            <span className="flex items-center gap-1 text-2xs text-muted-foreground">
              ⌘↵ to comment
            </span>
            <Button
              type="submit"
              size="sm"
              disabled={!commentBody.trim() || busy}
              className="h-7 text-xs"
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
