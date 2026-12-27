import { api } from "@/lib/client-api";
import type { LabelColor } from "@/lib/constants";
import type { Label } from "@/lib/types";

export type LabelDraft = {
  name: string;
  color: LabelColor;
};

/** Deprecated: creates a label in the space's project (kept for older clients). */
export async function createLabelForBoard(boardId: string, draft: LabelDraft): Promise<Label> {
  const { label } = await api<{ label: Label }>(`/api/boards/${boardId}/labels`, {
    method: "POST",
    body: JSON.stringify(draft),
  });
  return label;
}

export async function createProjectLabel(projectId: string, draft: LabelDraft): Promise<Label> {
  const { label } = await api<{ label: Label }>(`/api/projects/${projectId}/labels`, {
    method: "POST",
    body: JSON.stringify(draft),
  });
  return label;
}

export async function createGlobalLabel(draft: LabelDraft): Promise<Label> {
  const { label } = await api<{ label: Label }>(`/api/labels`, {
    method: "POST",
    body: JSON.stringify(draft),
  });
  return label;
}

export async function listGlobalLabels(): Promise<Label[]> {
  const { labels } = await api<{ labels: Label[] }>(`/api/labels`);
  return labels;
}

export async function updateLabel(labelId: string, draft: LabelDraft): Promise<Label> {
  const { label } = await api<{ label: Label }>(`/api/labels/${labelId}`, {
    method: "PATCH",
    body: JSON.stringify(draft),
  });
  return label;
}

export async function deleteLabel(labelId: string): Promise<void> {
  await api(`/api/labels/${labelId}`, { method: "DELETE" });
}
