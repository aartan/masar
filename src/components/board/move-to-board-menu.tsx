"use client";

import * as React from "react";
import { Check, LayoutGrid } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useWorkspace } from "@/components/layout/workspace-provider";
import { comparePosition, folderPathLabel } from "@/lib/folder-tree";
import type { BoardSummary, FolderSummary, ProjectSummary } from "@/lib/types";

type MoveDestinations = {
  currentBoard: BoardSummary | undefined;
  activeProjects: ProjectSummary[];
  kanbanBoards: BoardSummary[];
  unplacedBoards: BoardSummary[];
  folders: FolderSummary[];
};

function useMoveToBoardDestinations(boardId: string): MoveDestinations | null {
  const { boards, folders, projects } = useWorkspace();
  const currentBoard = boards.find((item) => item.id === boardId);
  const archivedProjectIds = new Set(
    projects.filter((project) => project.archived).map((project) => project.id),
  );
  const kanbanBoards = boards.filter((item) => item.type === "kanban");
  const activeProjects = projects.filter((project) => !project.archived);
  const projectIds = new Set(activeProjects.map((project) => project.id));

  const destinationCount = kanbanBoards.filter((item) => item.id !== boardId).length;
  if (destinationCount === 0) return null;

  // Boards whose project is missing entirely (corrupt sync data or legacy
  // rows) would otherwise become unreachable; list them at the end.
  const unplacedBoards = kanbanBoards.filter(
    (item) =>
      item.id !== boardId &&
      (item.projectId === null ||
        (!projectIds.has(item.projectId) && !archivedProjectIds.has(item.projectId))),
  );

  return { currentBoard, activeProjects, kanbanBoards, unplacedBoards, folders };
}

function MoveToBoardItems({
  boardId,
  currentBoard,
  activeProjects,
  kanbanBoards,
  unplacedBoards,
  folders,
  onMoveToBoard,
}: MoveDestinations & {
  boardId: string;
  onMoveToBoard: (boardId: string) => void;
}) {
  return (
    <>
      {currentBoard && (
        <DropdownMenuItem disabled>
          <Check />
          <span className="truncate">{currentBoard.name}</span>
          <span className="ml-auto shrink-0 pl-2 text-[10.5px] text-muted-foreground">Current</span>
        </DropdownMenuItem>
      )}
      {currentBoard && <DropdownMenuSeparator />}
      {activeProjects.map((project) => {
        const destinations = kanbanBoards
          .filter((board) => board.projectId === project.id && board.id !== boardId)
          .sort((a, b) => {
            const aPath = folderPathLabel(folders, a.folderId);
            const bPath = folderPathLabel(folders, b.folderId);
            const aRoot = aPath === "Project root";
            const bRoot = bPath === "Project root";
            if (aRoot !== bRoot) return aRoot ? -1 : 1;
            if (!aRoot && aPath !== bPath) return aPath.localeCompare(bPath);
            return comparePosition(a, b);
          });
        if (destinations.length === 0) return null;
        return (
          <DropdownMenuSub key={project.id}>
            <DropdownMenuSubTrigger>
              <span className="truncate">{project.name}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-48">
              {destinations.map((board) => (
                <BoardItem
                  key={board.id}
                  board={board}
                  path={board.folderId ? folderPathLabel(folders, board.folderId) : undefined}
                  onSelect={onMoveToBoard}
                />
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      })}
      {unplacedBoards.length > 0 && (
        <>
          <DropdownMenuSeparator />
          {unplacedBoards.map((board) => (
            <BoardItem key={board.id} board={board} onSelect={onMoveToBoard} />
          ))}
        </>
      )}
    </>
  );
}

/**
 * The "Move to board" submenu of a task card's actions menu. Destinations are
 * grouped by project: each project is a submenu whose boards are listed flat,
 * with boards inside folders showing their folder path ("Q3 / Launch") as a
 * muted suffix. The hierarchy is kept to two levels so the chain fits on
 * screen without the submenus flipping back over the parent menu. The current
 * board is shown at the top, disabled.
 */
export function MoveToBoardMenu({
  boardId,
  onMoveToBoard,
}: {
  boardId: string;
  onMoveToBoard: (boardId: string) => void;
}) {
  const destinations = useMoveToBoardDestinations(boardId);
  if (!destinations) return null;

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <LayoutGrid />
        Move to board
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-48">
        <MoveToBoardItems boardId={boardId} {...destinations} onMoveToBoard={onMoveToBoard} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** Standalone destination picker used by the bulk action toolbar. */
export function MoveToBoardDropdown({
  boardId,
  onMoveToBoard,
  disabled,
}: {
  boardId: string;
  onMoveToBoard: (boardId: string) => void;
  disabled?: boolean;
}) {
  const destinations = useMoveToBoardDestinations(boardId);
  if (!destinations) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="xs" disabled={disabled}>
          <LayoutGrid className="size-3.5" />
          Move to board
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <MoveToBoardItems boardId={boardId} {...destinations} onMoveToBoard={onMoveToBoard} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BoardItem({
  board,
  path,
  onSelect,
}: {
  board: BoardSummary;
  path?: string;
  onSelect: (boardId: string) => void;
}) {
  return (
    <DropdownMenuItem onSelect={() => onSelect(board.id)}>
      <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
      <span className="truncate">{board.name}</span>
      {path && (
        <span className="ml-auto max-w-[45%] shrink-0 truncate pl-2 text-[10.5px] text-muted-foreground">
          {path}
        </span>
      )}
    </DropdownMenuItem>
  );
}
