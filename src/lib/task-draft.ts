import type { Priority, TaskComplexity } from "@/lib/constants";
import type { BoardColumn, Label, TaskDraft } from "@/lib/types";

/**
 * Form-shaped draft values. Empty strings mirror the controlled inputs so
 * controlled and restored values can share one representation.
 */
export interface TaskDraftFormValues {
  title: string;
  description: string;
  columnId: string;
  priority: Priority;
  complexity: TaskComplexity | null;
  dueDate: string;
  labelIds: string[];
}

export interface TaskDraftPayload {
  columnId: string | null;
  title: string;
  description: string | null;
  priority: Priority;
  complexity: TaskComplexity | null;
  dueDate: string | null;
  labelIds: string[];
}

export interface TaskCreateFromDraftPayload extends TaskDraftPayload {
  columnId: string;
  title: string;
}

function resolveColumnId(
  columnId: string | null | undefined,
  columns: BoardColumn[],
  defaultColumnId?: string,
): string | null {
  const column =
    columns.find((candidate) => candidate.id === columnId) ??
    columns.find((candidate) => candidate.id === defaultColumnId) ??
    columns[0];
  return column?.id ?? null;
}

function filterLabelIds(labelIds: string[], labels: Label[]): string[] {
  const valid = new Set(labels.map((label) => label.id));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of labelIds) {
    if (!valid.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

export function defaultTaskDraftValues(
  columns: BoardColumn[],
  defaultColumnId?: string,
): TaskDraftFormValues {
  return {
    title: "",
    description: "",
    columnId: resolveColumnId(undefined, columns, defaultColumnId) ?? "",
    priority: "none",
    complexity: null,
    dueDate: "",
    labelIds: [],
  };
}

export function restoreTaskDraftValues(
  draft: TaskDraft,
  columns: BoardColumn[],
  labels: Label[],
  defaultColumnId?: string,
): TaskDraftFormValues {
  return {
    title: draft.title,
    description: draft.description ?? "",
    columnId: resolveColumnId(draft.columnId, columns, defaultColumnId) ?? "",
    priority: draft.priority,
    complexity: draft.complexity,
    dueDate: draft.dueDate ?? "",
    labelIds: filterLabelIds(draft.labelIds, labels),
  };
}

export function taskDraftHasContent(values: TaskDraftFormValues): boolean {
  return values.title.trim().length > 0 || values.description.trim().length > 0;
}

export function normalizeTaskDraft(
  values: TaskDraftFormValues,
  columns: BoardColumn[],
  labels: Label[],
  defaultColumnId?: string,
): TaskDraftPayload | null {
  const title = values.title.trim();
  const description = values.description.trim();
  if (!title && !description) return null;

  return {
    columnId: resolveColumnId(values.columnId, columns, defaultColumnId),
    title,
    description: description || null,
    priority: values.priority,
    complexity: values.complexity,
    dueDate: values.dueDate || null,
    labelIds: filterLabelIds(values.labelIds, labels),
  };
}

/** Stable JSON snapshot for save-loop equality and PUT bodies. */
export function serializeTaskDraftPayload(
  values: TaskDraftFormValues,
  columns: BoardColumn[],
  labels: Label[],
  defaultColumnId?: string,
): string | null {
  const payload = normalizeTaskDraft(values, columns, labels, defaultColumnId);
  return payload ? JSON.stringify(payload) : null;
}

export function taskCreatePayloadFromDraft(
  values: TaskDraftFormValues,
  columns: BoardColumn[],
  labels: Label[],
  defaultColumnId?: string,
): TaskCreateFromDraftPayload | null {
  const payload = normalizeTaskDraft(values, columns, labels, defaultColumnId);
  if (!payload?.columnId || !payload.title) return null;
  return {
    ...payload,
    columnId: payload.columnId,
    title: payload.title,
  };
}
