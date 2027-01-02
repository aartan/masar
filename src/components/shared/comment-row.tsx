"use client";

import * as React from "react";
import { Loader2, Pencil, Trash2 } from "lucide-react";

import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatRelative } from "@/lib/dates";
import type { Comment } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * One comment row shared by the main conversation and the thread panel. Owns
 * local edit state; mutation API calls stay at the owning surface so both
 * views update the same comments array.
 */
export function CommentRow({
  comment,
  imageByAuthor,
  highlight = false,
  onSaveEdit,
  onDelete,
  onReply,
}: {
  comment: Comment;
  imageByAuthor: ReadonlyMap<string, string>;
  highlight?: boolean;
  onSaveEdit: (commentId: string, body: string) => Promise<boolean>;
  onDelete: (comment: Comment) => void;
  onReply?: () => void;
}) {
  const [editing, setEditing] = React.useState(false);
  const [editBody, setEditBody] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const body = editBody.trim();
    if (!body) return;
    setSaving(true);
    try {
      const saved = await onSaveEdit(comment.id, body);
      if (saved) {
        setEditing(false);
        setEditBody("");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="group/comment flex gap-2.5" data-comment-id={comment.id}>
      <UserAvatar
        name={comment.author}
        userId={comment.authorId}
        imageUrl={comment.authorId ? (imageByAuthor.get(comment.authorId) ?? null) : null}
        className="mt-0.5 size-6 ring-2 ring-card"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium">{comment.author}</span>
          <span className="text-2xs text-muted-foreground">
            {formatRelative(comment.createdAt)}
          </span>
          {comment.edited && !comment.deleted && (
            <span className="text-2xs text-muted-foreground italic">Edited</span>
          )}
          {comment.canEdit && !comment.deleted && (
            <button
              type="button"
              onClick={() => {
                setEditing(true);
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
              onClick={() => onDelete(comment)}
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
        {editing ? (
          <form onSubmit={save} className="mt-1">
            <Textarea
              value={editBody}
              onChange={(event) => setEditBody(event.target.value)}
              rows={2}
              maxLength={2000}
              className="min-h-[56px] text-xs"
              autoFocus
              aria-label="Edit comment body"
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                } else if (event.key === "Escape") {
                  setEditing(false);
                  setEditBody("");
                }
              }}
            />
            <div className="mt-1.5 flex items-center justify-end gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 text-xs"
                onClick={() => {
                  setEditing(false);
                  setEditBody("");
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="h-7 text-xs"
                disabled={!editBody.trim() || saving}
              >
                {saving && <Loader2 className="size-3 animate-spin" />}
                Save
              </Button>
            </div>
          </form>
        ) : (
          <p
            className={cn(
              "mt-1 rounded-lg rounded-tl-sm bg-muted/45 px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap",
              comment.deleted ? "text-muted-foreground/70 italic" : "text-foreground/85",
              highlight && "comment-target-highlight",
            )}
          >
            {comment.body}
          </p>
        )}
        {onReply && !comment.deleted && (
          <button
            type="button"
            onClick={onReply}
            className="mt-1 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Reply
          </button>
        )}
      </div>
    </div>
  );
}
