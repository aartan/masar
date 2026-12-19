import * as React from "react";
import {
  ChevronRight,
  FileText,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  LayoutGrid,
  MoreHorizontal,
  Pencil,
  PenLine,
  Plus,
  Trash2,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatRelative } from "@/lib/dates";
import type { FolderTreeNode } from "@/lib/folder-tree";
import type { BoardType } from "@/lib/constants";
import type { BoardSummary, FolderSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Visual identity per item kind. Tones use the label palette tokens, which are
 * defined for both light and dark themes in `globals.css`.
 */
export const SPACE_TYPE_META: Record<
  BoardType,
  { icon: LucideIcon; label: string; tone: string }
> = {
  kanban: {
    icon: LayoutGrid,
    label: "Kanban",
    tone: "bg-[var(--label-sage-bg)] text-[var(--label-sage-fg)]",
  },
  whiteboard: {
    icon: PenLine,
    label: "Whiteboard",
    tone: "bg-[var(--label-sky-bg)] text-[var(--label-sky-fg)]",
  },
  note: {
    icon: FileText,
    label: "Note",
    tone: "bg-[var(--label-amber-bg)] text-[var(--label-amber-fg)]",
  },
};

export const FOLDER_TONE =
  "bg-[var(--label-slate-bg)] text-[var(--label-slate-fg)]";

export const PROJECT_TONE =
  "bg-primary/10 text-primary dark:bg-[var(--label-sage-bg)] dark:text-[var(--label-sage-fg)]";

export function spaceMeta(type: BoardType) {
  return SPACE_TYPE_META[type] ?? SPACE_TYPE_META.kanban;
}

export function IconTile({
  icon: Icon,
  tone,
  size = "md",
  className,
}: {
  icon: LucideIcon;
  tone: string;
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center",
        size === "sm" ? "size-7 rounded-md" : "size-8 rounded-lg",
        tone,
        className,
      )}
    >
      <Icon className={size === "sm" ? "size-3.5" : "size-4"} />
    </span>
  );
}

export function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function countFolderSpaces(node: FolderTreeNode): number {
  return (
    node.boards.length +
    node.folders.reduce((total, child) => total + countFolderSpaces(child), 0)
  );
}

export function countFolderDescendants(node: FolderTreeNode): number {
  return node.folders.reduce(
    (total, child) => total + 1 + countFolderDescendants(child),
    0,
  );
}

export function collectFolderIds(nodes: FolderTreeNode[]): string[] {
  return nodes.flatMap((node) => [
    node.folder.id,
    ...collectFolderIds(node.folders),
  ]);
}

export function SpaceGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {children}
    </div>
  );
}

export function BoardCard({
  board,
  onOpen,
}: {
  board: BoardSummary;
  onOpen: () => void;
}) {
  const meta = spaceMeta(board.type);
  const pct =
    board.taskCount > 0
      ? Math.round((board.doneCount / board.taskCount) * 100)
      : 0;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="group animate-rise flex min-h-[104px] flex-col rounded-xl border border-border/70 bg-card p-3.5 text-left shadow-soft outline-none transition-[border-color,box-shadow,background-color] hover:border-foreground/15 hover:shadow-float focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <div className="flex items-center gap-2.5">
        <IconTile icon={meta.icon} tone={meta.tone} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-medium text-foreground">
            {board.name}
          </span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {meta.label} · Updated {formatRelative(board.updatedAt)}
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground opacity-0 transition-[opacity,transform] group-hover:translate-x-0.5 group-hover:opacity-100 group-focus-visible:opacity-100" />
      </div>

      {board.type === "kanban" ? (
        <div className="mt-auto pt-3">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>
              {board.doneCount}/{board.taskCount} done ·{" "}
              {plural(board.columnCount, "column")}
            </span>
            <span className="font-medium tabular-nums text-foreground/80">
              {pct}%
            </span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width]"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      ) : (
        <p className="mt-auto line-clamp-1 pt-3 text-[11.5px] text-muted-foreground">
          {board.description?.trim() ||
            (board.type === "note" ? "Rich-text document" : "Freeform canvas")}
        </p>
      )}
    </button>
  );
}

export interface FolderSectionHandlers {
  archived: boolean;
  isCollapsed: (folderId: string) => boolean;
  onToggle: (folderId: string) => void;
  onOpenBoard: (boardId: string) => void;
  onCreateSpace: (folderId: string) => void;
  onCreateFolder: (parentId: string | null, parentName?: string) => void;
  onSettings: (folder: FolderSummary) => void;
  onDelete: (folder: FolderSummary) => void;
}

export function FolderSection({
  node,
  ...handlers
}: { node: FolderTreeNode } & FolderSectionHandlers) {
  const {
    archived,
    isCollapsed,
    onToggle,
    onOpenBoard,
    onCreateSpace,
    onCreateFolder,
    onSettings,
    onDelete,
  } = handlers;
  const folder = node.folder;
  const expanded = !isCollapsed(folder.id);
  const spaceCount = countFolderSpaces(node);
  const folderCount = countFolderDescendants(node);
  const childCount = node.folders.length + node.boards.length;
  const contentId = `folder-content-${folder.id}`;

  return (
    <div className="animate-rise">
      <div className="group/folder flex h-11 items-center gap-1 rounded-lg pr-1 transition-colors hover:bg-accent/50 focus-within:bg-accent/40">
        <button
          type="button"
          onClick={() => onToggle(folder.id)}
          aria-expanded={expanded}
          aria-controls={contentId}
          aria-label={expanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
          className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg pl-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
              expanded && "rotate-90",
            )}
          />
          <IconTile
            icon={expanded ? FolderOpen : Folder}
            tone={FOLDER_TONE}
            size="sm"
          />
          <span className="min-w-0 truncate text-[13.5px] font-semibold text-foreground">
            {folder.name}
          </span>
          <span className="hidden shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground sm:inline">
            {folderCount > 0 && `${plural(folderCount, "folder")} · `}
            {plural(spaceCount, "space")}
          </span>
        </button>
        {!archived && (
          <div className="flex shrink-0 items-center gap-0.5 transition-opacity md:opacity-60 md:group-hover/folder:opacity-100 md:group-focus-within/folder:opacity-100 md:has-[[data-state=open]]:opacity-100">
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onCreateSpace(folder.id)}
              aria-label={`Add space to ${folder.name}`}
            >
              <Plus className="size-4" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Folder actions for ${folder.name}`}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-[190px]">
                <DropdownMenuItem onClick={() => onCreateSpace(folder.id)}>
                  <Plus />
                  New space
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => onCreateFolder(folder.id, folder.name)}
                >
                  <FolderPlus />
                  New subfolder
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => onSettings(folder)}>
                  <Pencil />
                  Rename or move
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => onDelete(folder)}
                  className="text-destructive"
                >
                  <Trash2 />
                  Delete folder
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>

      {expanded && (
        <TreeChildren id={contentId}>
          {node.folders.length > 0 && (
            <div className="space-y-1">
              {node.folders.map((child) => (
                <FolderSection key={child.folder.id} node={child} {...handlers} />
              ))}
            </div>
          )}

          {node.boards.length > 0 && (
            <div className={cn(node.folders.length > 0 && "pt-1")}>
              <SpaceGrid>
                {node.boards.map((board) => (
                  <BoardCard
                    key={board.id}
                    board={board}
                    onOpen={() => onOpenBoard(board.id)}
                  />
                ))}
              </SpaceGrid>
            </div>
          )}

          {childCount === 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-dashed border-border px-3 py-2.5 text-[11.5px] text-muted-foreground">
              <span>Empty folder</span>
              {!archived && (
                <>
                  <button
                    type="button"
                    onClick={() => onCreateSpace(folder.id)}
                    className="rounded font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring dark:text-[var(--label-sage-fg)]"
                  >
                    Add a space
                  </button>
                  <button
                    type="button"
                    onClick={() => onCreateFolder(folder.id, folder.name)}
                    className="rounded font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring dark:text-[var(--label-sage-fg)]"
                  >
                    Add a subfolder
                  </button>
                </>
              )}
            </div>
          )}
        </TreeChildren>
      )}
    </div>
  );
}

/** Indented container with a vertical rail, shared by the project root and folders. */
export function TreeChildren({
  id,
  children,
}: {
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      id={id}
      className="ml-[18px] space-y-2 border-l border-border/70 pt-1 pb-2 pl-3 sm:pl-4"
    >
      {children}
    </div>
  );
}

/** Root node of the contents tree: the project itself. */
export function ProjectRootRow({
  name,
  folderCount,
  spaceCount,
  archived,
  onCreateSpace,
  onCreateFolder,
}: {
  name: string;
  folderCount: number;
  spaceCount: number;
  archived: boolean;
  onCreateSpace: () => void;
  onCreateFolder: () => void;
}) {
  return (
    <div className="group/folder flex h-12 items-center gap-2 rounded-lg pr-1 pl-1">
      <IconTile icon={FolderKanban} tone={PROJECT_TONE} />
      <span className="min-w-0 truncate text-[14px] font-semibold text-foreground">
        {name}
      </span>
      <span className="hidden shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground sm:inline">
        {plural(folderCount, "folder")} · {plural(spaceCount, "space")}
      </span>
      <span className="flex-1" />
      {!archived && (
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onCreateSpace}
            aria-label="Add space to project root"
          >
            <Plus className="size-4" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Root actions for ${name}`}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[190px]">
              <DropdownMenuItem onClick={onCreateSpace}>
                <Plus />
                New space
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onCreateFolder}>
                <FolderPlus />
                New folder
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  );
}

export function StatTile({
  label,
  value,
  hint,
  tone,
  children,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: "destructive";
  children?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-xl border border-border/70 bg-card px-3.5 py-3 shadow-soft",
        tone === "destructive" && "border-destructive/30 bg-destructive/5",
      )}
    >
      <p
        className={cn(
          "text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase",
          tone === "destructive" && "text-destructive",
        )}
      >
        {label}
      </p>
      <p
        className={cn(
          "mt-1 text-[18px] leading-tight font-semibold tabular-nums",
          tone === "destructive" && "text-destructive",
        )}
      >
        {value}
      </p>
      {hint && (
        <div className="mt-1 truncate text-[11px] text-muted-foreground">{hint}</div>
      )}
      {children}
    </div>
  );
}
