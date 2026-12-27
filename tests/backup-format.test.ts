import { describe, expect, it } from "vitest";

import {
  assertBackupIntegrity,
  assertBackupLimits,
  BackupValidationError,
  countBackupEntities,
  IMPORT_CONFIRMATION_PHRASE,
  isImportConfirmed,
  parseBackup,
  summarizeBackup,
} from "@/backup/format";
import { makeBackup } from "./helpers/backup-fixtures";

describe("backup format", () => {
  it("accepts a complete backup and summarises it", () => {
    const backup = parseBackup(makeBackup());
    expect(backup.format).toBe("masar-backup");
    expect(summarizeBackup(backup)).toEqual({
      projects: 1,
      folders: 1,
      boards: 3,
      columns: 1,
      labels: 1,
      tasks: 1,
      taskLabels: 1,
      taskDependencies: 0,
      subtasks: 1,
      comments: 1,
      taskImages: 1,
      whiteboards: 1,
      notes: 1,
    });
  });

  it("accepts an empty backup", () => {
    const backup = parseBackup({
      format: "masar-backup",
      version: 1,
      exportedAt: "2026-12-23T10:00:00.000Z",
      workspace: {
        projects: [],
        folders: [],
        boards: [],
        columns: [],
        labels: [],
        tasks: [],
        task_labels: [],
        subtasks: [],
        comments: [],
        task_images: [],
        whiteboards: [],
        notes: [],
      },
    });
    expect(summarizeBackup(backup).projects).toBe(0);
  });

  it.each([
    [
      "a wrong format",
      (backup: ReturnType<typeof makeBackup>) => {
        (backup as { format?: string }).format = "other";
      },
    ],
    [
      "a wrong version",
      (backup: ReturnType<typeof makeBackup>) => {
        (backup as { version?: number }).version = 2;
      },
    ],
    [
      "a missing workspace",
      (backup: ReturnType<typeof makeBackup>) => {
        delete (backup as { workspace?: unknown }).workspace;
      },
    ],
    [
      "a non-integer timestamp",
      (backup: ReturnType<typeof makeBackup>) => {
        backup.workspace.projects[0]!.created_at = 1.5;
      },
    ],
  ])("rejects %s", (_label, mutate) => {
    const backup = makeBackup();
    mutate(backup);
    expect(() => parseBackup(backup)).toThrow(BackupValidationError);
  });

  it("rejects duplicate ids inside one table", () => {
    const backup = makeBackup();
    backup.workspace.projects.push({ ...backup.workspace.projects[0]! });
    expect(() => parseBackup(backup)).toThrow(/duplicate project id/);
  });

  it("rejects a folder that references a missing project", () => {
    const backup = makeBackup();
    backup.workspace.folders[0]!.project_id = "missing-project";
    expect(() => parseBackup(backup)).toThrow(/missing project missing-project/);
  });

  it("rejects a folder that references a missing parent", () => {
    const backup = makeBackup();
    backup.workspace.folders[0]!.parent_id = "missing-folder";
    expect(() => parseBackup(backup)).toThrow(/missing parent folder missing-folder/);
  });

  it("rejects a board that references a missing folder", () => {
    const backup = makeBackup();
    backup.workspace.boards[0]!.folder_id = "missing-folder";
    expect(() => parseBackup(backup)).toThrow(/missing folder missing-folder/);
  });

  it("rejects a task that references a missing board", () => {
    const backup = makeBackup();
    backup.workspace.tasks[0]!.board_id = "missing-board";
    expect(() => parseBackup(backup)).toThrow(/missing board missing-board/);
  });

  it("rejects a task that references a missing column", () => {
    const backup = makeBackup();
    backup.workspace.tasks[0]!.column_id = "missing-column";
    expect(() => parseBackup(backup)).toThrow(/missing column missing-column/);
  });

  it("rejects a task label that references a missing label", () => {
    const backup = makeBackup();
    backup.workspace.task_labels[0]!.label_id = "missing-label";
    expect(() => parseBackup(backup)).toThrow(/missing label missing-label/);
  });

  it("rejects a subtask that references a missing task", () => {
    const backup = makeBackup();
    backup.workspace.subtasks[0]!.task_id = "missing-task";
    expect(() => parseBackup(backup)).toThrow(/missing task missing-task/);
  });

  it("rejects a comment that references a missing task", () => {
    const backup = makeBackup();
    backup.workspace.comments[0]!.task_id = "missing-task";
    expect(() => parseBackup(backup)).toThrow(/missing task missing-task/);
  });

  it("rejects a task image that references a missing task", () => {
    const backup = makeBackup();
    backup.workspace.task_images[0]!.task_id = "missing-task";
    expect(() => parseBackup(backup)).toThrow(/missing task missing-task/);
  });

  it("rejects a whiteboard whose id does not match its board", () => {
    const backup = makeBackup();
    backup.workspace.whiteboards[0]!.board_id = "board-1";
    expect(() => parseBackup(backup)).toThrow(/missing board board-1/);
  });

  it("rejects a note whose id does not match its board", () => {
    const backup = makeBackup();
    backup.workspace.notes[0]!.board_id = "board-1";
    expect(() => parseBackup(backup)).toThrow(/missing board board-1/);
  });

  it("accepts the exact import confirmation phrase only", () => {
    expect(isImportConfirmed(IMPORT_CONFIRMATION_PHRASE)).toBe(true);
    expect(isImportConfirmed("import")).toBe(false);
    expect(isImportConfirmed("IMPORT ")).toBe(false);
    expect(isImportConfirmed("RESTORE")).toBe(false);
    expect(isImportConfirmed("")).toBe(false);
  });

  it("rejects a folder hierarchy that contains a cycle", () => {
    const backup = makeBackup();
    backup.workspace.folders = [
      {
        id: "folder-a",
        project_id: "project-1",
        parent_id: "folder-b",
        name: "A",
        position: 0,
        created_at: 1_000,
        updated_at: 2_000,
      },
      {
        id: "folder-b",
        project_id: "project-1",
        parent_id: "folder-a",
        name: "B",
        position: 0,
        created_at: 1_000,
        updated_at: 2_000,
      },
    ];
    expect(() => parseBackup(backup)).toThrow(/folder cycle/);
    expect(() => assertBackupIntegrity(backup)).toThrow(/folder cycle/);
  });

  it("accepts a deep but acyclic folder hierarchy", () => {
    const backup = makeBackup();
    backup.workspace.folders = [
      {
        id: "folder-root",
        project_id: "project-1",
        parent_id: null,
        name: "Root",
        position: 0,
        created_at: 1_000,
        updated_at: 2_000,
      },
      {
        id: "folder-child",
        project_id: "project-1",
        parent_id: "folder-root",
        name: "Child",
        position: 0,
        created_at: 1_000,
        updated_at: 2_000,
      },
      {
        id: "folder-grandchild",
        project_id: "project-1",
        parent_id: "folder-child",
        name: "Grandchild",
        position: 0,
        created_at: 1_000,
        updated_at: 2_000,
      },
    ];
    expect(parseBackup(backup).workspace.folders).toHaveLength(3);
  });

  it("rejects a duplicated task label pair", () => {
    const backup = makeBackup();
    backup.workspace.task_labels.push({ ...backup.workspace.task_labels[0]! });
    expect(() => parseBackup(backup)).toThrow(/duplicate task label/);
  });

  it("accepts dependency edges between tasks and rejects a duplicated edge", () => {
    const secondTask = {
      id: "task-2",
      board_id: "board-1",
      column_id: "column-1",
      title: "Second",
      description: null,
      priority: "none",
      complexity: null,
      due_date: null,
      assignee: null,
      position: 1,
      completed_at: null,
      created_at: 1_000,
      updated_at: 2_000,
    };
    const backup = makeBackup({
      workspace: {
        tasks: [makeBackup().workspace.tasks[0]!, secondTask],
        task_dependencies: [{ task_id: "task-2", depends_on_task_id: "task-1" }],
      },
    });
    expect(parseBackup(backup).workspace.task_dependencies).toHaveLength(1);

    backup.workspace.task_dependencies.push({
      ...backup.workspace.task_dependencies[0]!,
    });
    expect(() => parseBackup(backup)).toThrow(/duplicate dependency/);
  });

  it("rejects a dependency on a missing task and a self-dependency", () => {
    const secondTask = {
      id: "task-2",
      board_id: "board-1",
      column_id: "column-1",
      title: "Second",
      description: null,
      priority: "none",
      complexity: null,
      due_date: null,
      assignee: null,
      position: 1,
      completed_at: null,
      created_at: 1_000,
      updated_at: 2_000,
    };
    const withMissing = makeBackup({
      workspace: {
        tasks: [makeBackup().workspace.tasks[0]!, secondTask],
        task_dependencies: [{ task_id: "task-2", depends_on_task_id: "missing-task" }],
      },
    });
    expect(() => parseBackup(withMissing)).toThrow(
      /missing task missing-task referenced by a task dependency/,
    );

    const withSelf = makeBackup({
      workspace: {
        tasks: [makeBackup().workspace.tasks[0]!, secondTask],
        task_dependencies: [{ task_id: "task-2", depends_on_task_id: "task-2" }],
      },
    });
    expect(() => parseBackup(withSelf)).toThrow(/depending on itself/);
  });

  it("counts every row and enforces the entity budget", () => {
    const backup = parseBackup(makeBackup());
    expect(countBackupEntities(backup)).toBe(14);
    const previous = process.env.MASAR_MAX_BACKUP_ENTITIES;
    process.env.MASAR_MAX_BACKUP_ENTITIES = "13";
    try {
      expect(() => assertBackupLimits(backup)).toThrow(/too many items/);
      expect(() => parseBackup(makeBackup())).toThrow(/too many items/);
    } finally {
      if (previous === undefined) delete process.env.MASAR_MAX_BACKUP_ENTITIES;
      else process.env.MASAR_MAX_BACKUP_ENTITIES = previous;
    }
  });

  it("accepts a backup at exactly the entity limit", () => {
    const previous = process.env.MASAR_MAX_BACKUP_ENTITIES;
    process.env.MASAR_MAX_BACKUP_ENTITIES = "14";
    try {
      expect(() => parseBackup(makeBackup())).not.toThrow();
    } finally {
      if (previous === undefined) delete process.env.MASAR_MAX_BACKUP_ENTITIES;
      else process.env.MASAR_MAX_BACKUP_ENTITIES = previous;
    }
  });
});
