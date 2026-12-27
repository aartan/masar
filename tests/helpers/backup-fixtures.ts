import type { BackupFile } from "@/backup/format";

/**
 * A small but complete backup covering every table and relationship. Ids and
 * timestamps are deterministic so tests can assert exact round-trips.
 */
export function makeBackup(
  overrides: Partial<Omit<BackupFile, "workspace">> & {
    workspace?: Partial<BackupFile["workspace"]>;
  } = {},
): BackupFile {
  const base: BackupFile = {
    format: "masar-backup",
    version: 1,
    exportedAt: "2026-12-23T10:00:00.000Z",
    app: { name: "masar", version: "test" },
    workspace: {
      projects: [
        {
          id: "project-1",
          name: "Project",
          description: "A project",
          position: 0,
          archived: false,
          archived_at: null,
          created_at: 1_000,
          updated_at: 2_000,
        },
      ],
      folders: [
        {
          id: "folder-1",
          project_id: "project-1",
          parent_id: null,
          name: "Folder",
          position: 0,
          created_at: 1_000,
          updated_at: 2_000,
        },
      ],
      boards: [
        {
          id: "board-1",
          project_id: "project-1",
          folder_id: null,
          type: "kanban",
          name: "Board",
          description: null,
          position: 0,
          created_at: 1_000,
          updated_at: 2_000,
        },
        {
          id: "board-wb",
          project_id: "project-1",
          folder_id: null,
          type: "whiteboard",
          name: "Whiteboard",
          description: null,
          position: 1,
          created_at: 1_000,
          updated_at: 2_000,
        },
        {
          id: "board-note",
          project_id: "project-1",
          folder_id: null,
          type: "note",
          name: "Note",
          description: null,
          position: 2,
          created_at: 1_000,
          updated_at: 2_000,
        },
      ],
      columns: [
        {
          id: "column-1",
          board_id: "board-1",
          name: "To do",
          position: 0,
          is_done: false,
          created_at: 1_000,
          updated_at: 2_000,
        },
      ],
      labels: [
        {
          id: "label-2",
          owner_id: "local-user",
          board_id: null,
          project_id: null,
          name: "Global",
          color: "sky",
          created_at: 1_000,
          updated_at: 2_000,
        },
        {
          id: "label-1",
          owner_id: "local-user",
          board_id: null,
          project_id: "project-1",
          name: "Bug",
          color: "red",
          created_at: 1_000,
          updated_at: 2_000,
        },
      ],
      tasks: [
        {
          id: "task-1",
          code: "FBXA6H",
          board_id: "board-1",
          column_id: "column-1",
          title: "Task",
          description: null,
          priority: "none",
          complexity: "M",
          due_date: "2026-12-31",
          assignee: null,
          position: 0,
          completed_at: null,
          created_at: 1_000,
          updated_at: 2_000,
        },
      ],
      task_labels: [{ task_id: "task-1", label_id: "label-1" }],
      task_dependencies: [],
      subtasks: [
        {
          id: "subtask-1",
          task_id: "task-1",
          title: "Sub",
          completed: false,
          position: 0,
          created_at: 1_000,
          updated_at: 2_000,
        },
      ],
      comments: [
        {
          id: "comment-1",
          task_id: "task-1",
          author: "You",
          body: "Body",
          created_at: 1_000,
          updated_at: 2_000,
        },
      ],
      task_images: [
        {
          id: "image-1",
          task_id: "task-1",
          url: "data:image/png;base64,AAAA",
          name: "shot.png",
          position: 0,
          created_at: 1_000,
          updated_at: 2_000,
        },
      ],
      whiteboards: [{ id: "board-wb", board_id: "board-wb", scene: "{}", updated_at: 2_000 }],
      notes: [
        {
          id: "board-note",
          board_id: "board-note",
          document: "[]",
          format: "rich",
          markdown: null,
          updated_at: 2_000,
        },
      ],
    },
  };

  return {
    ...base,
    ...overrides,
    workspace: { ...base.workspace, ...overrides.workspace },
  };
}
