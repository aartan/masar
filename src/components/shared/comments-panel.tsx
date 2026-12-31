"use client";

import * as React from "react";
import { Loader2, MessageSquare } from "lucide-react";

import { CommentThreads } from "@/components/shared/comment-threads";
import { SpaceSidePanel } from "@/components/shared/space-side-panel";
import { api, errorMessage } from "@/lib/client-api";
import { scrollElementIntoContainer } from "@/lib/scroll-into-container";
import type { AssigneeIdentity, Comment, ProjectAssignmentDirectory } from "@/lib/types";

/**
 * Floating comments drawer for whiteboards and notes. Renders the shared
 * threaded comment UI against `/api/boards/:boardId/comments`. Mirrors the
 * note outline panel's visual language. The inner content mounts fresh on
 * every open, so the panel always loads current state.
 *
 * When the board belongs to a project, the panel also loads the cached
 * assignment directory so comment authors get their profile pictures. The
 * directory is a local, cache-only read that can never block the comments;
 * a missing or failed directory degrades to the initials fallback.
 */
export function CommentsPanel({
  boardId,
  open,
  readOnly = false,
  canComment,
  onClose,
  targetCommentId = null,
  projectId = null,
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
  /** The board's project, when the space is not a global space. */
  projectId?: string | null;
}) {
  if (!open) return null;
  return (
    <CommentsPanelContent
      boardId={boardId}
      readOnly={readOnly}
      canComment={canComment}
      onClose={onClose}
      targetCommentId={targetCommentId}
      projectId={projectId}
    />
  );
}

function CommentsPanelContent({
  boardId,
  readOnly,
  canComment,
  onClose,
  targetCommentId,
  projectId,
}: {
  boardId: string;
  readOnly: boolean;
  canComment?: boolean;
  onClose: () => void;
  targetCommentId?: string | null;
  projectId?: string | null;
}) {
  const [comments, setComments] = React.useState<Comment[] | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [identities, setIdentities] = React.useState<AssigneeIdentity[] | null>(null);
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

  // Author profile pictures come from the project's cached assignment
  // directory. Failures and missing directories are silent: comments render
  // with the initials fallback instead of blocking on identity data.
  React.useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    const load = () => {
      api<ProjectAssignmentDirectory>(`/api/projects/${encodeURIComponent(projectId)}/assignees`)
        .then((directory) => {
          if (!cancelled) setIdentities(directory.identities);
        })
        .catch(() => {
          /* initials fallback; never block comments */
        });
    };
    load();
    const onDirectoryChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId: string }>).detail;
      if (detail?.projectId === projectId) load();
    };
    window.addEventListener("masar:assignees-changed", onDirectoryChanged);
    return () => {
      cancelled = true;
      window.removeEventListener("masar:assignees-changed", onDirectoryChanged);
    };
  }, [projectId]);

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
    <SpaceSidePanel
      title="Comments"
      icon={<MessageSquare />}
      ariaLabel="Comments"
      closeLabel="Close comments"
      open
      onClose={onClose}
      trailing={
        comments !== null ? (
          <span className="rounded-full bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
            {comments.length}
          </span>
        ) : null
      }
    >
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
            identities={identities ?? undefined}
          />
        )}
      </div>
    </SpaceSidePanel>
  );
}
