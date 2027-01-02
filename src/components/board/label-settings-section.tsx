"use client";

import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { LabelManagerPopover } from "@/components/shared/label-manager-popover";
import { LabelChip } from "@/components/shared/task-meta";
import { errorMessage } from "@/lib/client-api";
import { deleteLabel, updateLabel, type LabelDraft } from "@/lib/labels";
import type { Label } from "@/lib/types";

/**
 * Manage a single scope's labels (project or global). Callers pass their own
 * create handler so the label lands in the right scope; update/delete go
 * through the shared label endpoints.
 */
export function LabelSettingsSection({
  labels,
  onCreate,
  onCreated,
  onUpdated,
  onDeleted,
  createHint,
  allowImportFromGlobal = false,
}: {
  labels: Label[];
  onCreate: (draft: LabelDraft) => Promise<Label>;
  onCreated: (label: Label) => void;
  onUpdated: (label: Label) => void;
  onDeleted: (labelId: string) => void;
  createHint?: string;
  allowImportFromGlobal?: boolean;
}) {
  const [deleteTarget, setDeleteTarget] = React.useState<Label | null>(null);
  const [deleting, setDeleting] = React.useState(false);

  async function handleCreate(draft: LabelDraft) {
    const label = await onCreate(draft);
    onCreated(label);
  }

  async function handleUpdate(label: Label, draft: LabelDraft) {
    const updated = await updateLabel(label.id, draft);
    onUpdated(updated);
  }

  async function confirmDelete() {
    const target = deleteTarget;
    if (!target || deleting) return;
    setDeleting(true);
    try {
      await deleteLabel(target.id);
      onDeleted(target.id);
      setDeleteTarget(null);
      toast.success("Label deleted", { description: target.name });
    } catch (error) {
      toast.error("Could not delete label", {
        description: errorMessage(error),
      });
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="border-t border-border/60 pt-5">
      <div className="flex items-center justify-between">
        <h3 className="text-2xs font-semibold tracking-[0.12em] text-muted-foreground uppercase">
          Labels
        </h3>
        <LabelManagerPopover
          labels={labels}
          onCreate={handleCreate}
          onUpdate={handleUpdate}
          onDelete={setDeleteTarget}
          allowImportFromGlobal={allowImportFromGlobal}
          modal
        />
      </div>
      {createHint && <p className="mt-1 text-2xs text-muted-foreground">{createHint}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {labels.length === 0 ? (
          <span className="text-xs text-muted-foreground">No labels yet.</span>
        ) : (
          labels.map((label) => <LabelChip key={label.id} label={label} />)
        )}
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next && !deleting) setDeleteTarget(null);
        }}
        title={`Delete ${deleteTarget?.name ?? "label"}?`}
        description={
          <>
            <span className="font-medium text-foreground">{deleteTarget?.name}</span> will be
            removed from every task and space that uses it. The tasks themselves will not be
            deleted.
          </>
        }
        confirmLabel="Delete label"
        onConfirm={confirmDelete}
        loading={deleting}
      />
    </section>
  );
}
