"use client";

import * as React from "react";
import { toast } from "sonner";

import { LabelSettingsSection } from "@/components/board/label-settings-section";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { errorMessage } from "@/lib/client-api";
import { createGlobalLabel, listGlobalLabels } from "@/lib/labels";
import type { Label } from "@/lib/types";

/**
 * Centrally manages the user's personal global labels. They are available in
 * unshared projects and as import templates for project labels; shared project
 * labels are independent copies.
 */
export function WorkspaceLabelsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [labels, setLabels] = React.useState<Label[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    let active = true;
    void listGlobalLabels()
      .then((result) => {
        if (!active) return;
        setLabels(result);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setLoadError(errorMessage(error));
        toast.error("Could not load workspace labels", { description: errorMessage(error) });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setLoading(true);
          setLoadError(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Workspace labels</DialogTitle>
          <DialogDescription>
            Global labels are your personal templates. They work in unshared projects and can be
            imported into any project as an independent copy.
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <p className="py-2 text-xs text-muted-foreground">Loading labels…</p>
        ) : loadError ? (
          <p className="py-2 text-xs text-destructive">{loadError}</p>
        ) : (
          <LabelSettingsSection
            labels={labels}
            onCreate={createGlobalLabel}
            onCreated={(label) =>
              setLabels((current) =>
                current.some((item) => item.id === label.id) ? current : [...current, label],
              )
            }
            onUpdated={(updated) =>
              setLabels((current) =>
                current.map((label) => (label.id === updated.id ? updated : label)),
              )
            }
            onDeleted={(labelId) =>
              setLabels((current) => current.filter((label) => label.id !== labelId))
            }
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
