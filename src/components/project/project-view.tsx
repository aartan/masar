import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Archive,
  ArchiveRestore,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { CreateBoardDialog } from "@/components/board/create-board-dialog";
import { PageSurface } from "@/components/layout/page-surface";
import { CollaboratorsDialog } from "@/components/project/collaborators-dialog";
import { RenameProjectDialog } from "@/components/project/project-dialogs";
import {
  CreateFolderDialog,
  DeleteFolderDialog,
  FolderSettingsDialog,
} from "@/components/project/folder-dialogs";
import {
  BoardCard,
  FolderSection,
  IconTile,
  ProjectRootRow,
  SpaceGrid,
  StatTile,
  TreeChildren,
} from "@/components/project/project-overview-parts";
import {
  FOLDER_TONE,
  SPACE_TYPE_META,
  collectFolderIds,
  plural,
  spaceMeta,
} from "@/components/project/project-overview-meta";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api, errorMessage } from "@/lib/client-api";
import { formatDateTime, formatDueDate, todayIso } from "@/lib/dates";
import { buildProjectHierarchy } from "@/lib/folder-tree";
import type { FolderSummary, ProjectDetail } from "@/lib/types";
import { useCollapsedFolders } from "@/lib/use-collapsed-folders";
import { useSharedProjects } from "@/lib/use-shared-projects";
import { canManageProject } from "@/lib/viewer-readonly";
import { cn } from "@/lib/utils";

export function ProjectView({
  initialData,
  onChanged,
}: {
  initialData: ProjectDetail;
  onChanged?: () => void;
}) {
  const navigate = useNavigate();
  const {
    enabled: collaborationEnabled,
    sharedProjectIds,
    collaboratorProjectIds,
    roles,
    loaded,
  } = useSharedProjects();
  const isShared = sharedProjectIds.has(initialData.project.id);
  const hasCollaborators = collaboratorProjectIds.has(initialData.project.id);
  const role = roles.get(initialData.project.id);
  const isViewer = role === "viewer";
  // Project management (settings, archive, delete, collaborators) is
  // owner-only for shared projects per the premium API contract. Unshared
  // local projects are always owned by the workspace user — but only once
  // the shared-project store has settled; an unresolved store never
  // implicitly grants owner permissions.
  const roleResolved = loaded && (role !== undefined || !isShared);
  const canManage = canManageProject(role ?? null, roleResolved);
  const [collaboratorsOpen, setCollaboratorsOpen] = React.useState(false);
  const [createBoard, setCreateBoard] = React.useState<{
    open: boolean;
    folderId: string | null;
  }>({ open: false, folderId: null });
  // Kept mounted (open flag) so Radix can finish its close cleanup; unmounting
  // a dialog opened from a dropdown item left the page non-interactive.
  const [createFolderIn, setCreateFolderIn] = React.useState<{
    open: boolean;
    parentId: string | null;
    parentName?: string;
  }>({ open: false, parentId: null });
  const [folderSettings, setFolderSettings] = React.useState<FolderSummary | null>(null);
  const [deleteFolder, setDeleteFolder] = React.useState<FolderSummary | null>(null);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const project = initialData.project;
  const boards = initialData.boards;
  const folders = initialData.folders;
  const totals = initialData.totals;
  const hierarchy = React.useMemo(
    () => buildProjectHierarchy(project.id, folders, boards),
    [boards, folders, project.id],
  );
  const allFolderIds = React.useMemo(
    () => collectFolderIds(hierarchy.folders),
    [hierarchy.folders],
  );
  const collapse = useCollapsedFolders(project.id);
  const allCollapsed = allFolderIds.length > 0 && allFolderIds.every(collapse.isCollapsed);
  const completion = totals.tasks > 0 ? Math.round((totals.done / totals.tasks) * 100) : 0;
  const spaceTotal = project.kanbanCount + project.whiteboardCount + project.noteCount;
  const projectBoardCount = boards.filter((board) => board.projectId === project.id).length;
  const today = todayIso();

  function openCreateFolder(parentId: string | null, parentName?: string) {
    setCreateFolderIn({ open: true, parentId, parentName });
  }

  async function handleArchiveToggle() {
    try {
      await api(`/api/projects/${project.id}/${project.archived ? "restore" : "archive"}`, {
        method: "POST",
      });
      onChanged?.();
      toast.success(project.archived ? "Project restored" : "Project archived");
    } catch (error) {
      toast.error("Could not update project", { description: errorMessage(error) });
    }
  }

  const isEmpty = hierarchy.folders.length === 0 && hierarchy.boards.length === 0;

  return (
    <PageSurface scroll>
      <div className="page-pad mx-auto w-full max-w-[1220px]">
        <header className="animate-rise">
          <p className="text-[11px] font-semibold tracking-[0.14em] text-muted-foreground uppercase">
            Project
          </p>
          <div className="mt-1 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="font-display text-2xl font-semibold">{project.name}</h1>
                {hasCollaborators && (
                  <Badge variant="muted" aria-label="Shared project">
                    <Users className="size-3" />
                    Shared
                  </Badge>
                )}
                {project.archived && (
                  <Badge variant="muted">
                    <Archive className="size-3" />
                    Archived
                  </Badge>
                )}
              </div>
              <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
                {project.description || "No description yet."}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {collaborationEnabled && (canManage || isShared) && (
                <Button variant="outline" size="sm" onClick={() => setCollaboratorsOpen(true)}>
                  <Users className="size-4" />
                  Collaborators
                </Button>
              )}
              {canManage && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="icon-sm" aria-label="Project actions">
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-[190px]">
                    {!project.archived && (
                      <>
                        <DropdownMenuItem onClick={() => setSettingsOpen(true)}>
                          <Pencil />
                          Project settings
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    <DropdownMenuItem onClick={handleArchiveToggle}>
                      {project.archived ? <ArchiveRestore /> : <Archive />}
                      {project.archived ? "Restore project" : "Archive project"}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {project.archived ? (
                canManage ? (
                  <Button variant="outline" size="sm" onClick={handleArchiveToggle}>
                    <ArchiveRestore className="size-4" />
                    Restore
                  </Button>
                ) : null
              ) : isViewer ? null : (
                <div className="flex items-center">
                  <Button
                    size="sm"
                    className="rounded-r-none"
                    onClick={() => setCreateBoard({ open: true, folderId: null })}
                  >
                    <Plus className="size-4" />
                    New space
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="sm"
                        className="rounded-l-none border-l border-primary-foreground/20 px-2"
                        aria-label="More create options"
                      >
                        <ChevronDown className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-[190px]">
                      <DropdownMenuItem
                        onClick={() => setCreateBoard({ open: true, folderId: null })}
                      >
                        <Plus />
                        New space
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => openCreateFolder(null)}>
                        <FolderPlus />
                        New folder
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              )}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile
              label="Spaces"
              value={spaceTotal}
              hint={
                <span className="flex items-center gap-2.5">
                  {(
                    [
                      ["kanban", project.kanbanCount],
                      ["whiteboard", project.whiteboardCount],
                      ["note", project.noteCount],
                    ] as const
                  ).map(([type, count]) => {
                    const Icon = SPACE_TYPE_META[type].icon;
                    return (
                      <span
                        key={type}
                        className="inline-flex items-center gap-1"
                        title={`${count} ${SPACE_TYPE_META[type].label}`}
                      >
                        <Icon className="size-3" aria-hidden />
                        {count}
                        <span className="sr-only">{SPACE_TYPE_META[type].label}</span>
                      </span>
                    );
                  })}
                </span>
              }
            />
            <StatTile
              label="Progress"
              value={`${completion}%`}
              hint={`${totals.done}/${plural(totals.tasks, "task")} done`}
            >
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${completion}%` }}
                />
              </div>
            </StatTile>
            <StatTile label="Total effort" value={totals.totalEffort} hint="Across all tasks" />
            <StatTile
              label="Overdue"
              value={totals.overdue}
              hint={totals.overdue > 0 ? "Need attention" : "All on track"}
              tone={totals.overdue > 0 ? "destructive" : undefined}
            />
          </div>
        </header>

        <section className="mt-8" aria-labelledby="project-contents-heading">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="project-contents-heading" className="text-[14px] font-semibold">
                Contents
              </h2>
            </div>
            {allFolderIds.length > 0 && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  allCollapsed ? collapse.expandAll() : collapse.collapseAll(allFolderIds)
                }
              >
                {allCollapsed ? (
                  <ChevronsUpDown className="size-3.5" />
                ) : (
                  <ChevronsDownUp className="size-3.5" />
                )}
                {allCollapsed ? "Expand all" : "Collapse all"}
              </Button>
            )}
          </div>

          <Card className="p-2 sm:p-2.5">
            <ProjectRootRow
              name={project.name}
              folderCount={allFolderIds.length}
              spaceCount={projectBoardCount}
              archived={project.archived}
              onCreateSpace={() => setCreateBoard({ open: true, folderId: null })}
              onCreateFolder={() => openCreateFolder(null)}
            />
            <TreeChildren>
              {hierarchy.folders.length > 0 && (
                <div className="space-y-1">
                  {hierarchy.folders.map((node) => (
                    <FolderSection
                      key={node.folder.id}
                      node={node}
                      archived={project.archived}
                      isCollapsed={collapse.isCollapsed}
                      onToggle={collapse.toggle}
                      onOpenBoard={(boardId) => navigate(`/boards/${boardId}`)}
                      onCreateSpace={(folderId) => setCreateBoard({ open: true, folderId })}
                      onCreateFolder={openCreateFolder}
                      onSettings={setFolderSettings}
                      onDelete={setDeleteFolder}
                    />
                  ))}
                </div>
              )}

              {hierarchy.boards.length > 0 && (
                <div className={cn(hierarchy.folders.length > 0 && "pt-1")}>
                  <SpaceGrid>
                    {hierarchy.boards.map((board) => (
                      <BoardCard
                        key={board.id}
                        board={board}
                        onOpen={() => navigate(`/boards/${board.id}`)}
                      />
                    ))}
                  </SpaceGrid>
                </div>
              )}

              {isEmpty && (
                <div className="flex flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-border py-12 text-center">
                  <div className="flex items-center gap-2">
                    {Object.values(SPACE_TYPE_META).map((meta) => (
                      <IconTile key={meta.label} icon={meta.icon} tone={meta.tone} />
                    ))}
                  </div>
                  <div className="px-4">
                    <p className="text-[14px] font-medium">No spaces in this project yet</p>
                    <p className="mt-1 text-[12.5px] text-muted-foreground">
                      Add a Kanban space, a whiteboard or a note, or organise them in folders.
                    </p>
                  </div>
                  {!project.archived && !isViewer && (
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => setCreateBoard({ open: true, folderId: null })}
                      >
                        <Plus className="size-4" />
                        New space
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => openCreateFolder(null)}>
                        <FolderPlus className="size-4" />
                        New folder
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </TreeChildren>
          </Card>
        </section>

        <div className="mt-8 grid gap-5 lg:grid-cols-2">
          <Card className="animate-rise overflow-hidden">
            <PanelHeader
              icon={<CalendarDays className="size-4" />}
              title="Upcoming"
              description="Open tasks with due dates in this project."
              count={initialData.upcoming.length}
            />
            <div className="p-2">
              {initialData.upcoming.length === 0 ? (
                <p className="py-8 text-center text-[12px] text-muted-foreground">
                  Nothing due soon.
                </p>
              ) : (
                <ul>
                  {initialData.upcoming.map((task) => {
                    const overdue = Boolean(task.dueDate && task.dueDate < today);
                    return (
                      <li key={task.id}>
                        <Link
                          to={`/boards/${task.boardId}?task=${task.id}`}
                          className="flex items-center gap-3 rounded-lg px-3 py-2 outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12.5px] font-medium">
                              {task.title}
                            </span>
                            <span className="block truncate text-[11px] text-muted-foreground">
                              {task.boardName} / {task.columnName}
                            </span>
                          </span>
                          <span
                            className={cn(
                              "shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums",
                              overdue
                                ? "bg-destructive/10 text-destructive"
                                : "bg-muted text-muted-foreground",
                            )}
                            title={task.dueDate ?? undefined}
                          >
                            {formatDueDate(task.dueDate)}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Card>

          <Card className="animate-rise overflow-hidden">
            <PanelHeader
              icon={<CheckCircle2 className="size-4" />}
              title="Recent activity"
              description="Task, whiteboard, and note updates in this project."
            />
            <div className="p-2">
              {initialData.activity.length === 0 ? (
                <p className="py-8 text-center text-[12px] text-muted-foreground">
                  No activity yet.
                </p>
              ) : (
                <ul>
                  {initialData.activity.slice(0, 6).map((item) => {
                    const meta = spaceMeta(item.boardType);
                    return (
                      <li key={item.id}>
                        <Link
                          to={
                            item.kind === "task"
                              ? `/boards/${item.boardId}?task=${item.id.slice("task:".length)}`
                              : `/boards/${item.boardId}`
                          }
                          className="flex items-center gap-3 rounded-lg px-3 py-2 outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <IconTile icon={meta.icon} tone={meta.tone} size="sm" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12.5px] font-medium">
                              {item.title}
                            </span>
                            <span className="block truncate text-[11px] text-muted-foreground">
                              {item.boardName}
                              {item.detail ? ` · ${item.detail}` : ""}
                            </span>
                          </span>
                          <span className="hidden shrink-0 text-[10.5px] text-muted-foreground sm:block">
                            {formatDateTime(item.timestamp)}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Card>
        </div>
      </div>

      <CreateBoardDialog
        open={createBoard.open}
        projectId={project.id}
        folderId={createBoard.folderId}
        onOpenChange={(open) => setCreateBoard((state) => ({ ...state, open }))}
        onCreated={() => onChanged?.()}
      />
      <CreateFolderDialog
        open={createFolderIn.open}
        projectId={project.id}
        parentId={createFolderIn.parentId}
        parentName={createFolderIn.parentName}
        onOpenChange={(open) => setCreateFolderIn((state) => ({ ...state, open }))}
        onDone={() => onChanged?.()}
      />
      <FolderSettingsDialog
        folder={folderSettings}
        folders={folders}
        open={folderSettings !== null}
        onOpenChange={(open) => !open && setFolderSettings(null)}
        onDone={() => onChanged?.()}
      />
      <DeleteFolderDialog
        folder={deleteFolder}
        folders={folders}
        boards={boards}
        open={deleteFolder !== null}
        onOpenChange={(open) => !open && setDeleteFolder(null)}
        onDeleted={() => onChanged?.()}
      />
      <RenameProjectDialog
        project={project}
        projectLabels={initialData.labels}
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onDone={() => onChanged?.()}
      />
      {collaborationEnabled && (
        <CollaboratorsDialog
          projectId={project.id}
          projectName={project.name}
          open={collaboratorsOpen}
          onOpenChange={setCollaboratorsOpen}
          onChanged={() => onChanged?.()}
        />
      )}
      <ProjectBackLink />
    </PageSurface>
  );
}

function PanelHeader({
  icon,
  title,
  description,
  count,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  count?: number;
}) {
  return (
    <div className="flex items-center gap-3 border-b border-border/60 px-5 py-3.5">
      <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", FOLDER_TONE)}>
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold">{title}</p>
        <p className="truncate text-[11px] text-muted-foreground">{description}</p>
      </div>
      {count !== undefined && count > 0 && <Badge variant="muted">{count}</Badge>}
    </div>
  );
}

function ProjectBackLink() {
  return (
    <div className="mx-auto w-full max-w-[1220px] px-5 pb-10">
      <Link
        to="/"
        className="text-[12.5px] text-muted-foreground hover:text-foreground hover:underline"
      >
        ← Back to overview
      </Link>
    </div>
  );
}
