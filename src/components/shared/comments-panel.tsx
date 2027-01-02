"use client";

import * as React from "react";
import { ChevronLeft, Loader2, MessageSquare } from "lucide-react";

import { CommentThreadPanel } from "@/components/shared/comment-thread-panel";
import { CommentThreads } from "@/components/shared/comment-threads";
import { SpaceSidePanel } from "@/components/shared/space-side-panel";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/client-api";
import { findThreadRootId } from "@/lib/comment-threads";
import { scrollElementIntoContainer } from "@/lib/scroll-into-container";
import { useThreadUnreadNotifications } from "@/lib/use-thread-unread";
import type { AssigneeIdentity, Comment, ProjectAssignmentDirectory } from "@/lib/types";

/**
 * Floating comments drawer for whiteboards and notes. Renders the shared
 * threaded comment UI against `/api/boards/:boardId/comments`. The main list
 * and dedicated thread view share the same panel slot (master-detail), with
 * the main list's scroll position preserved across Back.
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
   * A notification comment target: a reply target opens its thread and
   * highlights the reply; a root target is scrolled into view and highlighted
   * inside the main list. Only this panel scrolls — never the page behind it.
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
  const [activeThread, setActiveThread] = React.useState<{
    rootId: string;
    focusComposer: boolean;
  } | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const savedListScrollRef = React.useRef(0);
  const restoreListScrollRef = React.useRef<number | null>(null);
  const handledTargetRef = React.useRef<string | null>(null);
  const { unreadRootIds, markThreadRead } = useThreadUnreadNotifications(comments);
  const markThreadReadRef = React.useRef(markThreadRead);
  React.useEffect(() => {
    markThreadReadRef.current = markThreadRead;
  });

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

  function openThread(rootId: string, options: { focusComposer: boolean }) {
    if (!activeThread && listRef.current) {
      savedListScrollRef.current = listRef.current.scrollTop;
    }
    markThreadReadRef.current(rootId);
    setActiveThread({ rootId, focusComposer: options.focusComposer });
  }

  function closeThread() {
    restoreListScrollRef.current = savedListScrollRef.current;
    setActiveThread(null);
  }

  // Restore the main list's scroll only after it has remounted; the browser
  // does not preserve scroll for a replaced child.
  React.useLayoutEffect(() => {
    if (activeThread === null && restoreListScrollRef.current !== null) {
      if (listRef.current) listRef.current.scrollTop = restoreListScrollRef.current;
      restoreListScrollRef.current = null;
    }
  }, [activeThread]);

  // Notification target: replies open their thread directly; roots scroll in
  // the main list. A target that no longer exists simply never matches.
  React.useEffect(() => {
    if (!targetCommentId || !comments) return;
    if (handledTargetRef.current === targetCommentId) return;
    const rootId = findThreadRootId(comments, targetCommentId);
    if (!rootId) {
      handledTargetRef.current = targetCommentId;
      return;
    }
    if (rootId !== targetCommentId) {
      const timeout = window.setTimeout(() => {
        handledTargetRef.current = targetCommentId;
        markThreadReadRef.current(rootId);
        setActiveThread({ rootId, focusComposer: false });
      }, 0);
      return () => window.clearTimeout(timeout);
    }
    handledTargetRef.current = targetCommentId;
    const container = listRef.current;
    if (!container) return;
    const target = Array.from(container.querySelectorAll<HTMLElement>("[data-comment-id]")).find(
      (row) => row.getAttribute("data-comment-id") === targetCommentId,
    );
    if (target) scrollElementIntoContainer(target, container);
  }, [targetCommentId, comments]);

  const mayComment = canComment ?? !readOnly;

  return (
    <SpaceSidePanel
      title={activeThread ? "Thread" : "Comments"}
      icon={<MessageSquare />}
      ariaLabel={activeThread ? "Thread" : "Comments"}
      closeLabel="Close comments"
      open
      onClose={onClose}
      onEscape={activeThread ? closeThread : onClose}
      leading={
        activeThread ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="-ml-1 size-6 shrink-0"
            aria-label="Back to comments"
            onClick={closeThread}
          >
            <ChevronLeft className="size-3.5" />
          </Button>
        ) : null
      }
      trailing={
        !activeThread && comments !== null ? (
          <span className="rounded-full bg-muted px-1.5 py-px text-2xs text-muted-foreground">
            {comments.length}
          </span>
        ) : null
      }
      className={
        activeThread
          ? "max-sm:inset-0 max-sm:z-40 max-sm:h-dvh max-sm:w-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0"
          : undefined
      }
    >
      {activeThread ? (
        <CommentThreadPanel
          comments={comments ?? []}
          rootId={activeThread.rootId}
          createCommentPath={`/api/boards/${boardId}/comments`}
          canComment={mayComment}
          identities={identities ?? undefined}
          targetCommentId={targetCommentId}
          autoFocusComposer={activeThread.focusComposer}
          onCommentsChange={setComments}
          onClose={closeThread}
        />
      ) : (
        <div ref={listRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {comments === null && !loadError ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              Loading comments…
            </div>
          ) : loadError ? (
            <p className="py-4 text-center text-xs text-muted-foreground">{loadError}</p>
          ) : (
            <CommentThreads
              comments={comments ?? []}
              createCommentPath={`/api/boards/${boardId}/comments`}
              readOnly={readOnly}
              canComment={canComment}
              onCommentsChange={setComments}
              targetCommentId={targetCommentId}
              identities={identities ?? undefined}
              unreadThreadIds={unreadRootIds}
              onOpenThread={openThread}
            />
          )}
        </div>
      )}
    </SpaceSidePanel>
  );
}
