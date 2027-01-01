import * as React from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Archive,
  ArchiveRestore,
  CalendarDays,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Keyboard,
  LayoutDashboard,
  LayoutGrid,
  Loader2,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  TriangleAlert,
  UserRound,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { MoveSpaceDialog } from "@/components/board/space-dialogs";
import { Logo } from "@/components/brand/logo";
import {
  SidebarContextMenuContent,
  SidebarDropdownMenuContent,
  type SidebarMenuAction,
} from "@/components/layout/sidebar-menu";
import { NotificationCenter } from "@/components/layout/notification-center";
import type { WorkspaceUser } from "@/components/layout/workspace-provider";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Kbd } from "@/components/shared/empty-state";
import { InlineRenameInput } from "@/components/shared/inline-rename-input";
import { UserAvatar } from "@/components/shared/user-avatar";
import { WorkspaceLabelsDialog } from "@/components/shared/workspace-labels-dialog";
import { useTheme, type Theme } from "@/components/theme-provider";
import { ThemeToggle } from "@/components/theme-toggle";
import { CreateProjectDialog, DeleteProjectDialog } from "@/components/project/project-dialogs";
import {
  CreateFolderDialog,
  DeleteFolderDialog,
  MoveFolderDialog,
} from "@/components/project/folder-dialogs";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, errorMessage } from "@/lib/client-api";
import { localAvatarUrl } from "@/lib/client-profile";
import {
  buildProjectHierarchy,
  comparePosition,
  folderAncestors,
  folderSubtreeIds,
  type FolderTreeNode,
  type ProjectHierarchy,
} from "@/lib/folder-tree";
import {
  useSidebarCollapsedFolders,
  useSidebarCollapsedProjects,
} from "@/lib/use-sidebar-navigation";
import { useSyncStatus } from "@/lib/use-sync-status";
import { useSharedProjects } from "@/lib/use-shared-projects";
import { canManageProject } from "@/lib/viewer-readonly";
import type { BoardSummary, FolderSummary, ProjectSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

interface SidebarContentProps {
  projects: ProjectSummary[];
  folders: FolderSummary[];
  boards: BoardSummary[];
  conflictCount: number;
  user: WorkspaceUser;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onOpenSearch: () => void;
  onCreateBoard: (projectId: string | null, folderId?: string | null) => void;
  onOpenShortcuts: () => void;
  onReorderProjects: (projectIds: string[]) => Promise<void>;
  onMoveBoards: (projectId: string, folderId: string | null, boardIds: string[]) => Promise<void>;
  onMoveFolder: (folderId: string, parentId: string | null, index: number) => Promise<void>;
  onRefresh: () => Promise<void> | void;
  onNavigate?: () => void;
  showClose?: boolean;
  onClose?: () => void;
  /**
   * Frameless desktop chrome: reserve a drag spacer at the top and align the
   * header's first row with the page content baseline.
   */
  flushTop?: boolean;
}

interface DragData {
  type: "project" | "folder" | "board" | "container";
  projectId?: string;
  /** Folder id for a folder row, or the container of a board/container. */
  folderId?: string | null;
  /** Parent folder of a folder row, or null for a root-level row. */
  parentId?: string | null;
}

// Module-level so the dnd-kit sensor instances stay stable across renders
// (fresh options objects recreate the sensors and re-run DndContext's effects).
const POINTER_SENSOR_OPTIONS = {
  activationConstraint: { distance: 5 },
  // Only a drag handle starts a drag, so clicking a board link navigates.
  bypassActivationConstraint: ({ event }: { event: Event }) =>
    event.target instanceof Element && Boolean(event.target.closest("[data-drag-handle]")),
};
const KEYBOARD_SENSOR_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates };

type RenameTargetType = "project" | "folder" | "space";

interface RenameTarget {
  type: RenameTargetType;
  id: string;
}

interface RenameControls {
  renaming: RenameTarget | null;
  startRename: (type: RenameTargetType, id: string) => void;
  commitRename: (type: RenameTargetType, id: string, name: string) => Promise<boolean>;
  cancelRename: (type: RenameTargetType, id: string) => void;
}

interface MoveDestination {
  projectId: string;
  folderId: string | null;
}

// When a menu closes to start a rename, focus must stay in the rename input
// instead of returning to the menu trigger.
function useRenameFocusGuard() {
  const renameRequestedRef = React.useRef(false);
  function handleCloseAutoFocus(event: Event) {
    if (!renameRequestedRef.current) return;
    renameRequestedRef.current = false;
    event.preventDefault();
  }
  return { renameRequestedRef, handleCloseAutoFocus };
}

// Chromium only maps Shift+F10 to a contextmenu event on Windows and Linux,
// and never for synthetic key events, so the shortcut is handled explicitly.
// preventDefault stops the native event from opening the menu a second time.
function handleItemKeyDown(event: React.KeyboardEvent<HTMLElement>, requestRename: () => void) {
  if (event.key === "F2") {
    event.preventDefault();
    requestRename();
    return;
  }
  if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
    event.preventDefault();
    const target = event.currentTarget;
    const rect = target.getBoundingClientRect();
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 8,
        clientY: rect.bottom,
      }),
    );
  }
}

export function SidebarContent({
  projects,
  folders,
  boards,
  conflictCount,
  user,
  collapsed = false,
  onToggleCollapse,
  onOpenSearch,
  onCreateBoard,
  onOpenShortcuts,
  onReorderProjects,
  onMoveBoards,
  onMoveFolder,
  onRefresh,
  onNavigate,
  showClose,
  onClose,
  flushTop = false,
}: SidebarContentProps) {
  const pathname = useLocation().pathname;
  const navigate = useNavigate();
  const { theme, setTheme } = useTheme();
  const sync = useSyncStatus();
  const { pendingProjects } = useSharedProjects();
  const dndId = React.useId();

  const [createProjectOpen, setCreateProjectOpen] = React.useState(false);
  const [deleteProject, setDeleteProject] = React.useState<ProjectSummary | null>(null);
  const [workspaceLabelsOpen, setWorkspaceLabelsOpen] = React.useState(false);
  const [collapsedProjects, setCollapsedProjects] = useSidebarCollapsedProjects();
  const [collapsedFolders, setCollapsedFolders] = useSidebarCollapsedFolders();
  const [createFolder, setCreateFolder] = React.useState<{
    projectId: string;
    parentId: string | null;
    parentName?: string;
  } | null>(null);
  const [deleteFolder, setDeleteFolder] = React.useState<FolderSummary | null>(null);
  const [moveFolder, setMoveFolder] = React.useState<FolderSummary | null>(null);
  const [moveSpace, setMoveSpace] = React.useState<BoardSummary | null>(null);
  const [deleteSpace, setDeleteSpace] = React.useState<BoardSummary | null>(null);
  const [renaming, setRenaming] = React.useState<RenameTarget | null>(null);

  const activeProjectId = React.useMemo(() => {
    if (pathname.startsWith("/projects/")) {
      return pathname.slice("/projects/".length);
    }
    if (pathname.startsWith("/boards/")) {
      const boardId = pathname.slice("/boards/".length);
      return boards.find((board) => board.id === boardId)?.projectId ?? null;
    }
    return null;
  }, [boards, pathname]);

  function toggleProject(projectId: string) {
    setCollapsedProjects((current) => {
      const next = new Set(current);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }

  function toggleFolder(folderId: string) {
    setCollapsedFolders((current) => {
      const next = new Set(current);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }

  function expandFolder(folderId: string) {
    setCollapsedFolders((current) => {
      if (!current.has(folderId)) return current;
      const next = new Set(current);
      next.delete(folderId);
      return next;
    });
  }

  function revealLocation({ projectId, folderId }: MoveDestination) {
    setCollapsedProjects((current) => {
      if (!current.has(projectId)) return current;
      const next = new Set(current);
      next.delete(projectId);
      return next;
    });
    if (!folderId) return;
    const chain = [...folderAncestors(folders, folderId).map((folder) => folder.id), folderId];
    setCollapsedFolders((current) => {
      if (chain.every((id) => !current.has(id))) return current;
      const next = new Set(current);
      for (const id of chain) next.delete(id);
      return next;
    });
  }

  const renameControls: RenameControls = {
    renaming,
    startRename: (type, id) => setRenaming({ type, id }),
    cancelRename: (type, id) =>
      setRenaming((current) => (current?.type === type && current.id === id ? null : current)),
    commitRename: async (type, id, name) => {
      try {
        if (type === "project") {
          await api(`/api/projects/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ name }),
          });
          toast.success("Project renamed");
        } else if (type === "folder") {
          await api(`/api/folders/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ name }),
          });
          toast.success("Folder renamed");
        } else {
          await api(`/api/boards/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ name }),
          });
          toast.success("Space renamed");
        }
        setRenaming((current) => (current?.type === type && current.id === id ? null : current));
        await onRefresh();
        return true;
      } catch (error) {
        const label = type === "project" ? "project" : type === "folder" ? "folder" : "space";
        toast.error(`Could not rename ${label}`, {
          description: errorMessage(error),
        });
        return false;
      }
    },
  };

  async function handleDeleteSpace(board: BoardSummary) {
    try {
      await api(`/api/boards/${board.id}`, { method: "DELETE" });
      setDeleteSpace(null);
      toast.success("Space deleted");
      if (pathname === `/boards/${board.id}`) {
        onNavigate?.();
        navigate("/");
      }
      await onRefresh();
    } catch (error) {
      toast.error("Could not delete space", {
        description: errorMessage(error),
      });
    }
  }

  function handleFolderDeleted(folder: FolderSummary) {
    const subtree = folderSubtreeIds(folders, folder.id);
    const activeBoardId = pathname.startsWith("/boards/")
      ? pathname.slice("/boards/".length)
      : null;
    const activeBoard = activeBoardId
      ? boards.find((board) => board.id === activeBoardId)
      : undefined;
    if (activeBoard?.folderId && subtree.has(activeBoard.folderId)) {
      onNavigate?.();
      navigate("/");
    }
    void onRefresh();
  }

  function handleLocationChanged(destination: MoveDestination) {
    revealLocation(destination);
    void onRefresh();
  }

  const active = React.useMemo(() => projects.filter((project) => !project.archived), [projects]);
  const archived = React.useMemo(() => projects.filter((project) => project.archived), [projects]);

  const allProjectsCollapsed =
    active.length > 0 && active.every((project) => collapsedProjects.has(project.id));

  function toggleAllProjects() {
    if (allProjectsCollapsed) {
      setCollapsedProjects(new Set());
      setCollapsedFolders(new Set());
    } else {
      setCollapsedProjects(new Set(active.map((project) => project.id)));
      setCollapsedFolders(new Set(folders.map((folder) => folder.id)));
    }
  }

  const hierarchies = React.useMemo(() => {
    const map = new Map<string, ReturnType<typeof buildProjectHierarchy>>();
    for (const project of projects) {
      map.set(project.id, buildProjectHierarchy(project.id, folders, boards));
    }
    return map;
  }, [boards, folders, projects]);

  const pointerSensor = useSensor(PointerSensor, POINTER_SENSOR_OPTIONS);
  const keyboardSensor = useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS);
  const sensors = React.useMemo(
    () => [pointerSensor, keyboardSensor],
    [pointerSensor, keyboardSensor],
  );

  const [activeType, setActiveType] = React.useState<DragData["type"] | null>(null);

  function handleDragStart(event: DragStartEvent) {
    const data = event.active.data.current as DragData | undefined;
    setActiveType(data?.type ?? null);
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveType(null);
    const { active: dragged, over } = event;
    if (!over) return;
    const data = dragged.data.current as DragData | undefined;
    if (!data) return;

    if (data.type === "project") {
      if (dragged.id === over.id) return;
      const ids = active.map((project) => project.id);
      const oldIndex = ids.indexOf(String(dragged.id));
      const newIndex = ids.indexOf(String(over.id));
      if (oldIndex === -1 || newIndex === -1) return;
      // Reorder affects only active projects; archived keep their positions
      // after them (the server stores the full order we send).
      const reordered = arrayMove(active, oldIndex, newIndex).map((p) => p.id);
      const fullOrder = [...reordered, ...archived.map((p) => p.id)];
      void onReorderProjects(fullOrder).catch((error) =>
        toast.error("Could not reorder projects", { description: errorMessage(error) }),
      );
      return;
    }

    const overData = over.data.current as DragData | undefined;
    const translated = dragged.rect.current.translated;
    const centerY = translated ? translated.top + translated.height / 2 : null;
    const afterRow = (ratio = 0.5) =>
      centerY !== null && centerY > over.rect.top + over.rect.height * ratio;
    const folderDropMode =
      centerY === null
        ? "inside"
        : centerY < over.rect.top + over.rect.height * 0.3
          ? "before"
          : centerY > over.rect.bottom - over.rect.height * 0.3
            ? "after"
            : "inside";

    if (data.type === "board") {
      const boardId = String(dragged.id);
      let destProjectId: string | undefined;
      let destFolderId: string | null = null;

      if (overData?.type === "board") {
        destProjectId = overData.projectId;
        destFolderId = overData.folderId ?? null;
      } else if (overData?.type === "folder") {
        destProjectId = overData.projectId;
        destFolderId =
          folderDropMode === "inside" ? (overData.folderId ?? null) : (overData.parentId ?? null);
      } else if (overData?.type === "container") {
        destProjectId = overData.projectId;
        destFolderId = overData.folderId ?? null;
      } else if (overData?.type === "project") {
        destProjectId = overData.projectId;
        destFolderId = null;
      }
      if (!destProjectId) return;

      const destBoards = boards
        .filter(
          (board) => board.projectId === destProjectId && (board.folderId ?? null) === destFolderId,
        )
        .sort(comparePosition)
        .map((board) => board.id);
      const sourceContainer = data.folderId ?? null;
      const sameContainer = data.projectId === destProjectId && sourceContainer === destFolderId;
      const overBoardId = overData?.type === "board" ? String(over.id) : null;

      let nextIds: string[];
      if (sameContainer && overBoardId) {
        const oldIndex = destBoards.indexOf(boardId);
        const overIndex = destBoards.indexOf(overBoardId);
        if (oldIndex === -1 || overIndex === -1 || oldIndex === overIndex) {
          return;
        }
        nextIds = arrayMove(destBoards, oldIndex, overIndex);
      } else {
        const without = destBoards.filter((id) => id !== boardId);
        let insertAt = without.length;
        if (overBoardId) {
          const overIndex = without.indexOf(overBoardId);
          if (overIndex !== -1) insertAt = overIndex + (afterRow() ? 1 : 0);
        }
        nextIds = [...without];
        nextIds.splice(Math.max(0, Math.min(insertAt, nextIds.length)), 0, boardId);
        if (sameContainer && nextIds.join() === destBoards.join()) return;
      }

      if (destFolderId) expandFolder(destFolderId);
      void onMoveBoards(destProjectId, destFolderId, nextIds).catch((error) =>
        toast.error("Could not move space", { description: errorMessage(error) }),
      );
      return;
    }

    if (data.type === "folder") {
      const folderId = data.folderId;
      const projectId = data.projectId;
      if (!folderId || !projectId) return;

      let parentId: string | null = null;
      let overRowId: string | null = null;
      let insertBefore = false;

      if (overData?.type === "folder") {
        if (!overData.folderId || overData.folderId === folderId) return;
        if (folderDropMode === "inside") {
          parentId = overData.folderId;
        } else {
          parentId = overData.parentId ?? null;
          overRowId = overData.folderId;
          insertBefore = folderDropMode === "before";
        }
      } else if (overData?.type === "container") {
        parentId = overData.folderId ?? null;
      } else if (overData?.type === "project") {
        parentId = null;
      } else if (overData?.type === "board") {
        // Dropping a folder onto a space targets that space's container.
        parentId = overData.folderId ?? null;
      } else {
        return;
      }

      if (parentId && folderSubtreeIds(folders, folderId).has(parentId)) {
        return;
      }

      const siblings = folders
        .filter(
          (folder) =>
            folder.projectId === projectId &&
            (folder.parentId ?? null) === parentId &&
            folder.id !== folderId,
        )
        .sort(comparePosition);
      let index = siblings.length;
      if (overRowId) {
        const overIndex = siblings.findIndex((folder) => folder.id === overRowId);
        if (overIndex !== -1) index = overIndex + (insertBefore ? 0 : 1);
      }

      const current = folders
        .filter(
          (folder) => folder.projectId === projectId && (folder.parentId ?? null) === parentId,
        )
        .sort(comparePosition)
        .map((folder) => folder.id);
      const next = siblings.map((folder) => folder.id);
      next.splice(Math.max(0, Math.min(index, next.length)), 0, folderId);
      if (next.join() === current.join()) return;

      if (parentId) expandFolder(parentId);
      void onMoveFolder(folderId, parentId, index).catch((error) =>
        toast.error("Could not move folder", {
          description: errorMessage(error),
        }),
      );
    }
  }

  const syncLabel =
    sync?.phase === "syncing"
      ? "Syncing…"
      : sync?.phase === "error"
        ? "Sync needs attention"
        : sync?.phase === "subscription_required"
          ? "Subscription required"
          : sync?.phase === "idle"
            ? "Cloud sync enabled"
            : "Sign in to enable sync";

  function openAccount() {
    onNavigate?.();
    navigate("/account");
  }

  async function handleArchive(project: ProjectSummary) {
    try {
      await api(`/api/projects/${project.id}/archive`, { method: "POST" });
      await onRefresh();
    } catch (error) {
      toast.error("Could not archive project", { description: errorMessage(error) });
    }
  }

  async function handleRestore(project: ProjectSummary) {
    try {
      await api(`/api/projects/${project.id}/restore`, { method: "POST" });
      await onRefresh();
    } catch (error) {
      toast.error("Could not restore project", { description: errorMessage(error) });
    }
  }

  const refresh = () => void onRefresh();

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      {flushTop && (
        <div
          aria-hidden="true"
          className="desktop-drag-band w-full shrink-0 select-none"
          style={
            {
              WebkitAppRegion: "drag",
            } as React.CSSProperties
          }
        />
      )}
      <div
        className={cn(
          "flex",
          collapsed
            ? cn("flex-col items-center gap-2 px-2 pb-1", flushTop ? "pt-0" : "pt-4")
            : cn("flex-row items-center justify-between pb-4 px-4", flushTop ? "pt-0" : "pt-5"),
        )}
      >
        <Logo compact={collapsed} showTagline={!collapsed} />
        {showClose ? (
          <div className="flex items-center gap-1">
            <ThemeToggle showTooltip={false} />
            <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close navigation">
              <X className="size-4" />
            </Button>
          </div>
        ) : (
          onToggleCollapse && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={onToggleCollapse}
                  aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                  aria-controls="workspace-sidebar"
                  aria-expanded={!collapsed}
                >
                  {collapsed ? (
                    <PanelLeftOpen className="size-4" />
                  ) : (
                    <PanelLeftClose className="size-4" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">
                {collapsed ? "Expand sidebar" : "Collapse sidebar"}
              </TooltipContent>
            </Tooltip>
          )
        )}
      </div>

      <div className={cn(collapsed ? "px-3 pb-1" : "px-3 pb-3")}>
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onOpenSearch}
                aria-label="Search"
                className="mx-auto flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
              >
                <Search className="size-4 opacity-70" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Search (⌘K)</TooltipContent>
          </Tooltip>
        ) : (
          <button
            type="button"
            onClick={onOpenSearch}
            className="group flex h-9 w-full items-center gap-2 rounded-lg border border-sidebar-border bg-background/50 px-2.5 text-body text-muted-foreground shadow-[0_1px_0_oklch(1_0_0/0.4)_inset] transition-colors hover:border-sidebar-border/80 hover:bg-background/80 hover:text-foreground"
          >
            <Search className="size-3.5 opacity-70" />
            <span>Search</span>
            <span className="ml-auto flex items-center gap-0.5">
              <Kbd className="h-[18px] min-w-[18px] border-sidebar-border bg-sidebar text-2xs">
                ⌘
              </Kbd>
              <Kbd className="h-[18px] min-w-[18px] border-sidebar-border bg-sidebar text-2xs">
                K
              </Kbd>
            </span>
          </button>
        )}
      </div>

      <nav className={cn("px-3 space-y-1", collapsed ? "py-1" : "")} aria-label="Workspace">
        <SidebarLink
          href="/"
          icon={LayoutDashboard}
          active={pathname === "/"}
          label="Overview"
          collapsed={collapsed}
          onClick={onNavigate}
        />
        <SidebarLink
          href="/calendar"
          icon={CalendarDays}
          active={pathname === "/calendar"}
          label="Calendar"
          collapsed={collapsed}
          onClick={onNavigate}
        />
        {conflictCount > 0 && (
          <SidebarLink
            href="/conflicts"
            icon={TriangleAlert}
            active={pathname === "/conflicts"}
            label="Sync conflicts"
            badge={conflictCount}
            collapsed={collapsed}
            onClick={onNavigate}
          />
        )}
      </nav>

      <div className={cn("flex min-h-0 flex-1 flex-col", !collapsed && "mt-5")}>
        <div
          className={cn(
            "flex items-center",
            collapsed ? "justify-center" : "justify-between px-5 pb-1.5",
          )}
        >
          {!collapsed && (
            <span className="text-2xs font-semibold tracking-[0.14em] text-muted-foreground uppercase">
              Projects
            </span>
          )}
          <div className="flex items-center gap-0.5">
            {!collapsed && active.length > 0 && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={toggleAllProjects}
                    className="grid size-6 place-items-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
                    aria-label={allProjectsCollapsed ? "Expand all" : "Collapse all"}
                  >
                    {allProjectsCollapsed ? (
                      <ChevronsUpDown className="size-3.5" />
                    ) : (
                      <ChevronsDownUp className="size-3.5" />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">
                  {allProjectsCollapsed ? "Expand all" : "Collapse all"}
                </TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setCreateProjectOpen(true)}
                  className={cn(
                    "grid place-items-center text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground",
                    collapsed ? "size-8 rounded-lg" : "size-6 rounded",
                  )}
                  aria-label="Create project"
                >
                  <FolderPlus className={collapsed ? "size-4" : "size-3.5"} />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">New project</TooltipContent>
            </Tooltip>
          </div>
        </div>

        <div
          className={cn(
            "scrollbar-thin min-h-0 flex-1 overflow-y-auto pb-3",
            collapsed ? "px-2" : "px-3",
          )}
        >
          {collapsed ? (
            active.length > 0 && (
              <ul className="space-y-1">
                {active.map((project) => (
                  <CompactProjectLink
                    key={project.id}
                    project={project}
                    active={activeProjectId === project.id}
                    onNavigate={onNavigate}
                  />
                ))}
              </ul>
            )
          ) : active.length === 0 && archived.length === 0 ? (
            <div className="mx-2 rounded-lg border border-dashed border-sidebar-border px-3 py-4 text-center">
              <p className="text-xs leading-relaxed text-muted-foreground">No projects yet.</p>
              <button
                type="button"
                onClick={() => setCreateProjectOpen(true)}
                className="mt-1.5 text-xs font-medium text-primary hover:underline"
              >
                Create your first project
              </button>
            </div>
          ) : (
            <DndContext
              id={dndId}
              sensors={sensors}
              collisionDetection={pointerWithin}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              onDragCancel={() => setActiveType(null)}
            >
              <SortableContext
                items={active.map((project) => project.id)}
                strategy={verticalListSortingStrategy}
              >
                <ul className="space-y-1.5">
                  {active.map((project) => (
                    <SortableProjectGroup
                      key={project.id}
                      project={project}
                      hierarchy={hierarchies.get(project.id) ?? EMPTY_HIERARCHY}
                      pathname={pathname}
                      expanded={!collapsedProjects.has(project.id)}
                      draggingBoard={activeType === "board"}
                      draggingFolder={activeType === "folder"}
                      collapsedFolders={collapsedFolders}
                      onNavigate={onNavigate}
                      onToggleExpanded={() => toggleProject(project.id)}
                      onToggleFolder={toggleFolder}
                      onCreateBoard={(folderId) => onCreateBoard(project.id, folderId)}
                      onCreateFolder={(parentId, parentName) =>
                        setCreateFolder({
                          projectId: project.id,
                          parentId,
                          parentName,
                        })
                      }
                      renameControls={renameControls}
                      onMoveFolder={setMoveFolder}
                      onDeleteFolder={setDeleteFolder}
                      onMoveSpace={setMoveSpace}
                      onDeleteSpace={setDeleteSpace}
                      onOpenProject={() => {
                        onNavigate?.();
                        navigate(`/projects/${project.id}`);
                      }}
                      onArchive={() => void handleArchive(project)}
                    />
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
          )}

          {!collapsed && pendingProjects.length > 0 && (
            <ul className="mt-2 space-y-1" aria-label="Synchronising shared projects">
              {pendingProjects.map((pending) => (
                <li key={pending.projectId}>
                  <button
                    type="button"
                    onClick={() => {
                      onNavigate?.();
                      navigate(`/projects/${pending.projectId}`);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-sidebar-accent/60"
                  >
                    <span className="grid size-5 shrink-0 place-items-center rounded-md bg-sidebar-accent text-sidebar-foreground">
                      <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">{pending.name}</span>
                      <span className="block truncate text-2xs text-muted-foreground">
                        Synchronising…
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {!collapsed && archived.length > 0 && (
            <ArchivedSection
              projects={archived}
              onOpen={(project) => {
                onNavigate?.();
                navigate(`/projects/${project.id}`);
              }}
              onRestore={(project) => void handleRestore(project)}
              onDelete={(project) => setDeleteProject(project)}
            />
          )}
        </div>
      </div>

      <div
        className={cn(
          "mt-auto border-t border-sidebar-border/80 py-3",
          collapsed ? "px-2" : "px-3",
        )}
      >
        <NotificationCenter collapsed={collapsed} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                "flex w-full items-center gap-2 rounded-lg text-left transition-colors hover:bg-sidebar-accent/60",
                collapsed ? "justify-center px-0 py-2" : "px-2 py-1.5",
              )}
              aria-label={collapsed ? `Settings menu for ${user.name}` : "Settings menu"}
              title={collapsed ? `${user.name} — ${syncLabel}` : undefined}
            >
              <span className="relative inline-flex shrink-0">
                <UserAvatar
                  name={user.name}
                  userId={user.id}
                  imageUrl={localAvatarUrl(user.imageUrl)}
                  className={collapsed ? "size-9" : "size-7"}
                  fallbackClassName={collapsed ? "text-2xs" : "text-2xs"}
                />
                {collapsed && sync?.phase === "error" && (
                  <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full bg-warning ring-2 ring-sidebar" />
                )}
              </span>
              {!collapsed && (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate text-xs font-medium">
                      <span className="truncate">{user.name}</span>
                      {sync?.phase === "error" && (
                        <TriangleAlert
                          className="size-3.5 shrink-0 text-warning"
                          aria-label="Sync needs attention"
                        />
                      )}
                    </p>
                  </div>
                  <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
                </>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side={collapsed ? "right" : "top"}
            align={collapsed ? "end" : "start"}
            className="w-[248px]"
          >
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Palette />
                Appearance
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={theme}
                  onValueChange={(value) => setTheme(value as Theme)}
                >
                  <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onSelect={onOpenShortcuts}>
              <Keyboard />
              Keyboard shortcuts
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setWorkspaceLabelsOpen(true)}>
              <Tag />
              Workspace labels
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={openAccount}>
              <UserRound />
              Settings
            </DropdownMenuItem>
            {sync?.lastSyncedAt && (
              <DropdownMenuLabel className="text-2xs font-normal text-muted-foreground">
                Last synced{" "}
                {new Date(sync.lastSyncedAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </DropdownMenuLabel>
            )}
            {sync && sync.rejectedChanges > 0 && (
              <DropdownMenuLabel className="text-2xs font-normal text-warning">
                {sync.rejectedChanges === 1
                  ? "1 change couldn't sync — your access to a shared project changed."
                  : `${sync.rejectedChanges} changes couldn't sync — your access to a shared project changed.`}
              </DropdownMenuLabel>
            )}
            {sync && sync.phase !== "disconnected" && sync.phase !== "subscription_required" && (
              <DropdownMenuItem
                onSelect={() => void window.masarDesktop?.syncNow()}
                disabled={sync.phase === "syncing"}
                className={sync.phase === "error" ? "text-warning" : undefined}
              >
                <RefreshCw className={cn("size-3.5", sync.phase === "syncing" && "animate-spin")} />
                {sync.phase === "error" ? "Retry sync" : "Sync now"}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        onDone={refresh}
      />
      <WorkspaceLabelsDialog open={workspaceLabelsOpen} onOpenChange={setWorkspaceLabelsOpen} />
      <DeleteProjectDialog
        project={deleteProject}
        open={deleteProject !== null}
        onOpenChange={(open) => !open && setDeleteProject(null)}
        onDeleted={refresh}
      />
      {createFolder && (
        <CreateFolderDialog
          open
          projectId={createFolder.projectId}
          parentId={createFolder.parentId}
          parentName={createFolder.parentName}
          onOpenChange={(open) => !open && setCreateFolder(null)}
          onDone={refresh}
        />
      )}
      <MoveFolderDialog
        folder={moveFolder}
        folders={folders}
        open={moveFolder !== null}
        onOpenChange={(open) => !open && setMoveFolder(null)}
        onMoved={handleLocationChanged}
      />
      <MoveSpaceDialog
        board={moveSpace}
        open={moveSpace !== null}
        onOpenChange={(open) => !open && setMoveSpace(null)}
        onMoved={handleLocationChanged}
      />
      <DeleteFolderDialog
        folder={deleteFolder}
        folders={folders}
        boards={boards}
        open={deleteFolder !== null}
        onOpenChange={(open) => !open && setDeleteFolder(null)}
        onDeleted={handleFolderDeleted}
      />
      <ConfirmDialog
        open={deleteSpace !== null}
        onOpenChange={(open) => !open && setDeleteSpace(null)}
        title={`Delete ${deleteSpace?.name ?? "space"}?`}
        description={
          deleteSpace?.type === "kanban" ? (
            <>
              All {deleteSpace.taskCount} {deleteSpace.taskCount === 1 ? "task" : "tasks"} across{" "}
              {deleteSpace.columnCount} {deleteSpace.columnCount === 1 ? "column" : "columns"} will
              be permanently deleted. This cannot be undone.
            </>
          ) : (
            "This space and its contents will be permanently deleted. This cannot be undone."
          )
        }
        confirmLabel="Delete space"
        onConfirm={() => (deleteSpace ? handleDeleteSpace(deleteSpace) : undefined)}
      />
    </div>
  );
}

const BOARD_TYPE_ICON = {
  kanban: LayoutGrid,
  whiteboard: PenLine,
  note: FileText,
} as const;

const EMPTY_HIERARCHY: ProjectHierarchy = { folders: [], boards: [] };

function countSpaces(node: FolderTreeNode): number {
  return node.boards.length + node.folders.reduce((total, child) => total + countSpaces(child), 0);
}

function SortableProjectGroup({
  project,
  hierarchy,
  pathname,
  expanded,
  draggingBoard,
  draggingFolder,
  collapsedFolders,
  renameControls,
  onNavigate,
  onToggleExpanded,
  onToggleFolder,
  onCreateBoard,
  onCreateFolder,
  onMoveFolder,
  onDeleteFolder,
  onMoveSpace,
  onDeleteSpace,
  onOpenProject,
  onArchive,
}: {
  project: ProjectSummary;
  hierarchy: ProjectHierarchy;
  pathname: string;
  expanded: boolean;
  draggingBoard: boolean;
  draggingFolder: boolean;
  collapsedFolders: Set<string>;
  renameControls: RenameControls;
  onNavigate?: () => void;
  onToggleExpanded: () => void;
  onToggleFolder: (folderId: string) => void;
  onCreateBoard: (folderId?: string | null) => void;
  onCreateFolder: (parentId: string | null, parentName?: string) => void;
  onMoveFolder: (folder: FolderSummary) => void;
  onDeleteFolder: (folder: FolderSummary) => void;
  onMoveSpace: (board: BoardSummary) => void;
  onDeleteSpace: (board: BoardSummary) => void;
  onOpenProject: () => void;
  onArchive: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: project.id, data: { type: "project" } satisfies DragData });

  // A droppable for the project's root contents so a space or folder can be
  // dropped onto a collapsed or empty project.
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `project-drop:${project.id}`,
    data: {
      type: "container",
      projectId: project.id,
      folderId: null,
    } satisfies DragData,
  });

  const labelRef = React.useRef<HTMLButtonElement>(null);
  const wasRenamingRef = React.useRef(false);
  const { renameRequestedRef, handleCloseAutoFocus } = useRenameFocusGuard();
  const renaming =
    renameControls.renaming?.type === "project" && renameControls.renaming.id === project.id;

  // Viewers cannot create content in the project; only the owner may manage
  // it (rename, archive). The cached membership role is missing for unshared
  // local projects, which the workspace user owns by definition — but only
  // once the shared-project store has settled. An unresolved role never
  // implicitly grants owner permissions. The API still enforces every rule
  // server-side.
  const { roles, sharedProjectIds, loaded } = useSharedProjects();
  const role = roles.get(project.id);
  const viewerRole = role === "viewer";
  const canManage = canManageProject(
    role ?? null,
    loaded && (role !== undefined || !sharedProjectIds.has(project.id)),
  );

  React.useEffect(() => {
    if (wasRenamingRef.current && !renaming) labelRef.current?.focus();
    wasRenamingRef.current = renaming;
  }, [renaming]);

  function requestRename() {
    if (!canManage) return;
    renameRequestedRef.current = true;
    renameControls.startRename("project", project.id);
  }

  const actions: SidebarMenuAction[] = [
    {
      key: "open",
      label: "Open project",
      icon: ExternalLink,
      onSelect: onOpenProject,
    },
    ...(viewerRole
      ? []
      : [
          {
            key: "new-space",
            label: "New space",
            icon: Plus,
            onSelect: () => onCreateBoard(null),
          },
          {
            key: "new-folder",
            label: "New folder",
            icon: FolderPlus,
            onSelect: () => onCreateFolder(null),
          },
        ]),
    ...(canManage
      ? [
          {
            key: "rename",
            label: "Rename",
            icon: Pencil,
            separatorBefore: true,
            onSelect: requestRename,
          },
          {
            key: "archive",
            label: "Archive",
            icon: Archive,
            onSelect: onArchive,
          },
        ]
      : []),
  ];

  const projectActive = pathname === `/projects/${project.id}`;
  const dragging = draggingBoard || draggingFolder;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-project-id={project.id}
      className={cn("group/project", isDragging && "relative z-20 opacity-60")}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild disabled={renaming}>
          <div
            className={cn(
              "flex h-8 items-center gap-1 rounded-lg pr-1 text-body transition-colors",
              projectActive
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-sidebar-foreground/90 hover:bg-sidebar-accent/50",
              isOver && dragging && "ring-2 ring-primary/60",
            )}
          >
            <button
              type="button"
              onClick={onToggleExpanded}
              className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:text-sidebar-foreground"
              aria-label={expanded ? "Collapse project" : "Expand project"}
              aria-expanded={expanded}
            >
              <ChevronRight
                className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
              />
            </button>
            {renaming ? (
              <div className="flex h-full min-w-0 flex-1 items-center gap-1.5">
                <InlineRenameInput
                  initialValue={project.name}
                  ariaLabel={`Rename ${project.name}`}
                  className="font-medium"
                  onCommit={(name) => renameControls.commitRename("project", project.id, name)}
                  onCancel={() => renameControls.cancelRename("project", project.id)}
                />
              </div>
            ) : (
              <button
                ref={labelRef}
                type="button"
                onClick={onOpenProject}
                onKeyDown={(event) => handleItemKeyDown(event, requestRename)}
                aria-current={projectActive ? "page" : undefined}
                aria-keyshortcuts="F2 Shift+F10"
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-lg text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="truncate">{project.name}</span>
                {project.boardCount > 0 && (
                  <span className="ml-auto text-2xs tabular-nums text-muted-foreground">
                    {project.boardCount}
                  </span>
                )}
              </button>
            )}
            {!viewerRole && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground/50 transition-colors group-hover/project:text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:text-sidebar-foreground"
                    aria-label={`Add to ${project.name}`}
                    title="Add a space or folder"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-[170px]">
                  <DropdownMenuItem onSelect={() => onCreateBoard(null)}>
                    <Plus />
                    New space
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onCreateFolder(null)}>
                    <FolderPlus />
                    New folder
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:text-sidebar-foreground sm:text-muted-foreground/0 sm:group-hover/project:text-muted-foreground sm:group-focus-within/project:text-muted-foreground"
                  aria-label={`More actions for ${project.name}`}
                >
                  <MoreHorizontal className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <SidebarDropdownMenuContent
                actions={actions}
                align="start"
                onCloseAutoFocus={handleCloseAutoFocus}
              />
            </DropdownMenu>
            <button
              ref={setActivatorNodeRef}
              type="button"
              data-drag-handle=""
              className="grid size-6 shrink-0 cursor-grab touch-none place-items-center rounded text-muted-foreground/0 transition-colors group-hover/project:text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground active:cursor-grabbing"
              aria-label={`Reorder project ${project.name}`}
              {...attributes}
              {...listeners}
            >
              <GripVertical className="size-3.5" />
            </button>
          </div>
        </ContextMenuTrigger>
        <SidebarContextMenuContent actions={actions} onCloseAutoFocus={handleCloseAutoFocus} />
      </ContextMenu>

      {expanded && (
        <div
          ref={setDropRef}
          className={cn(
            "mt-0.5 ml-5 min-h-[2px] rounded-md transition-colors",
            isOver && dragging && "bg-sidebar-accent/30",
          )}
        >
          <SortableContext
            items={hierarchy.folders.map((node) => node.folder.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="space-y-0.5">
              {hierarchy.folders.map((node) => (
                <SortableFolderNode
                  key={node.folder.id}
                  node={node}
                  projectId={project.id}
                  pathname={pathname}
                  expanded={!collapsedFolders.has(node.folder.id)}
                  dragging={dragging}
                  collapsedFolders={collapsedFolders}
                  renameControls={renameControls}
                  onNavigate={onNavigate}
                  onToggleFolder={onToggleFolder}
                  onCreateBoard={onCreateBoard}
                  onCreateFolder={onCreateFolder}
                  onMoveFolder={onMoveFolder}
                  onDeleteFolder={onDeleteFolder}
                  onMoveSpace={onMoveSpace}
                  onDeleteSpace={onDeleteSpace}
                />
              ))}
            </ul>
          </SortableContext>

          <SortableContext
            items={hierarchy.boards.map((board) => board.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="space-y-0.5">
              {hierarchy.boards.map((board) => (
                <SortableBoardLink
                  key={board.id}
                  board={board}
                  active={pathname === `/boards/${board.id}`}
                  renameControls={renameControls}
                  onNavigate={onNavigate}
                  onMove={() => onMoveSpace(board)}
                  onDelete={() => onDeleteSpace(board)}
                />
              ))}
            </ul>
          </SortableContext>
        </div>
      )}
    </li>
  );
}

function SortableFolderNode({
  node,
  projectId,
  pathname,
  expanded,
  dragging,
  collapsedFolders,
  renameControls,
  onNavigate,
  onToggleFolder,
  onCreateBoard,
  onCreateFolder,
  onMoveFolder,
  onDeleteFolder,
  onMoveSpace,
  onDeleteSpace,
}: {
  node: FolderTreeNode;
  projectId: string;
  pathname: string;
  expanded: boolean;
  dragging: boolean;
  collapsedFolders: Set<string>;
  renameControls: RenameControls;
  onNavigate?: () => void;
  onToggleFolder: (folderId: string) => void;
  onCreateBoard: (folderId?: string | null) => void;
  onCreateFolder: (parentId: string | null, parentName?: string) => void;
  onMoveFolder: (folder: FolderSummary) => void;
  onDeleteFolder: (folder: FolderSummary) => void;
  onMoveSpace: (board: BoardSummary) => void;
  onDeleteSpace: (board: BoardSummary) => void;
}) {
  const folder = node.folder;
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: folder.id,
    data: {
      type: "folder",
      projectId,
      folderId: folder.id,
      parentId: folder.parentId,
    } satisfies DragData,
  });
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `folder-drop:${folder.id}`,
    data: {
      type: "container",
      projectId,
      folderId: folder.id,
    } satisfies DragData,
  });

  const labelRef = React.useRef<HTMLButtonElement>(null);
  const wasRenamingRef = React.useRef(false);
  const { renameRequestedRef, handleCloseAutoFocus } = useRenameFocusGuard();
  const renaming =
    renameControls.renaming?.type === "folder" && renameControls.renaming.id === folder.id;

  React.useEffect(() => {
    if (wasRenamingRef.current && !renaming) labelRef.current?.focus();
    wasRenamingRef.current = renaming;
  }, [renaming]);

  function requestRename() {
    renameRequestedRef.current = true;
    renameControls.startRename("folder", folder.id);
  }

  const { roles } = useSharedProjects();
  const viewerRole = roles.get(projectId) === "viewer";

  const actions: SidebarMenuAction[] = [
    ...(viewerRole
      ? []
      : [
          {
            key: "new-space",
            label: "New space",
            icon: Plus,
            onSelect: () => onCreateBoard(folder.id),
          },
          {
            key: "new-subfolder",
            label: "New subfolder",
            icon: FolderPlus,
            onSelect: () => onCreateFolder(folder.id, folder.name),
          },
        ]),
    {
      key: "rename",
      label: "Rename",
      icon: Pencil,
      separatorBefore: true,
      onSelect: requestRename,
    },
    {
      key: "move",
      label: "Move to",
      icon: FolderInput,
      onSelect: () => onMoveFolder(folder),
    },
    {
      key: "delete",
      label: "Delete folder",
      icon: Trash2,
      variant: "destructive",
      separatorBefore: true,
      onSelect: () => onDeleteFolder(folder),
    },
  ];

  const Icon = expanded ? FolderOpen : Folder;
  const spaceCount = countSpaces(node);

  return (
    <li className="group/folder" data-folder-id={folder.id}>
      <ContextMenu>
        <ContextMenuTrigger asChild disabled={renaming}>
          <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
            className={cn(
              "flex h-8 items-center gap-1 rounded-lg pr-1 text-body transition-colors",
              pathname === `/projects/${projectId}` && "text-sidebar-foreground/80",
              isOver && dragging && "ring-2 ring-primary/40",
              isDragging && "relative z-20 opacity-60",
              "text-sidebar-foreground/80 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
            )}
          >
            <button
              type="button"
              onClick={() => onToggleFolder(folder.id)}
              className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:text-sidebar-foreground"
              aria-label={expanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
              aria-expanded={expanded}
            >
              <ChevronRight
                className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
              />
            </button>
            {renaming ? (
              <div className="flex h-full min-w-0 flex-1 items-center gap-1.5">
                <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                <InlineRenameInput
                  initialValue={folder.name}
                  ariaLabel={`Rename ${folder.name}`}
                  onCommit={(name) => renameControls.commitRename("folder", folder.id, name)}
                  onCancel={() => renameControls.cancelRename("folder", folder.id)}
                />
              </div>
            ) : (
              <button
                ref={labelRef}
                type="button"
                onClick={() => onToggleFolder(folder.id)}
                onKeyDown={(event) => handleItemKeyDown(event, requestRename)}
                aria-keyshortcuts="F2 Shift+F10"
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{folder.name}</span>
                {spaceCount > 0 && (
                  <span className="ml-auto text-2xs tabular-nums text-muted-foreground">
                    {spaceCount}
                  </span>
                )}
              </button>
            )}
            {!viewerRole && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground/50 transition-colors group-hover/folder:text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:text-sidebar-foreground"
                    aria-label={`Add to ${folder.name}`}
                    title="Add a space or folder"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-[170px]">
                  <DropdownMenuItem onSelect={() => onCreateBoard(folder.id)}>
                    <Plus />
                    New space
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onCreateFolder(folder.id, folder.name)}>
                    <FolderPlus />
                    New subfolder
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:text-sidebar-foreground sm:text-muted-foreground/0 sm:group-hover/folder:text-muted-foreground sm:group-focus-within/folder:text-muted-foreground"
                  aria-label={`More actions for ${folder.name}`}
                >
                  <MoreHorizontal className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <SidebarDropdownMenuContent
                actions={actions}
                align="start"
                onCloseAutoFocus={handleCloseAutoFocus}
              />
            </DropdownMenu>
            <button
              ref={setActivatorNodeRef}
              type="button"
              data-drag-handle=""
              className="grid size-6 shrink-0 cursor-grab touch-none place-items-center rounded text-muted-foreground/0 transition-colors group-hover/folder:text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing"
              aria-label={`Move folder ${folder.name}`}
              title="Drag to reorder or move into another folder"
              {...attributes}
              {...listeners}
            >
              <GripVertical className="size-3.5" />
            </button>
          </div>
        </ContextMenuTrigger>
        <SidebarContextMenuContent actions={actions} onCloseAutoFocus={handleCloseAutoFocus} />
      </ContextMenu>

      {expanded && (
        <div
          ref={setDropRef}
          className={cn(
            "ml-3 rounded-md border-l border-sidebar-border/60 pl-1.5 transition-colors",
            isOver && dragging && "bg-sidebar-accent/30",
          )}
        >
          <SortableContext
            items={node.folders.map((child) => child.folder.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="space-y-0.5">
              {node.folders.map((child) => (
                <SortableFolderNode
                  key={child.folder.id}
                  node={child}
                  projectId={projectId}
                  pathname={pathname}
                  expanded={!collapsedFolders.has(child.folder.id)}
                  dragging={dragging}
                  collapsedFolders={collapsedFolders}
                  renameControls={renameControls}
                  onNavigate={onNavigate}
                  onToggleFolder={onToggleFolder}
                  onCreateBoard={onCreateBoard}
                  onCreateFolder={onCreateFolder}
                  onMoveFolder={onMoveFolder}
                  onDeleteFolder={onDeleteFolder}
                  onMoveSpace={onMoveSpace}
                  onDeleteSpace={onDeleteSpace}
                />
              ))}
            </ul>
          </SortableContext>

          <SortableContext
            items={node.boards.map((board) => board.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="space-y-0.5">
              {node.boards.map((board) => (
                <SortableBoardLink
                  key={board.id}
                  board={board}
                  active={pathname === `/boards/${board.id}`}
                  renameControls={renameControls}
                  onNavigate={onNavigate}
                  onMove={() => onMoveSpace(board)}
                  onDelete={() => onDeleteSpace(board)}
                />
              ))}
            </ul>
          </SortableContext>
        </div>
      )}
    </li>
  );
}

function ArchivedSection({
  projects,
  onOpen,
  onRestore,
  onDelete,
}: {
  projects: ProjectSummary[];
  onOpen: (project: ProjectSummary) => void;
  onRestore: (project: ProjectSummary) => void;
  onDelete: (project: ProjectSummary) => void;
}) {
  const [open, setOpen] = React.useState(false);
  // Restore and delete are owner-only for shared projects (matching the
  // server-side gate); unshared projects have no cached role and belong to
  // the workspace user — granted only once the store has settled.
  const { roles, sharedProjectIds, loaded } = useSharedProjects();
  const canManage = (project: ProjectSummary) => {
    const role = roles.get(project.id);
    return canManageProject(
      role ?? null,
      loaded && (role !== undefined || !sharedProjectIds.has(project.id)),
    );
  };
  return (
    <div className="mt-3 border-t border-sidebar-border/60 pt-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex h-7 w-full items-center gap-1.5 rounded-lg px-2 text-2xs font-medium tracking-wide text-muted-foreground uppercase transition-colors hover:text-sidebar-foreground"
        aria-expanded={open}
      >
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
        Archived
        <span className="tabular-nums">({projects.length})</span>
      </button>
      {open && (
        <ul className="mt-0.5 space-y-0.5">
          {projects.map((project) => {
            const actions: SidebarMenuAction[] = [
              {
                key: "open",
                label: "Open project",
                icon: ExternalLink,
                onSelect: () => onOpen(project),
              },
              ...(canManage(project)
                ? [
                    {
                      key: "restore",
                      label: "Restore",
                      icon: ArchiveRestore,
                      separatorBefore: true,
                      onSelect: () => onRestore(project),
                    },
                    {
                      key: "delete",
                      label: "Delete project",
                      icon: Trash2,
                      variant: "destructive" as const,
                      separatorBefore: true,
                      onSelect: () => onDelete(project),
                    },
                  ]
                : []),
            ];
            return (
              <ContextMenu key={project.id}>
                <ContextMenuTrigger asChild>
                  <li
                    data-project-id={project.id}
                    className="group/archived flex h-8 items-center gap-1 rounded-lg px-2 text-body text-muted-foreground"
                  >
                    <Archive className="size-3.5 shrink-0 opacity-50" />
                    <button
                      type="button"
                      onClick={() => onOpen(project)}
                      className="min-w-0 flex-1 truncate text-left hover:text-sidebar-foreground hover:underline"
                    >
                      {project.name}
                    </button>
                    <div className="ml-auto flex items-center gap-0.5">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => onRestore(project)}
                            className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
                            aria-label={`Restore ${project.name}`}
                          >
                            <ArchiveRestore className="size-3.5" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="right">Restore</TooltipContent>
                      </Tooltip>
                      <button
                        type="button"
                        onClick={() => onDelete(project)}
                        className="grid size-6 place-items-center rounded text-muted-foreground/0 transition-colors group-hover/archived:text-muted-foreground hover:bg-sidebar-accent hover:text-destructive"
                        aria-label={`Delete ${project.name}`}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </li>
                </ContextMenuTrigger>
                <SidebarContextMenuContent actions={actions} />
              </ContextMenu>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function CompactProjectLink({
  project,
  active,
  onNavigate,
}: {
  project: ProjectSummary;
  active: boolean;
  onNavigate?: () => void;
}) {
  const initial = (project.name.trim()[0] ?? "•").toUpperCase();
  return (
    <li>
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to={`/projects/${project.id}`}
            onClick={onNavigate}
            aria-label={project.name}
            className={cn(
              "mx-auto grid size-9 place-items-center rounded-lg text-2xs font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "bg-sidebar-accent/35 text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
            )}
          >
            {initial}
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">
          {project.name}
          <span className="ml-1 text-background/60">
            {project.boardCount} {project.boardCount === 1 ? "space" : "spaces"}
          </span>
        </TooltipContent>
      </Tooltip>
    </li>
  );
}

function SortableBoardLink({
  board,
  active,
  renameControls,
  onNavigate,
  onMove,
  onDelete,
}: {
  board: BoardSummary;
  active: boolean;
  renameControls: RenameControls;
  onNavigate?: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  const navigate = useNavigate();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: board.id,
    data: {
      type: "board",
      projectId: board.projectId ?? undefined,
      folderId: board.folderId,
    } satisfies DragData,
  });
  const labelRef = React.useRef<HTMLAnchorElement>(null);
  const wasRenamingRef = React.useRef(false);
  const { renameRequestedRef, handleCloseAutoFocus } = useRenameFocusGuard();
  const renaming =
    renameControls.renaming?.type === "space" && renameControls.renaming.id === board.id;
  const handlePointerDown = listeners?.onPointerDown as
    React.PointerEventHandler<HTMLElement> | undefined;

  React.useEffect(() => {
    if (wasRenamingRef.current && !renaming) labelRef.current?.focus();
    wasRenamingRef.current = renaming;
  }, [renaming]);

  function openBoard() {
    onNavigate?.();
    navigate(`/boards/${board.id}`);
  }

  function requestRename() {
    renameRequestedRef.current = true;
    renameControls.startRename("space", board.id);
  }

  const actions: SidebarMenuAction[] = [
    {
      key: "open",
      label: "Open",
      icon: ExternalLink,
      onSelect: openBoard,
    },
    {
      key: "rename",
      label: "Rename",
      icon: Pencil,
      separatorBefore: true,
      onSelect: requestRename,
    },
    {
      key: "move",
      label: "Move to",
      icon: FolderInput,
      onSelect: onMove,
    },
    {
      key: "delete",
      label: "Delete space",
      icon: Trash2,
      variant: "destructive",
      separatorBefore: true,
      onSelect: onDelete,
    },
  ];

  const TypeIcon = BOARD_TYPE_ICON[board.type] ?? LayoutGrid;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-board-id={board.id}
      className={cn("group/board", isDragging && "relative z-20 opacity-60")}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild disabled={renaming}>
          <div
            className={cn(
              "flex h-8 items-center gap-1 rounded-lg pr-1 text-body transition-colors",
              active
                ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
            )}
          >
            {renaming ? (
              <div className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg px-2">
                <TypeIcon
                  className={cn("size-3.5 shrink-0", active ? "opacity-100" : "opacity-80")}
                />
                <InlineRenameInput
                  initialValue={board.name}
                  ariaLabel={`Rename ${board.name}`}
                  onCommit={(name) => renameControls.commitRename("space", board.id, name)}
                  onCancel={() => renameControls.cancelRename("space", board.id)}
                />
              </div>
            ) : (
              <Link
                ref={labelRef}
                to={`/boards/${board.id}`}
                onClick={onNavigate}
                onPointerDown={handlePointerDown}
                onKeyDown={(event) => handleItemKeyDown(event, requestRename)}
                draggable={false}
                aria-current={active ? "page" : undefined}
                aria-keyshortcuts="F2 Shift+F10"
                className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <TypeIcon
                  className={cn("size-3.5 shrink-0", active ? "opacity-100" : "opacity-80")}
                />
                <span className="truncate">{board.name}</span>
                {board.type === "kanban" && board.taskCount > 0 && (
                  <span
                    className={cn(
                      "ml-auto text-2xs tabular-nums",
                      active ? "text-sidebar-accent-foreground/80" : "text-muted-foreground",
                    )}
                  >
                    {board.taskCount}
                  </span>
                )}
              </Link>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:text-sidebar-foreground sm:text-muted-foreground/0 sm:group-hover/board:text-muted-foreground sm:group-focus-within/board:text-muted-foreground"
                  aria-label={`More actions for ${board.name}`}
                >
                  <MoreHorizontal className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <SidebarDropdownMenuContent
                actions={actions}
                align="start"
                onCloseAutoFocus={handleCloseAutoFocus}
              />
            </DropdownMenu>
            <button
              ref={setActivatorNodeRef}
              type="button"
              data-drag-handle=""
              className="grid size-6 shrink-0 cursor-grab touch-none place-items-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing sm:text-muted-foreground/0 sm:group-hover/board:text-muted-foreground sm:group-focus-within/board:text-muted-foreground"
              aria-label={`Reorder space ${board.name}`}
              title="Drag to reorder or move between projects"
              {...attributes}
              {...listeners}
            >
              <GripVertical className="size-3.5" />
            </button>
          </div>
        </ContextMenuTrigger>
        <SidebarContextMenuContent actions={actions} onCloseAutoFocus={handleCloseAutoFocus} />
      </ContextMenu>
    </li>
  );
}

function SidebarLink({
  href,
  icon: Icon,
  active,
  label,
  badge,
  collapsed,
  onClick,
}: {
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  label: string;
  badge?: number;
  collapsed: boolean;
  onClick?: () => void;
}) {
  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to={href}
            onClick={onClick}
            aria-label={badge ? `${label} (${badge})` : label}
            className={cn(
              "relative mx-auto flex size-9 items-center justify-center rounded-lg transition-colors",
              active
                ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
            )}
          >
            <Icon className="size-4 opacity-80" />
            {badge ? (
              <span className="absolute -top-0.5 -right-0.5 grid min-w-3.5 place-items-center rounded-full bg-warning px-1 text-2xs font-semibold tabular-nums text-background ring-2 ring-sidebar">
                {badge}
              </span>
            ) : null}
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">{badge ? `${label} (${badge})` : label}</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Link
      to={href}
      onClick={onClick}
      className={cn(
        "flex h-8 items-center gap-2.5 rounded-lg px-2 text-body transition-colors",
        active
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
          : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
      )}
    >
      <Icon className="size-4 opacity-70" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge ? (
        <span className="ml-auto rounded-full bg-warning/10 px-1.5 py-px text-2xs font-semibold tabular-nums text-warning">
          {badge}
        </span>
      ) : null}
    </Link>
  );
}
