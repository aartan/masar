import { FileText, ListTree, MessageSquare, Settings2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SaveIndicator } from "@/components/shared/save-indicator";
import { SpaceDescription } from "@/components/shared/space-description";
import type { NoteSaveStatus } from "@/lib/note-save-loop";
import type { BoardSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { readOnlyLabel, type ReadOnlyReason } from "@/lib/viewer-readonly";

export function NoteHeader({
  board,
  readOnly,
  readOnlyReason = "archived",
  status,
  lastSavedAt,
  offline,
  outlineOpen,
  hideOutline = false,
  commentsOpen,
  onToggleOutline,
  onToggleComments,
  onRetry,
  onOpenSettings,
}: {
  board: BoardSummary;
  readOnly: boolean;
  /** Why the note is read-only (archived vs viewer vs revoked); drives copy. */
  readOnlyReason?: Exclude<ReadOnlyReason, null>;
  status: NoteSaveStatus;
  lastSavedAt: number | null;
  offline: boolean;
  outlineOpen: boolean;
  /** Hide the outline toggle (markdown notes have no outline panel). */
  hideOutline?: boolean;
  commentsOpen: boolean;
  onToggleOutline: () => void;
  onToggleComments: () => void;
  onRetry: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <div className="flex items-center gap-3 border-b border-border/60 bg-background/65 px-4 py-3 sm:px-6">
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="truncate font-display text-[15px] font-semibold">{board.name}</h1>
          {readOnly && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              {readOnlyLabel(readOnlyReason)}
            </span>
          )}
        </div>
        <SpaceDescription description={board.description} />
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <SaveIndicator
          status={status}
          onRetry={onRetry}
          offline={offline}
          lastSavedAt={lastSavedAt}
        />
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={commentsOpen ? "Hide comments" : "Show comments"}
          aria-pressed={commentsOpen}
          data-selected={commentsOpen || undefined}
          className={cn(commentsOpen && "bg-accent text-accent-foreground")}
          onClick={onToggleComments}
        >
          <MessageSquare className="size-3.5" />
        </Button>
        {!hideOutline && (
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={outlineOpen ? "Hide outline" : "Show outline"}
            aria-pressed={outlineOpen}
            data-selected={outlineOpen || undefined}
            className={cn(outlineOpen && "bg-accent text-accent-foreground")}
            onClick={onToggleOutline}
          >
            <ListTree className="size-3.5" />
          </Button>
        )}
        {!readOnly && (
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onOpenSettings}
            aria-label="Note settings"
          >
            <Settings2 className="size-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}
