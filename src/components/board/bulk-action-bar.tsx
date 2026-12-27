"use client";

import * as React from "react";
import { Check, Loader2, Trash2 } from "lucide-react";

import { MoveToBoardDropdown } from "@/components/board/move-to-board-menu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { BoardColumn, Task } from "@/lib/types";
import { cn } from "@/lib/utils";

export function BulkActionBar({
  selectedTasks,
  visibleCount,
  allVisibleSelected,
  someVisibleSelected,
  columns,
  currentBoardId,
  busy,
  onSelectAllChange,
  onMoveToColumn,
  onMoveToBoard,
  onDelete,
  onClearSelection,
}: {
  selectedTasks: Task[];
  visibleCount: number;
  allVisibleSelected: boolean;
  someVisibleSelected: boolean;
  columns: BoardColumn[];
  currentBoardId: string;
  busy: boolean;
  onSelectAllChange: (selected: boolean) => void;
  onMoveToColumn: (columnId: string) => void;
  onMoveToBoard: (boardId: string) => void;
  onDelete: () => void;
  onClearSelection: () => void;
}) {
  const selectAllId = React.useId();
  const selectedCount = selectedTasks.length;

  return (
    <div
      role="toolbar"
      aria-label="Bulk task actions"
      className="flex flex-wrap items-center gap-x-3 gap-y-2"
    >
      <span
        className="inline-flex items-center gap-1.5 text-[12px] font-medium tabular-nums text-foreground"
        aria-live="polite"
      >
        {busy && <Loader2 className="size-3 animate-spin" />}
        {selectedCount === 0 ? "Select tasks" : `${selectedCount} selected`}
      </span>

      <span className="inline-flex items-center gap-1.5">
        <Checkbox
          id={selectAllId}
          aria-label="Select all visible tasks"
          checked={allVisibleSelected ? true : someVisibleSelected ? "indeterminate" : false}
          onCheckedChange={(checked) => onSelectAllChange(checked === true)}
          disabled={busy || visibleCount === 0}
        />
        <label htmlFor={selectAllId} className="cursor-pointer text-[11.5px] text-muted-foreground">
          Select all visible ({visibleCount})
        </label>
      </span>

      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="xs"
              disabled={busy || selectedCount === 0 || columns.length === 0}
            >
              <Check className="size-3.5" />
              Move to column
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {columns.map((column) => {
              const alreadyThere =
                selectedCount > 0 && selectedTasks.every((task) => task.columnId === column.id);
              return (
                <DropdownMenuItem
                  key={column.id}
                  disabled={alreadyThere}
                  onSelect={() => onMoveToColumn(column.id)}
                >
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      column.isDone ? "bg-primary" : "bg-muted-foreground/40",
                    )}
                  />
                  {column.name}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>

        <MoveToBoardDropdown
          boardId={currentBoardId}
          onMoveToBoard={onMoveToBoard}
          disabled={busy || selectedCount === 0}
        />

        <Button
          variant="ghost"
          size="xs"
          onClick={onDelete}
          disabled={busy || selectedCount === 0}
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
        >
          <Trash2 className="size-3.5" />
          Delete
        </Button>

        {selectedCount > 0 && (
          <Button variant="ghost" size="xs" onClick={onClearSelection} disabled={busy}>
            Clear
          </Button>
        )}
      </div>
    </div>
  );
}
