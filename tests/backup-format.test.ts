import { describe, expect, it } from "vitest";

import {
  BackupValidationError,
  isRestoreConfirmed,
  parseBackup,
  RESTORE_CONFIRMATION_PHRASE,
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

  it("accepts the exact restore confirmation phrase only", () => {
    expect(isRestoreConfirmed(RESTORE_CONFIRMATION_PHRASE)).toBe(true);
    expect(isRestoreConfirmed("restore")).toBe(false);
    expect(isRestoreConfirmed("RESTORE ")).toBe(false);
    expect(isRestoreConfirmed("")).toBe(false);
  });
});
