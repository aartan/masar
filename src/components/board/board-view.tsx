"use client";

import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  closestCorners,
  pointerWithin,
  useSensor,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import {
  ChevronLeft,
  ChevronRight,
  Info,
  LayoutGrid,
  List,
  ListChecks,
  Loader2,
  MoreHorizontal,
  PencilLine,
  Plus,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { BoardColumn } from "@/components/board/board-column";
import { BoardListView } from "@/components/board/board-list-view";
import { BulkActionBar } from "@/components/board/bulk-action-bar";
import { FilterBar } from "@/components/board/filter-bar";
import { TaskDetailSheet } from "@/components/board/task-detail-sheet";
import {
  BoardSettingsDialog,
  ColumnFormDialog,
  NewTaskDialog,
} from "@/components/board/board-dialogs";
import { SizeBadge, DueDateChip, LabelChip, PriorityBars } from "@/components/shared/task-meta";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { SpaceDescription } from "@/components/shared/space-description";
import { PageSurface } from "@/components/layout/page-surface";
import { useWorkspace } from "@/components/layout/workspace-provider";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api, errorMessage } from "@/lib/client-api";
import { todayIso } from "@/lib/dates";
import {
  buildTaskOrderPayload,
  completionPercent,
  EMPTY_FILTERS,
  filterAndSortTasks,
  getFilteredColumnTasks,
  getOrderedTasks,
  hasActiveFilters,
  moveColumn,
  moveTaskOverTask,
  moveTaskSortedIntoColumn,
  moveTaskToColumnEnd,
  moveTasksToColumn,
  type TaskFilters,
} from "@/lib/task-utils";
import type {
  BoardColumn as BoardColumnType,
  BoardDetail,
  BoardSummary,
  Label,
  Task,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { useBoardHorizontalScroll } from "@/lib/use-board-horizontal-scroll";
import { useBoardSortPreference } from "@/lib/use-board-sort-preference";
import { useCommentTarget } from "@/lib/use-comment-target";
import { readOnlyLabel, type ReadOnlyReason } from "@/lib/viewer-readonly";

type DragData = {
  type?: "task" | "column" | "column-drop";
  taskId?: string;
  columnId?: string;
};

// Module-level so the dnd-kit sensor instances stay stable across renders.
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } };
const KEYBOARD_SENSOR_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates };
const NO_SENSORS: never[] = [];

type ViewMode = "board" | "list";

const VIEW_STORAGE_KEY = "masar:board-view";
const VIEW_CHANGE_EVENT = "masar:board-view-change";

function subscribeToView(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(VIEW_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(VIEW_CHANGE_EVENT, onStoreChange);
  };
}

function readStoredView(): ViewMode {
  return window.localStorage.getItem(VIEW_STORAGE_KEY) === "list" ? "list" : "board";
}

export function BoardView({
  initialData,
  initialTaskId,
  initialCommentId,
  readOnly = false,
  readOnlyReason = null,
  canComment,
  refreshToken = 0,
}: {
  initialData: BoardDetail;
  initialTaskId?: string;
  /** Notification comment target that rides along with `initialTaskId`. */
  initialCommentId?: string | null;
  readOnly?: boolean;
  /** Why the board is read-only (archived vs viewer vs revoked); drives copy. */
  readOnlyReason?: ReadOnlyReason;
  canComment?: boolean;
  refreshToken?: number;
}) {
  const navigate = useNavigate();
  const { boards, refreshBoards } = useWorkspace();
  const [board, setBoard] = React.useState<BoardSummary>(initialData.board);
  const [columns, setColumns] = React.useState<BoardColumnType[]>(initialData.columns);
  const columnSortableIds = React.useMemo(
    () => columns.map((column) => `col:${column.id}`),
    [columns],
  );
  const [tasks, setTasks] = React.useState<Task[]>(initialData.tasks);
  const [labels, setLabels] = React.useState<Label[]>(initialData.labels);
  const [boardSort, setBoardSort] = useBoardSortPreference(board.id);
  const [filters, setFilters] = React.useState<TaskFilters>(() => ({
    ...EMPTY_FILTERS,
    sort: boardSort.sort,
    sortDirection: boardSort.sortDirection,
  }));
  const view = React.useSyncExternalStore(subscribeToView, readStoredView);
  const {
    scrollerRef: boardScrollerRef,
    hasOverflow: boardHasOverflow,
    canScrollLeft: boardCanScrollLeft,
    canScrollRight: boardCanScrollRight,
    isPanning: boardIsPanning,
    scrollByColumn: scrollBoardByColumn,
  } = useBoardHorizontalScroll(`${columns.length}:${readOnly}`);
  const [selectedTaskId, setSelectedTaskId] = React.useState<string | null>(initialTaskId ?? null);
  // The comment target owns its own lifecycle: the board clears the URL with
  // raw history.replaceState, which React Router's useSearchParams does not
  // observe, so a prop derived directly from the query would stay stale after
  // the sheet closes and re-scroll later manual opens (see useCommentTarget).
  const { target: targetCommentId, clear: clearCommentTarget } = useCommentTarget(initialCommentId);
  // A deep-link arriving while the board is already mounted (task or comment
  // parameter change in the router's search state) reopens the sheet for the
  // linked task — including a new comment target on a task whose sheet was
  // closed, where the task parameter itself is unchanged.
  const deepLinkKey = `${initialTaskId ?? ""}:${initialCommentId ?? ""}`;
  const [prevDeepLinkKey, setPrevDeepLinkKey] = React.useState(deepLinkKey);
  if (deepLinkKey !== prevDeepLinkKey) {
    setPrevDeepLinkKey(deepLinkKey);
    if (initialTaskId) setSelectedTaskId(initialTaskId);
  }
  const [selectionMode, setSelectionMode] = React.useState(false);
  const [selectedTaskIds, setSelectedTaskIds] = React.useState<string[]>([]);
  const [isBulkMoving, setIsBulkMoving] = React.useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = React.useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = React.useState(false);
  const [newTaskOpen, setNewTaskOpen] = React.useState(false);
  const [newTaskColumnId, setNewTaskColumnId] = React.useState<string | undefined>();
  const [columnDialogOpen, setColumnDialogOpen] = React.useState(false);
  const [editingColumn, setEditingColumn] = React.useState<BoardColumnType | null>(null);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [deleteBoardOpen, setDeleteBoardOpen] = React.useState(false);
  const [deleteColumnTarget, setDeleteColumnTarget] = React.useState<BoardColumnType | null>(null);
  const [deleteTaskTarget, setDeleteTaskTarget] = React.useState<Task | null>(null);
  const [activeTaskId, setActiveTaskId] = React.useState<string | null>(null);
  const [activeColumnId, setActiveColumnId] = React.useState<string | null>(null);
  const [isReordering, setIsReordering] = React.useState(false);
  const dragSnapshotRef = React.useRef<{
    tasks: Task[];
    columns: BoardColumnType[];
  } | null>(null);
  // Reorder commits are chained through a promise queue so requests reach the
  // server in the order the user performed them, even for rapid consecutive
  // moves. Every task mutation bumps the version; a commit applies its
  // response (or rolls back) only when no newer mutation happened while its
  // request was in flight, so stale data can never overwrite newer changes.
  const commitChainRef = React.useRef<Promise<void>>(Promise.resolve());
  const queuedCommitsRef = React.useRef(0);
  const taskMutationVersionRef = React.useRef(0);

  // A background sync can change tasks, columns, labels or the board itself.
  // Apply the refreshed snapshot without remounting the page (which would lose
  // filters and scroll position). Skip while a drag is in flight; the next
  // sync cycle will deliver a fresh snapshot. The refresh is consumed either
  // way, so applying the stale in-flight snapshot after the drag settles can
  // never revert the user's move.
  const [appliedRefreshToken, setAppliedRefreshToken] = React.useState(refreshToken);
  if (appliedRefreshToken !== refreshToken) {
    setAppliedRefreshToken(refreshToken);
    if (!activeTaskId && !activeColumnId && !isReordering) {
      setBoard(initialData.board);
      setColumns(initialData.columns);
      setTasks(initialData.tasks);
      setLabels(initialData.labels);
      if (selectedTaskId && !initialData.tasks.some((task) => task.id === selectedTaskId)) {
        setSelectedTaskId(null);
      }
      if (readOnly || initialData.tasks.length === 0) {
        setSelectionMode(false);
        setSelectedTaskIds([]);
      }
    }
  }

  // The selected sort and its direction are preferences: keep them across
  // restarts so the board reopens in the same order. A layout effect keeps the
  // write in the same task as the user's change, so a fast reload never loses
  // the latest selection.
  React.useLayoutEffect(() => {
    setBoardSort({ sort: filters.sort, sortDirection: filters.sortDirection });
  }, [filters.sort, filters.sortDirection, setBoardSort]);

  React.useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (
        readOnly ||
        event.key.toLowerCase() !== "n" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='alertdialog']",
        )
      ) {
        return;
      }
      if (
        document.querySelector(
          "[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']",
        )
      ) {
        return;
      }
      event.preventDefault();
      setNewTaskColumnId(undefined);
      setNewTaskOpen(true);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [readOnly]);

  const filteredTasks = React.useMemo(() => filterAndSortTasks(tasks, filters), [tasks, filters]);
  const filtersActive = hasActiveFilters(filters);
  const sortActive = filters.sort !== "manual";
  const selectionActive = selectionMode && !readOnly && tasks.length > 0;
  // Automatic sorts never freeze the board: cards stay draggable and drops
  // snap to the column's sorted slot. Filters still pause dragging because
  // hidden cards would make the landing position ambiguous.
  const dragDisabled = readOnly || filtersActive || isReordering || selectionActive;
  const existingTaskIdSet = React.useMemo(() => new Set(tasks.map((task) => task.id)), [tasks]);
  const selectedTaskIdSet = React.useMemo(
    () => new Set(selectedTaskIds.filter((taskId) => existingTaskIdSet.has(taskId))),
    [selectedTaskIds, existingTaskIdSet],
  );
  const visibleTasks = React.useMemo(
    () =>
      view === "board"
        ? columns.flatMap((column) => getFilteredColumnTasks(tasks, column.id, filters))
        : filteredTasks,
    [view, columns, tasks, filters, filteredTasks],
  );
  const selectedTasks = React.useMemo(
    () => visibleTasks.filter((task) => selectedTaskIdSet.has(task.id)),
    [visibleTasks, selectedTaskIdSet],
  );
  const allVisibleSelected =
    visibleTasks.length > 0 && visibleTasks.every((task) => selectedTaskIdSet.has(task.id));
  const someVisibleSelected = visibleTasks.some((task) => selectedTaskIdSet.has(task.id));

  React.useEffect(() => {
    if (!selectionActive) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, [contenteditable='true'], [role='menu'], [role='dialog'], [role='alertdialog']",
        )
      ) {
        return;
      }
      if (
        document.querySelector(
          "[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']",
        )
      ) {
        return;
      }
      event.preventDefault();
      setSelectionMode(false);
      setSelectedTaskIds([]);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectionActive]);

  const doneColumnIds = new Set(
    columns.filter((column) => column.isDone).map((column) => column.id),
  );
  const doneCount = tasks.filter((task) => doneColumnIds.has(task.columnId)).length;
  const overdueCount = tasks.filter(
    (task) => !doneColumnIds.has(task.columnId) && task.dueDate && task.dueDate < todayIso(),
  ).length;
  const completion = completionPercent(doneCount, tasks.length);
  const selectedTask = tasks.find((task) => task.id === selectedTaskId) ?? null;
  const activeTask = tasks.find((task) => task.id === activeTaskId) ?? null;
  const activeColumn = columns.find((column) => column.id === activeColumnId) ?? null;
  const defaultColumnId =
    columns.find((column) => column.name.toLowerCase() === "to do")?.id ?? columns[0]?.id;

  const pointerSensor = useSensor(PointerSensor, POINTER_SENSOR_OPTIONS);
  const keyboardSensor = useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS);
  const sensors = React.useMemo(
    () => [pointerSensor, keyboardSensor],
    [pointerSensor, keyboardSensor],
  );

  const collisionDetection = React.useCallback<CollisionDetection>(
    (args) => {
      const activeData = args.active.data.current as DragData | undefined;
      const activeType = activeData?.type;
      const activeColumnId = activeData?.columnId;
      const droppableContainers = args.droppableContainers.filter((container) => {
        const data = container.data.current as DragData | undefined;
        if (activeType === "column") return data?.type === "column";
        if (data?.type !== "task" && data?.type !== "column-drop") return false;
        // Under an automatic sort the within-column order belongs to the sort,
        // so sibling cards in the dragged card's own column are not drop
        // targets; cards in other columns and column bodies still are.
        if (sortActive && data?.type === "task" && data?.columnId === activeColumnId) {
          return false;
        }
        return true;
      });

      if (activeType === "column") {
        return closestCenter({ ...args, droppableContainers });
      }

      const pointerCollisions = pointerWithin({
        ...args,
        droppableContainers,
      });
      const taskCollision = pointerCollisions.find(
        (collision) =>
          (collision.data?.droppableContainer.data.current as DragData | undefined)?.type ===
          "task",
      );
      if (taskCollision) return [taskCollision];
      if (pointerCollisions.length > 0) return pointerCollisions;
      return closestCorners({ ...args, droppableContainers });
    },
    [sortActive],
  );

  function openTask(taskId: string) {
    // A manual open never carries a comment target: the deep-link target is
    // consumed (or never existed), so no stale scroll/highlight can appear.
    clearCommentTarget();
    setSelectedTaskId(taskId);
    window.history.replaceState(null, "", `/boards/${board.id}?task=${taskId}`);
  }

  function handleSheetOpenChange(open: boolean) {
    if (open) return;
    setSelectedTaskId(null);
    clearCommentTarget();
    window.history.replaceState(null, "", `/boards/${board.id}`);
  }

  function changeView(next: ViewMode) {
    window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    window.dispatchEvent(new Event(VIEW_CHANGE_EVENT));
  }

  function toggleTaskSelection(taskId: string) {
    setSelectedTaskIds((current) => {
      const base = current.filter((id) => existingTaskIdSet.has(id));
      return base.includes(taskId) ? base.filter((id) => id !== taskId) : [...base, taskId];
    });
  }

  function setVisibleSelected(selected: boolean) {
    const visibleIds = visibleTasks.map((task) => task.id);
    if (selected) {
      setSelectedTaskIds((current) => {
        const next = current.filter((id) => existingTaskIdSet.has(id));
        for (const taskId of visibleIds) {
          if (!next.includes(taskId)) next.push(taskId);
        }
        return next;
      });
      return;
    }
    const visibleSet = new Set(visibleIds);
    setSelectedTaskIds((current) =>
      current.filter((taskId) => existingTaskIdSet.has(taskId) && !visibleSet.has(taskId)),
    );
  }

  function handleFiltersChange(next: TaskFilters) {
    const hidesTasks =
      filters.query !== next.query ||
      filters.due !== next.due ||
      filters.columnId !== next.columnId ||
      filters.blocked !== next.blocked ||
      filters.priorities.join("|") !== next.priorities.join("|") ||
      filters.labelIds.join("|") !== next.labelIds.join("|");
    if (hidesTasks) setSelectedTaskIds([]);
    setFilters(next);
  }

  function exitSelectionMode() {
    setSelectionMode(false);
    setSelectedTaskIds([]);
  }

  function handleTaskUpdated(updated: Task) {
    taskMutationVersionRef.current += 1;
    const existing = tasks.find((task) => task.id === updated.id);
    setTasks((current) =>
      current.map((task) => (task.id === updated.id ? { ...task, ...updated } : task)),
    );
    if (existing && existing.columnId !== updated.columnId) {
      void refreshBoards();
    }
  }

  function handleTaskCreated(task: Task) {
    taskMutationVersionRef.current += 1;
    setTasks((current) => [...current, task]);
    void refreshBoards();
  }

  function handleTaskDeletedFromSheet(taskId: string) {
    taskMutationVersionRef.current += 1;
    setTasks((current) => current.filter((task) => task.id !== taskId));
    setSelectedTaskId(null);
    window.history.replaceState(null, "", `/boards/${board.id}`);
    void refreshBoards();
  }

  function handleLabelCreated(label: Label) {
    setLabels((current) =>
      current.some((item) => item.id === label.id) ? current : [...current, label],
    );
  }

  async function duplicateTask(task: Task) {
    try {
      const { task: copy } = await api<{ task: Task }>(`/api/tasks/${task.id}/duplicate`, {
        method: "POST",
      });
      taskMutationVersionRef.current += 1;
      setTasks((current) => [...current, copy]);
      toast.success("Task duplicated", { description: copy.title });
      void refreshBoards();
    } catch (error) {
      toast.error("Could not duplicate task", {
        description: errorMessage(error),
      });
    }
  }

  async function moveTaskToBoard(task: Task, targetBoardId: string) {
    try {
      await api(`/api/tasks/${task.id}/move`, {
        method: "POST",
        body: JSON.stringify({ boardId: targetBoardId }),
      });
      taskMutationVersionRef.current += 1;
      setTasks((current) => current.filter((item) => item.id !== task.id));
      if (selectedTaskId === task.id) {
        setSelectedTaskId(null);
        window.history.replaceState(null, "", `/boards/${board.id}`);
      }
      const targetBoard = boards.find((item) => item.id === targetBoardId);
      toast.success("Task moved", {
        description: `Now in ${targetBoard?.name ?? "another space"}`,
      });
      void refreshBoards();
    } catch (error) {
      toast.error("Could not move task", {
        description: errorMessage(error),
      });
    }
  }

  async function moveSelectedTasksToBoard(targetBoardId: string) {
    if (selectedTasks.length === 0 || isBulkMoving) return;
    const taskIds = selectedTasks.map((task) => task.id);
    setIsBulkMoving(true);
    try {
      const { movedTaskIds } = await api<{ movedTaskIds: string[] }>("/api/tasks/move", {
        method: "POST",
        body: JSON.stringify({ taskIds, boardId: targetBoardId }),
      });
      taskMutationVersionRef.current += 1;
      const movedSet = new Set(movedTaskIds);
      setTasks((current) => current.filter((task) => !movedSet.has(task.id)));
      if (selectedTaskId && movedSet.has(selectedTaskId)) {
        setSelectedTaskId(null);
        window.history.replaceState(null, "", `/boards/${board.id}`);
      }
      exitSelectionMode();
      const targetBoard = boards.find((item) => item.id === targetBoardId);
      const count = movedTaskIds.length;
      toast.success(`${count} ${count === 1 ? "task" : "tasks"} moved`, {
        description: `Now in ${targetBoard?.name ?? "another space"}`,
      });
      void refreshBoards();
    } catch (error) {
      await reloadBoard().catch(() => undefined);
      toast.error(taskIds.length === 1 ? "Could not move task" : "Could not move tasks", {
        description: errorMessage(error),
      });
    } finally {
      setIsBulkMoving(false);
    }
  }

  async function deleteSelectedTasks() {
    const taskIds = selectedTasks.map((task) => task.id);
    if (taskIds.length === 0) {
      setBulkDeleteOpen(false);
      return;
    }
    setIsBulkDeleting(true);
    try {
      const { deletedTaskIds } = await api<{ deletedTaskIds: string[] }>("/api/tasks/delete", {
        method: "POST",
        body: JSON.stringify({ taskIds }),
      });
      taskMutationVersionRef.current += 1;
      const deletedSet = new Set(deletedTaskIds);
      setTasks((current) => current.filter((task) => !deletedSet.has(task.id)));
      if (selectedTaskId && deletedSet.has(selectedTaskId)) {
        setSelectedTaskId(null);
        window.history.replaceState(null, "", `/boards/${board.id}`);
      }
      setBulkDeleteOpen(false);
      exitSelectionMode();
      const count = deletedTaskIds.length;
      toast.success(`${count} ${count === 1 ? "task" : "tasks"} deleted`);
      void refreshBoards();
    } catch (error) {
      const reconciled = await reloadBoard().catch(() => null);
      if (reconciled && taskIds.every((id) => !reconciled.tasks.some((task) => task.id === id))) {
        setBulkDeleteOpen(false);
      }
      toast.error(taskIds.length === 1 ? "Could not delete task" : "Could not delete tasks", {
        description: errorMessage(error),
      });
    } finally {
      setIsBulkDeleting(false);
    }
  }

  async function deleteTaskFromCard() {
    if (!deleteTaskTarget) return;
    try {
      await api(`/api/tasks/${deleteTaskTarget.id}`, { method: "DELETE" });
      taskMutationVersionRef.current += 1;
      setTasks((current) => current.filter((task) => task.id !== deleteTaskTarget.id));
      setDeleteTaskTarget(null);
      toast.success("Task deleted");
      void refreshBoards();
    } catch (error) {
      toast.error("Could not delete task", {
        description: errorMessage(error),
      });
    }
  }

  async function createInlineTask(columnId: string, title: string): Promise<boolean> {
    try {
      const { task } = await api<{ task: Task }>(`/api/boards/${board.id}/tasks`, {
        method: "POST",
        body: JSON.stringify({ columnId, title }),
      });
      taskMutationVersionRef.current += 1;
      setTasks((current) => [...current, task]);
      void refreshBoards();
      return true;
    } catch (error) {
      toast.error("Could not add task", {
        description: errorMessage(error),
      });
      return false;
    }
  }

  async function commitTaskOrder(
    nextTasks: Task[],
    previousTasks: Task[],
    columnName?: string,
    messages?: { success?: string; error?: string },
  ): Promise<boolean> {
    const version = ++taskMutationVersionRef.current;
    queuedCommitsRef.current += 1;
    setIsReordering(true);

    const run = async (): Promise<boolean> => {
      try {
        const data = await api<{ tasks: Task[] }>(`/api/boards/${board.id}/tasks/reorder`, {
          method: "POST",
          body: JSON.stringify(buildTaskOrderPayload(nextTasks, columns)),
        });
        if (version === taskMutationVersionRef.current) {
          setTasks(data.tasks);
          if (messages?.success) {
            toast.success(messages.success);
          } else if (columnName) {
            toast.success(`Moved to ${columnName}`);
          }
        } else if (queuedCommitsRef.current <= 1) {
          // A newer mutation (for example a detail-sheet edit) landed while
          // this request was in flight and no newer reorder is queued to
          // settle the board: reconcile with the server's state instead of
          // applying a response that may not include it.
          await reloadBoard().catch(() => undefined);
        }
        void refreshBoards();
        return true;
      } catch (error) {
        if (version === taskMutationVersionRef.current) {
          setTasks(previousTasks);
          toast.error(messages?.error ?? "Could not save the new order", {
            description: errorMessage(error),
          });
        } else if (queuedCommitsRef.current <= 1) {
          await reloadBoard().catch(() => undefined);
        }
        return false;
      } finally {
        queuedCommitsRef.current -= 1;
        if (queuedCommitsRef.current === 0) {
          setIsReordering(false);
        }
      }
    };

    const tail = commitChainRef.current.then(run, run);
    commitChainRef.current = tail.then(
      () => undefined,
      () => undefined,
    );
    return tail;
  }

  async function moveSelectedTasksToColumn(columnId: string) {
    const target = columns.find((column) => column.id === columnId);
    if (!target || selectedTasks.length === 0) return;
    const selectedIds = selectedTasks.map((task) => task.id);
    const next = moveTasksToColumn(
      tasks,
      selectedIds,
      columnId,
      filters.sort,
      filters.sortDirection,
    );
    if (next === tasks) return;
    setTasks(next);
    const count = selectedIds.length;
    const saved = await commitTaskOrder(next, tasks, undefined, {
      success: `Moved ${count} ${count === 1 ? "task" : "tasks"} to ${target.name}`,
      error: "Could not move tasks",
    });
    if (saved) {
      exitSelectionMode();
    } else {
      await reloadBoard().catch(() => undefined);
    }
  }

  async function moveTask(taskId: string, columnId: string) {
    if (dragDisabled) return;
    const current = tasks.find((task) => task.id === taskId);
    const target = columns.find((column) => column.id === columnId);
    if (!current || !target || current.columnId === columnId) return;
    const next = sortActive
      ? moveTaskSortedIntoColumn(tasks, taskId, columnId, filters.sort, filters.sortDirection)
      : moveTaskToColumnEnd(tasks, taskId, columnId);
    setTasks(next);
    await commitTaskOrder(next, tasks, target.name);
  }

  async function commitColumnOrder(
    nextColumns: BoardColumnType[],
    previousColumns: BoardColumnType[],
  ) {
    setColumns(nextColumns);
    setIsReordering(true);
    try {
      const data = await api<{ columns: BoardColumnType[] }>(
        `/api/boards/${board.id}/columns/reorder`,
        {
          method: "POST",
          body: JSON.stringify({
            columnIds: nextColumns.map((column) => column.id),
          }),
        },
      );
      setColumns(data.columns);
    } catch (error) {
      setColumns(previousColumns);
      toast.error("Could not save column order", {
        description: errorMessage(error),
      });
    } finally {
      setIsReordering(false);
    }
  }

  function moveColumnByDirection(columnId: string, direction: -1 | 1) {
    if (dragDisabled) return;
    const index = columns.findIndex((column) => column.id === columnId);
    const target = columns[index + direction];
    if (!target) return;
    const next = moveColumn(columns, columnId, target.id);
    void commitColumnOrder(next, columns);
  }

  function handleColumnSaved(saved: BoardColumnType) {
    setColumns((current) => {
      const base = saved.isDone
        ? current.map((column) => (column.id === saved.id ? column : { ...column, isDone: false }))
        : current;
      const exists = base.some((column) => column.id === saved.id);
      const next = exists
        ? base.map((column) => (column.id === saved.id ? saved : column))
        : [...base, saved];
      return next.sort((a, b) => a.position - b.position);
    });
  }

  async function toggleColumnDone(column: BoardColumnType) {
    try {
      const { column: saved } = await api<{ column: BoardColumnType }>(
        `/api/columns/${column.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ isDone: !column.isDone }),
        },
      );
      handleColumnSaved(saved);
      toast.success(saved.isDone ? "Completion column updated" : "Completion status removed");
    } catch (error) {
      toast.error("Could not update column", {
        description: errorMessage(error),
      });
    }
  }

  async function reloadBoard() {
    const data = await api<{ board: BoardDetail }>(`/api/boards/${board.id}`);
    taskMutationVersionRef.current += 1;
    setBoard(data.board.board);
    setColumns(data.board.columns);
    setTasks(data.board.tasks);
    setLabels(data.board.labels);
    if (selectedTaskId && !data.board.tasks.some((task) => task.id === selectedTaskId)) {
      setSelectedTaskId(null);
    }
    return data.board;
  }

  async function deleteColumn() {
    if (!deleteColumnTarget) return;
    const target = columns.find((column) => column.id !== deleteColumnTarget.id);
    try {
      const result = await api<{ movedTasks: number; targetColumnId: string }>(
        `/api/columns/${deleteColumnTarget.id}`,
        { method: "DELETE" },
      );
      setDeleteColumnTarget(null);
      await reloadBoard();
      toast.success("Column deleted", {
        description:
          result.movedTasks > 0
            ? `${result.movedTasks} ${result.movedTasks === 1 ? "task was" : "tasks were"} moved to ${target?.name ?? "another column"}.`
            : undefined,
      });
      void refreshBoards();
    } catch (error) {
      toast.error("Could not delete column", {
        description: errorMessage(error),
      });
    }
  }

  async function deleteBoard() {
    try {
      await api(`/api/boards/${board.id}`, { method: "DELETE" });
      toast.success("Space deleted");
      setDeleteBoardOpen(false);
      navigate("/");
      void refreshBoards();
    } catch (error) {
      toast.error("Could not delete space", {
        description: errorMessage(error),
      });
    }
  }

  function handleDragStart(event: DragStartEvent) {
    const data = event.active.data.current as DragData | undefined;
    dragSnapshotRef.current = { tasks, columns };
    if (data?.type === "task") setActiveTaskId(data.taskId ?? null);
    if (data?.type === "column") setActiveColumnId(data.columnId ?? null);
  }

  function handleDragOver(event: DragOverEvent) {
    const activeData = event.active.data.current as DragData | undefined;
    const taskId = activeData?.taskId;
    if (activeData?.type !== "task" || !taskId) return;

    // Under an automatic sort the drop position is decided by the sort, not
    // the pointer, so the task order only changes on drop. Mutating the state
    // here makes dnd-kit flip between containers mid-drag and re-measure its
    // sortable contexts in a loop that crashes the app.
    if (sortActive) return;

    const overData = event.over?.data.current as DragData | undefined;
    const targetColumnId = overData?.columnId;
    const overType = overData?.type;
    const overTaskId = overData?.taskId;
    if (!targetColumnId) return;
    if (overType !== "task" && overType !== "column-drop") return;

    setTasks((currentTasks) => {
      const currentTask = currentTasks.find((task) => task.id === taskId);
      if (!currentTask) return currentTasks;

      if (currentTask.columnId === targetColumnId) {
        // Task-to-task moves in the same column are previewed by
        // SortableContext; only sync explicit drops on the column itself.
        return overType === "column-drop"
          ? moveTaskToColumnEnd(currentTasks, taskId, targetColumnId)
          : currentTasks;
      }

      if (overType === "task" && overTaskId) {
        return moveTaskOverTask(currentTasks, taskId, targetColumnId, overTaskId);
      }

      return moveTaskToColumnEnd(currentTasks, taskId, targetColumnId);
    });
  }

  function handleDragEnd(event: DragEndEvent) {
    const activeData = event.active.data.current as DragData | undefined;
    const snapshot = dragSnapshotRef.current;
    setActiveTaskId(null);
    setActiveColumnId(null);

    if (activeData?.type === "column" && activeData.columnId) {
      const overData = event.over?.data.current as DragData | undefined;
      if (
        overData?.type === "column" &&
        overData.columnId &&
        overData.columnId !== activeData.columnId
      ) {
        const next = moveColumn(columns, activeData.columnId, overData.columnId);
        void commitColumnOrder(next, columns);
      }
      dragSnapshotRef.current = null;
      return;
    }

    if (activeData?.type !== "task" || !activeData.taskId || !snapshot) {
      dragSnapshotRef.current = null;
      return;
    }

    const taskId = activeData.taskId;
    let nextTasks = tasks;

    if (event.over) {
      const overData = event.over.data.current as DragData | undefined;
      const targetColumnId = overData?.columnId;
      if (targetColumnId) {
        if (sortActive) {
          // The sort decides the landing slot: place the card from the drag
          // snapshot at exactly the position the active sort dictates,
          // regardless of the drop point.
          nextTasks = moveTaskSortedIntoColumn(
            snapshot.tasks,
            taskId,
            targetColumnId,
            filters.sort,
            filters.sortDirection,
          );
        } else if (overData?.type === "task" && overData.taskId) {
          // Mirror dnd-kit's array-move preview using the current order, so
          // the card lands exactly where the placeholder was shown.
          nextTasks = moveTaskOverTask(tasks, taskId, targetColumnId, overData.taskId);
        } else if (overData?.type === "column-drop") {
          nextTasks = moveTaskToColumnEnd(tasks, taskId, targetColumnId);
        }
      }
    }

    setTasks(nextTasks);
    dragSnapshotRef.current = null;

    const previousPayload = buildTaskOrderPayload(snapshot.tasks, columns);
    const nextPayload = buildTaskOrderPayload(nextTasks, columns);
    if (JSON.stringify(previousPayload) === JSON.stringify(nextPayload)) {
      return;
    }

    const previousTask = snapshot.tasks.find((task) => task.id === taskId);
    const nextTask = nextTasks.find((task) => task.id === taskId);
    const movedAcrossColumns =
      previousTask && nextTask && previousTask.columnId !== nextTask.columnId;
    const targetColumn = nextTask
      ? columns.find((column) => column.id === nextTask.columnId)
      : undefined;

    void commitTaskOrder(
      nextTasks,
      snapshot.tasks,
      movedAcrossColumns ? targetColumn?.name : undefined,
    );
  }

  function handleDragCancel() {
    const snapshot = dragSnapshotRef.current;
    if (snapshot) {
      taskMutationVersionRef.current += 1;
      setTasks(snapshot.tasks);
      setColumns(snapshot.columns);
    }
    dragSnapshotRef.current = null;
    setActiveTaskId(null);
    setActiveColumnId(null);
  }

  const deleteColumnTaskCount = deleteColumnTarget
    ? tasks.filter((task) => task.columnId === deleteColumnTarget.id).length
    : 0;
  const deleteColumnTargetColumn = deleteColumnTarget
    ? columns.find((column) => column.id !== deleteColumnTarget.id)
    : undefined;

  return (
    <PageSurface className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-border/60 bg-background/65 backdrop-blur">
        <div className="px-4 view-header-pad sm:px-6">
          <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
            <Link to="/" className="transition-colors hover:text-foreground">
              Workspace
            </Link>
            <ChevronRight className="size-3 opacity-50" />
            <span className="truncate">{board.name}</span>
          </div>

          <div className="mt-2 flex flex-wrap items-start gap-x-3 gap-y-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display truncate text-[24px] leading-tight font-semibold tracking-[-0.03em] sm:text-[27px]">
                  {board.name}
                </h1>
                {readOnly && (
                  <span className="rounded-full bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                    {readOnlyLabel(readOnlyReason ?? "archived")}
                  </span>
                )}
              </div>
              <SpaceDescription description={board.description} />
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-2xs text-muted-foreground">
                <span>
                  {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-1 w-16 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full bg-primary/60 transition-all"
                      style={{ width: `${completion}%` }}
                    />
                  </span>
                  {completion}% complete
                </span>
                {overdueCount > 0 && (
                  <span className="text-destructive">{overdueCount} overdue</span>
                )}
                {isReordering && (
                  <span className="flex items-center gap-1 text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    Saving order…
                  </span>
                )}
              </div>
            </div>

            <div className="ml-auto flex items-center gap-2">
              {view === "board" && boardHasOverflow && (
                <div
                  role="group"
                  aria-label="Scroll board"
                  className="hidden items-center rounded-lg border border-border/80 bg-card/50 p-0.5 sm:flex"
                >
                  <button
                    type="button"
                    onClick={() => scrollBoardByColumn(-1)}
                    disabled={!boardCanScrollLeft}
                    aria-label="Scroll board left"
                    title="Scroll left"
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                  >
                    <ChevronLeft className="size-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => scrollBoardByColumn(1)}
                    disabled={!boardCanScrollRight}
                    aria-label="Scroll board right"
                    title="Scroll right"
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                  >
                    <ChevronRight className="size-4" />
                  </button>
                </div>
              )}
              <div className="hidden items-center rounded-lg border border-border/80 bg-card/50 p-0.5 sm:flex">
                <button
                  type="button"
                  onClick={() => changeView("board")}
                  aria-pressed={view === "board"}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-2xs font-medium transition-colors",
                    view === "board"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <LayoutGrid className="size-3.5" />
                  Kanban
                </button>
                <button
                  type="button"
                  onClick={() => changeView("list")}
                  aria-pressed={view === "list"}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-2xs font-medium transition-colors",
                    view === "list"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <List className="size-3.5" />
                  List
                </button>
              </div>
              {!readOnly && (
                <>
                  {tasks.length > 0 && (
                    <Button
                      variant={selectionActive ? "secondary" : "outline"}
                      size="sm"
                      onClick={() =>
                        selectionActive ? exitSelectionMode() : setSelectionMode(true)
                      }
                      aria-pressed={selectionActive}
                      aria-label={selectionActive ? "Exit selection mode" : "Select tasks"}
                      disabled={isReordering || isBulkMoving || isBulkDeleting}
                      className="h-8"
                    >
                      <ListChecks className="size-3.5" />
                      <span className="hidden sm:inline">
                        {selectionActive ? "Done" : "Select"}
                      </span>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={() => {
                      setNewTaskColumnId(undefined);
                      setNewTaskOpen(true);
                    }}
                    title="New task (N)"
                    className="h-8"
                  >
                    <Plus className="size-3.5" />
                    <span className="hidden sm:inline">New task</span>
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Space actions"
                        className="text-muted-foreground"
                      >
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
                        <PencilLine />
                        Space settings
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => setDeleteBoardOpen(true)}
                      >
                        <Trash2 />
                        Delete space
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="px-4 pt-3 pb-3 sm:px-6">
          <FilterBar
            filters={filters}
            onChange={handleFiltersChange}
            columns={columns}
            labels={labels}
            visibleCount={filteredTasks.length}
            totalCount={tasks.length}
          />
        </div>

        {selectionActive && (
          <div className="border-t border-border/50 bg-muted/20 px-4 py-2 sm:px-6">
            <BulkActionBar
              selectedTasks={selectedTasks}
              visibleCount={visibleTasks.length}
              allVisibleSelected={allVisibleSelected}
              someVisibleSelected={someVisibleSelected}
              columns={columns}
              currentBoardId={board.id}
              busy={isReordering || isBulkMoving || isBulkDeleting}
              onSelectAllChange={setVisibleSelected}
              onMoveToColumn={(columnId) => void moveSelectedTasksToColumn(columnId)}
              onMoveToBoard={(targetBoardId) => void moveSelectedTasksToBoard(targetBoardId)}
              onDelete={() => setBulkDeleteOpen(true)}
              onClearSelection={() => setSelectedTaskIds([])}
            />
          </div>
        )}

        {view === "board" && filtersActive && (
          <div className="flex items-center gap-2 border-t border-border/50 bg-muted/25 px-4 py-1.5 text-2xs text-muted-foreground sm:px-6">
            <Info className="size-3" />
            Filters are active — reordering is paused.
            <button
              type="button"
              onClick={() => handleFiltersChange({ ...EMPTY_FILTERS })}
              className="font-medium text-primary hover:underline"
            >
              Clear filters
            </button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1">
        {view === "board" ? (
          <DndContext
            id="masar-board"
            sensors={readOnly || selectionActive ? NO_SENSORS : sensors}
            collisionDetection={collisionDetection}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
          >
            <div
              ref={boardScrollerRef}
              role="group"
              aria-label="Board columns"
              tabIndex={0}
              className={cn(
                "scrollbar-thin flex h-full snap-x snap-mandatory items-stretch gap-3 overflow-x-auto px-4 py-4 sm:snap-none sm:px-6",
                boardHasOverflow &&
                  (boardIsPanning ? "cursor-grabbing select-none" : "cursor-grab"),
              )}
            >
              <SortableContext items={columnSortableIds} strategy={horizontalListSortingStrategy}>
                {columns.map((column, index) => (
                  <BoardColumn
                    key={column.id}
                    column={column}
                    tasks={getFilteredColumnTasks(tasks, column.id, filters)}
                    totalTaskCount={getOrderedTasks(tasks, column.id).length}
                    columns={columns}
                    labels={labels}
                    filtersActive={filtersActive}
                    dragDisabled={dragDisabled}
                    readOnly={readOnly}
                    selectionMode={selectionActive}
                    selectedTaskIds={selectedTaskIdSet}
                    onToggleTaskSelection={toggleTaskSelection}
                    canMoveLeft={index > 0}
                    canMoveRight={index < columns.length - 1}
                    onOpenNewTask={(columnId) => {
                      setNewTaskColumnId(columnId);
                      setNewTaskOpen(true);
                    }}
                    onCreateInline={createInlineTask}
                    onEditColumn={(target) => {
                      setEditingColumn(target);
                      setColumnDialogOpen(true);
                    }}
                    onToggleDone={(target) => void toggleColumnDone(target)}
                    onMoveColumn={moveColumnByDirection}
                    onDeleteColumn={(target) => setDeleteColumnTarget(target)}
                    onClearFilters={() => handleFiltersChange({ ...EMPTY_FILTERS })}
                    taskHandlers={{
                      onOpenTask: openTask,
                      onDuplicateTask: (task) => void duplicateTask(task),
                      onMoveTask: (taskId, columnId) => void moveTask(taskId, columnId),
                      onMoveTaskToBoard: (task, boardId) => void moveTaskToBoard(task, boardId),
                      onDeleteTask: (task) => setDeleteTaskTarget(task),
                    }}
                  />
                ))}
              </SortableContext>

              {!readOnly && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingColumn(null);
                    setColumnDialogOpen(true);
                  }}
                  className="mt-0 flex h-10 w-[220px] shrink-0 items-center justify-center gap-2 self-start rounded-xl border border-dashed border-border/80 text-xs font-medium text-muted-foreground transition-colors hover:border-border hover:bg-card/50 hover:text-foreground"
                >
                  <Plus className="size-3.5" />
                  Add column
                </button>
              )}
            </div>

            <DragOverlay
              dropAnimation={{
                duration: 180,
                easing: "cubic-bezier(0.18, 0.67, 0.6, 1.1)",
              }}
            >
              {activeTask ? (
                <TaskDragOverlay
                  task={activeTask}
                  labels={labels}
                  column={columns.find((column) => column.id === activeTask.columnId)}
                />
              ) : activeColumn ? (
                <ColumnDragOverlay
                  column={activeColumn}
                  count={getOrderedTasks(tasks, activeColumn.id).length}
                />
              ) : null}
            </DragOverlay>
          </DndContext>
        ) : (
          <BoardListView
            tasks={filteredTasks}
            columns={columns}
            labels={labels}
            filtered={filtersActive}
            selectionMode={selectionActive}
            selectedTaskIds={selectedTaskIdSet}
            onToggleTaskSelection={toggleTaskSelection}
            onOpenTask={openTask}
            onClearFilters={() => handleFiltersChange({ ...EMPTY_FILTERS })}
          />
        )}
      </div>

      <NewTaskDialog
        open={newTaskOpen}
        onOpenChange={setNewTaskOpen}
        boardId={board.id}
        columns={columns}
        labels={labels}
        defaultColumnId={newTaskColumnId ?? defaultColumnId}
        onCreated={handleTaskCreated}
      />

      <ColumnFormDialog
        open={columnDialogOpen}
        onOpenChange={(open) => {
          setColumnDialogOpen(open);
          if (!open) setEditingColumn(null);
        }}
        boardId={board.id}
        column={editingColumn}
        onSaved={handleColumnSaved}
      />

      <BoardSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        board={board}
        onSaved={(saved) => {
          setBoard((current) => ({ ...current, ...saved }));
          void refreshBoards();
        }}
        onRequestDelete={() => {
          setSettingsOpen(false);
          setDeleteBoardOpen(true);
        }}
      />

      <TaskDetailSheet
        task={selectedTask}
        columns={columns}
        labels={labels}
        boardProjectId={board.projectId}
        open={Boolean(selectedTask)}
        readOnly={readOnly}
        readOnlyReason={readOnlyReason ?? "archived"}
        canComment={canComment}
        targetCommentId={targetCommentId}
        onOpenChange={handleSheetOpenChange}
        onTaskUpdated={handleTaskUpdated}
        onTaskDeleted={handleTaskDeletedFromSheet}
        onTaskDuplicated={handleTaskCreated}
        onLabelCreated={handleLabelCreated}
      />

      <ConfirmDialog
        open={Boolean(deleteTaskTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTaskTarget(null);
        }}
        title="Delete this task?"
        description={
          <>
            <span className="font-medium text-foreground">{deleteTaskTarget?.title}</span> and its
            subtasks and comments will be permanently removed.
          </>
        }
        confirmLabel="Delete task"
        onConfirm={deleteTaskFromCard}
      />

      <ConfirmDialog
        open={bulkDeleteOpen && selectedTasks.length > 0}
        onOpenChange={(open) => {
          if (!open && !isBulkDeleting) setBulkDeleteOpen(false);
        }}
        title={
          selectedTasks.length === 1 ? "Delete this task?" : `Delete ${selectedTasks.length} tasks?`
        }
        description={
          selectedTasks.length === 1 ? (
            <>
              <span className="font-medium text-foreground">{selectedTasks[0]?.title}</span> and its
              subtasks and comments will be permanently removed.
            </>
          ) : (
            <>
              The {selectedTasks.length} selected tasks and their subtasks and comments will be
              permanently removed.
            </>
          )
        }
        confirmLabel={selectedTasks.length === 1 ? "Delete task" : "Delete tasks"}
        onConfirm={deleteSelectedTasks}
      />

      <ConfirmDialog
        open={Boolean(deleteColumnTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteColumnTarget(null);
        }}
        title={`Delete ${deleteColumnTarget?.name ?? "column"}?`}
        description={
          <>
            {deleteColumnTaskCount > 0 ? (
              <>
                Its {deleteColumnTaskCount} {deleteColumnTaskCount === 1 ? "task" : "tasks"} will be
                moved to{" "}
                <span className="font-medium text-foreground">
                  {deleteColumnTargetColumn?.name ?? "another column"}
                </span>
                . Nothing will be deleted.
              </>
            ) : (
              "This empty column will be removed from the space."
            )}
          </>
        }
        confirmLabel="Delete column"
        onConfirm={deleteColumn}
      />

      <ConfirmDialog
        open={deleteBoardOpen}
        onOpenChange={setDeleteBoardOpen}
        title={`Delete ${board.name}?`}
        description={
          <>
            All {tasks.length} {tasks.length === 1 ? "task" : "tasks"} across {columns.length}{" "}
            {columns.length === 1 ? "column" : "columns"} will be permanently deleted. This cannot
            be undone.
          </>
        }
        confirmLabel="Delete space"
        onConfirm={deleteBoard}
      />
    </PageSurface>
  );
}

function TaskDragOverlay({
  task,
  labels,
  column,
}: {
  task: Task;
  labels: Label[];
  column?: BoardColumnType;
}) {
  const taskLabels = task.labelIds
    .map((id) => labels.find((label) => label.id === id))
    .filter((label): label is Label => Boolean(label))
    .slice(0, 3);
  return (
    <div className="w-[300px] rotate-[1.5deg] cursor-grabbing rounded-xl border border-border/80 bg-card p-3 shadow-float">
      {taskLabels.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1">
          {taskLabels.map((label) => (
            <LabelChip key={label.id} label={label} />
          ))}
        </div>
      )}
      <h3 className="text-body leading-[1.4] font-medium text-balance text-foreground">
        {task.title}
      </h3>
      <div className="mt-2.5 flex items-center gap-2">
        <PriorityBars priority={task.priority} />
        <SizeBadge size={task.complexity} />
        <DueDateChip task={task} columnDone={column?.isDone} />
      </div>
    </div>
  );
}

function ColumnDragOverlay({ column, count }: { column: BoardColumnType; count: number }) {
  return (
    <div
      data-column-drag-overlay=""
      className="w-[300px] rotate-[1deg] cursor-grabbing rounded-2xl border border-border/80 bg-muted/60 p-3 shadow-float backdrop-blur"
    >
      <div className="flex items-center gap-2">
        <span className="size-1.5 rounded-full bg-primary/60" />
        <span className="text-body font-semibold">{column.name}</span>
        <span className="rounded-full bg-foreground/5 px-1.5 py-px text-2xs tabular-nums text-muted-foreground">
          {count}
        </span>
      </div>
    </div>
  );
}
