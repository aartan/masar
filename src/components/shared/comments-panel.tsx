"use client";

import * as React from "react";
import { Loader2, MessageSquare, X } from "lucide-react";

import { CommentThreads } from "@/components/shared/comment-threads";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/client-api";
import { scrollElementIntoContainer } from "@/lib/scroll-into-container";
import type { Comment } from "@/lib/types";

/**
 * Floating comments drawer for whiteboards and notes. Renders the shared
 * threaded comment UI against `/api/boards/:boardId/comments`. Mirrors the
 * note outline panel's visual language. The inner content mounts fresh on
 * every open, so the panel always loads current state.
 */
export function CommentsPanel({
  boardId,
  open,
  readOnly = false,
  canComment,
  onClose,
  targetCommentId = null,
}: {
  boardId: string;
  open: boolean;
  readOnly?: boolean;
  canComment?: boolean;
  onClose: () => void;
  /**
   * A notification comment target: after the list loads, the matching
   * comment (or reply) is scrolled into view inside the panel and briefly
   * highlighted. Only this panel scrolls — never the page behind it.
   */
  targetCommentId?: string | null;
}) {
  if (!open) return null;
  return (
    <CommentsPanelContent
      boardId={boardId}
      readOnly={readOnly}
      canComment={canComment}
      onClose={onClose}
      targetCommentId={targetCommentId}
    />
  );
}

function CommentsPanelContent({
  boardId,
  readOnly,
  canComment,
  onClose,
  targetCommentId,
}: {
  boardId: string;
  readOnly: boolean;
  canComment?: boolean;
  onClose: () => void;
  targetCommentId?: string | null;
}) {
  const [comments, setComments] = React.useState<Comment[] | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    api<{ comments: Comment[] }>(`/api/boards/${boardId}/comments`)
      .then((data) => {
        if (!cancelled) setComments(data.comments);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [boardId]);

  // Scroll only after the target row has actually rendered. The effect runs
  // after the commit that rendered `comments`, so no timers or mount
  // assumptions are involved. A comment that no longer exists simply never
  // matches: the panel stays put and the list loads normally.
  React.useEffect(() => {
    if (!targetCommentId || !comments) return;
    const container = listRef.current;
    if (!container) return;
    const target = Array.from(container.querySelectorAll<HTMLElement>("[data-comment-id]")).find(
      (row) => row.getAttribute("data-comment-id") === targetCommentId,
    );
    if (!target) return;
    scrollElementIntoContainer(target, container);
  }, [targetCommentId, comments]);

  return (
    <div
      className="absolute inset-y-3 right-3 z-20 flex w-72 max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-2xl border border-border/70 bg-background/95 shadow-float backdrop-blur"
      role="complementary"
      aria-label="Comments"
    >
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="text-[12px] font-medium">Comments</span>
        {comments !== null && (
          <span className="rounded-full bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
            {comments.length}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label="Close comments"
          onClick={onClose}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      <div ref={listRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {comments === null && !loadError ? (
          <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Loading comments…
          </div>
        ) : loadError ? (
          <p className="py-4 text-center text-[12px] text-muted-foreground">{loadError}</p>
        ) : (
          <CommentThreads
            comments={comments ?? []}
            createCommentPath={`/api/boards/${boardId}/comments`}
            readOnly={readOnly}
            canComment={canComment}
            onCommentsChange={setComments}
            targetCommentId={targetCommentId}
          />
        )}
      </div>
    </div>
  );
}
