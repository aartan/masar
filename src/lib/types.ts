import type { BoardType, LabelColor, Priority, TaskComplexity } from "@/lib/constants";

export interface ProjectSummary {
  id: string;
  name: string;
  description: string | null;
  position: number;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  boardCount: number;
  kanbanCount: number;
  whiteboardCount: number;
  noteCount: number;
  taskCount: number;
  doneCount: number;
}

export interface FolderSummary {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface BoardSummary {
  id: string;
  projectId: string | null;
  folderId: string | null;
  type: BoardType;
  name: string;
  description: string | null;
  /** When true the whiteboard restores its saved zoom and scroll on load. */
  rememberViewport: boolean;
  noteFormat?: NoteFormat | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  taskCount: number;
  doneCount: number;
  columnCount: number;
}

export interface BoardColumn {
  id: string;
  boardId: string;
  name: string;
  position: number;
  isDone: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Task {
  id: string;
  /** Public human-readable identifier, e.g. `MAS-K7F291`; null only before backfill. */
  code: string | null;
  boardId: string;
  columnId: string;
  title: string;
  description: string | null;
  priority: Priority;
  complexity: TaskComplexity | null;
  dueDate: string | null;
  /** Premium account id of the assignee; never cascaded with account deletion. */
  assigneeId: string | null;
  /** Resolved display identity and optional profile image, resolved in batch. */
  assignee: TaskAssignee | null;
  /** Premium account id of the accountable owner; survives account deletion. */
  ownerId: string | null;
  /** Resolved owner display identity, using the same directory/cache as assignee. */
  owner: TaskAssignee | null;
  position: number;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  labelIds: string[];
  subtaskCount: number;
  subtaskDoneCount: number;
  commentCount: number;
  imageCount: number;
  /** Derived: the task is incomplete and has at least one incomplete dependency. */
  isBlocked: boolean;
  /** Derived: how many incomplete dependencies the task is waiting on. */
  waitingOnCount: number;
}

/**
 * A task on the other end of a dependency edge, with enough context to render
 * a legible cross-project row ("Project › Board › task").
 */
export interface TaskDependencyInfo {
  taskId: string;
  title: string;
  boardId: string;
  boardName: string;
  columnName: string;
  projectName: string | null;
  done: boolean;
}

/** A candidate task in the dependency picker (exclusions applied server-side). */
export interface TaskDependencyCandidate {
  taskId: string;
  title: string;
  boardId: string;
  boardName: string;
  columnName: string;
  projectName: string | null;
  done: boolean;
}

export interface TaskDraft {
  id: string;
  boardId: string;
  columnId: string | null;
  title: string;
  description: string | null;
  priority: Priority;
  complexity: TaskComplexity | null;
  dueDate: string | null;
  labelIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Label {
  id: string;
  /**
   * Scope: `boardId` set → legacy board-scoped label (visible only on that
   * space); otherwise `projectId` set → project label; both null → global.
   */
  boardId: string | null;
  projectId: string | null;
  name: string;
  color: LabelColor;
  createdAt: string;
}

export interface Subtask {
  id: string;
  taskId: string;
  title: string;
  completed: boolean;
  position: number;
  createdAt: string;
}

export interface Comment {
  id: string;
  taskId: string | null;
  whiteboardId: string | null;
  noteId: string | null;
  author: string;
  authorId: string | null;
  parentId: string | null;
  body: string;
  deleted: boolean;
  createdAt: string;
  /** True when the comment was edited after creation. */
  edited: boolean;
  /** True when the current workspace user may edit this comment. */
  canEdit: boolean;
  /** True when the current workspace user may delete this comment. */
  canDelete: boolean;
}

/**
 * An image attached to a task. `url` is either a canonical premium image URL
 * (`/api/images/<id>`) or an embedded data URL in the free local workspace.
 */
export interface TaskImage {
  id: string;
  taskId: string;
  url: string;
  name: string | null;
  position: number;
  createdAt: string;
}

export type TaskAssigneeStatus = "active" | "former" | "deleted" | "unknown";

/** Resolved display identity for a task's assignee. */
export interface TaskAssignee {
  id: string;
  name: string;
  status: TaskAssigneeStatus;
  /** Optional future profile image URL; deleted users always have null. */
  imageUrl: string | null;
}

export interface AssigneeCandidate {
  userId: string;
  name: string;
  role: "owner" | "editor" | "viewer";
}

export interface AssigneeIdentity {
  userId: string;
  name: string | null;
  status: "active" | "former" | "deleted";
  imageUrl: string | null;
}

export interface ProjectAssignmentDirectory {
  shared: boolean;
  currentUserId: string | null;
  canAssign: boolean;
  candidates: AssigneeCandidate[];
  identities: AssigneeIdentity[];
}

export interface TaskDetailResponse {
  task: TaskDetail;
  assignment: ProjectAssignmentDirectory;
}

export interface TaskDetail extends Task {
  subtasks: Subtask[];
  comments: Comment[];
  images: TaskImage[];
  dependencies: TaskDependencyInfo[];
  dependents: TaskDependencyInfo[];
}

export interface BoardDetail {
  board: BoardSummary;
  columns: BoardColumn[];
  tasks: Task[];
  labels: Label[];
}

export interface WhiteboardScene {
  boardId: string;
  scene: string;
  updatedAt: string;
}

export interface NoteDocument {
  boardId: string;
  document: string;
  format: NoteFormat;
  markdown: string | null;
  updatedAt: string;
}

export type NoteFormat = "rich" | "markdown";

export interface ActivityItem {
  id: string;
  kind: "task" | "whiteboard" | "note";
  title: string;
  detail: string | null;
  boardId: string;
  boardName: string;
  boardType: BoardType;
  projectId: string | null;
  projectName: string | null;
  timestamp: string;
}

export interface SyncConflictView {
  id: string;
  entityType:
    | "project"
    | "folder"
    | "board"
    | "column"
    | "task"
    | "label"
    | "task_label"
    | "task_dependency"
    | "subtask"
    | "comment"
    | "whiteboard"
    | "note"
    | "task_image";
  entityId: string;
  incomingDeleted: boolean;
  incomingData: Record<string, unknown>;
  incomingUpdatedAt: string;
  winningDeleted: boolean;
  winningData: Record<string, unknown>;
  winningUpdatedAt: string;
  revision: number;
  createdAt: string;
  projectId: string | null;
  projectName: string | null;
  boardId: string | null;
  boardName: string | null;
  entityLabel: string | null;
}

export interface ProjectDetail {
  project: ProjectSummary;
  folders: FolderSummary[];
  boards: BoardSummary[];
  labels: Label[];
  totals: {
    boards: number;
    tasks: number;
    done: number;
    open: number;
    overdue: number;
    dueSoon: number;
    totalEffort: number;
  };
  upcoming: DashboardTask[];
  activity: ActivityItem[];
}

export interface CalendarData {
  boards: BoardSummary[];
  columns: BoardColumn[];
  labels: Label[];
  tasks: Task[];
}

export interface SearchResult {
  taskId: string;
  code: string | null;
  title: string;
  boardId: string;
  boardName: string;
  columnName: string;
  priority: Priority;
  dueDate: string | null;
}

export interface BoardStats {
  boardId: string;
  name: string;
  total: number;
  done: number;
  open: number;
  overdue: number;
}

export interface DashboardTask extends Task {
  boardName: string;
  columnName: string;
  columnIsDone: boolean;
  projectId: string | null;
  projectName: string | null;
}

export interface DashboardData {
  totals: {
    tasks: number;
    done: number;
    overdue: number;
    dueSoon: number;
    completedLast7Days: number;
    boards: number;
    open: number;
    projects: number;
    whiteboards: number;
    notes: number;
    totalEffort: number;
    unestimatedTasks: number;
  };
  priorityCounts: Record<Priority, number>;
  sizeCounts: Record<TaskComplexity, number>;
  effortPointsBySize: Record<TaskComplexity, number>;
  boardStats: BoardStats[];
  projects: ProjectSummary[];
  activity: ActivityItem[];
  upcoming: DashboardTask[];
  recent: DashboardTask[];
}
