import * as React from "react";
import {
  CloudUpload,
  Download,
  Laptop,
  Loader2,
  RotateCcw,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import {
  BackupValidationError,
  IMPORT_CONFIRMATION_PHRASE,
  isImportConfirmed,
  parseBackup,
  summarizeBackup,
  type BackupFile,
  type BackupSummary,
} from "@/backup/format";
import { SettingsSection } from "@/components/account/settings-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/client-api";
import { useSyncStatus } from "@/lib/use-sync-status";
import { useWorkspace } from "@/components/layout/workspace-provider";

interface SelectedBackup {
  handle: string | null;
  fileName: string;
  exportedAt: string;
  summary: BackupSummary;
}

interface RecoveryWarning {
  message: string;
  action: "restore-previous" | "retry";
}

function backupFileName(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `masar-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

function formatExportedAt(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed)
    ? new Date(parsed).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : value;
}

export function DataManagementCard({
  connected,
  onImportLocal,
  localImportBusy = false,
  localImportDisabled = false,
}: {
  connected: boolean;
  onImportLocal?: () => void;
  localImportBusy?: boolean;
  localImportDisabled?: boolean;
}) {
  const bridge = window.masarDesktop;
  const workspace = useWorkspace();
  const syncStatus = useSyncStatus();

  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<SelectedBackup | null>(null);
  const [confirmation, setConfirmation] = React.useState("");
  const [importing, setImporting] = React.useState(false);
  const [recoveryWarning, setRecoveryWarning] = React.useState<RecoveryWarning | null>(null);
  const [recovering, setRecovering] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const pendingBackupRef = React.useRef<BackupFile | null>(null);

  const confirmed = isImportConfirmed(confirmation);
  const pendingChanges = syncStatus?.pendingChanges ?? 0;
  const conflictCount = workspace.conflictCount;

  async function exportWorkspace() {
    if (busy) return;
    setBusy("export");
    setError(null);
    try {
      if (bridge) {
        const result = await bridge.exportBackup();
        if (result.canceled) return;
        toast.success("Workspace export saved", {
          description: `Export written to ${result.filePath} (${Math.round(result.bytes / 1024)} KiB).`,
        });
        return;
      }
      const response = await fetch("/api/backup/export", { cache: "no-store" });
      if (!response.ok) {
        let message = `Could not export the workspace (${response.status}).`;
        try {
          const payload = (await response.json()) as { error?: string };
          if (payload.error) message = payload.error;
        } catch {
          /* keep the generic message */
        }
        throw new Error(message);
      }
      const blob = await response.blob();
      const text = await blob.text();
      let summary: BackupSummary | null = null;
      try {
        summary = summarizeBackup(parseBackup(JSON.parse(text)));
      } catch {
        summary = null;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = backupFileName();
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast.success("Workspace export downloaded", {
        description: summary
          ? `Export contains ${summary.projects} project(s), ${summary.boards} space(s) and ${summary.tasks} task(s).`
          : undefined,
      });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not export the workspace.";
      setError(message);
      toast.error("Export failed", { description: message });
    } finally {
      setBusy(null);
    }
  }

  async function startImport() {
    if (busy) return;
    setBusy("inspect");
    setError(null);
    setRecoveryWarning(null);
    setSelected(null);
    setConfirmation("");
    pendingBackupRef.current = null;
    try {
      if (bridge) {
        const result = await bridge.inspectBackup();
        if (result.canceled) return;
        setSelected({
          handle: result.handle,
          fileName: result.fileName,
          exportedAt: result.exportedAt,
          summary: result.summary,
        });
        return;
      }
      fileInputRef.current?.click();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not read the export file.";
      setError(message);
      toast.error("Could not read the export", { description: message });
    } finally {
      setBusy(null);
    }
  }

  async function handleWebFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    setRecoveryWarning(null);
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new BackupValidationError("This file is not a valid Masar export.");
      }
      const backup = parseBackup(parsed);
      pendingBackupRef.current = backup;
      setSelected({
        handle: null,
        fileName: file.name,
        exportedAt: backup.exportedAt,
        summary: summarizeBackup(backup),
      });
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "This file is not a valid Masar export.";
      setError(message);
      toast.error("Invalid export file", { description: message });
    }
  }

  async function confirmImport() {
    if (!confirmed || importing) return;
    setImporting(true);
    setError(null);
    setRecoveryWarning(null);
    try {
      if (bridge) {
        if (!selected?.handle) throw new Error("Choose an export file first.");
        // On success the desktop main process reloads the window with
        // `?restored=1`; a warning result stays here so the recovery action is
        // one click away.
        const result = await bridge.restoreBackup(selected.handle);
        if (result.cleanupWarning) {
          setRecoveryWarning({
            message: result.cleanupWarning,
            action: result.recoveryAction ?? "restore-previous",
          });
          setSelected(null);
          setConfirmation("");
          setImporting(false);
          toast.warning("Import needs attention", { description: result.cleanupWarning });
          return;
        }
        return;
      }
      const backup = pendingBackupRef.current;
      if (!backup) throw new Error("Choose an export file first.");
      await api("/api/backup/restore", {
        method: "POST",
        body: JSON.stringify({ backup }),
      });
      window.location.href = "/account?restored=1";
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "The import could not be completed.";
      setError(message);
      toast.error("Import failed", { description: message });
      setImporting(false);
    }
  }

  async function recoverPrevious() {
    if (recovering) return;
    setRecovering(true);
    setError(null);
    try {
      if (bridge) {
        await bridge.recoverWorkspace();
        setRecoveryWarning(null);
        setRecovering(false);
        return;
      }
      const response = await fetch("/api/backup/recover", { method: "POST" });
      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        const message =
          payload && typeof payload === "object" && "error" in payload
            ? String((payload as { error: unknown }).error)
            : `The previous workspace could not be restored (${response.status}).`;
        throw new Error(message);
      }
      window.location.href = "/account?recovered=1";
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "The previous workspace could not be restored.";
      setError(message);
      toast.error("Recovery failed", { description: message });
      setRecovering(false);
    }
  }

  function cancelReview() {
    setSelected(null);
    setConfirmation("");
    setError(null);
    setRecoveryWarning(null);
    pendingBackupRef.current = null;
  }

  const otherItems =
    (selected?.summary.subtasks ?? 0) +
    (selected?.summary.comments ?? 0) +
    (selected?.summary.taskImages ?? 0);

  return (
    <SettingsSection
      title="Import & Export"
      description="Back up, restore or move the contents of your workspace."
    >
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 border-b border-destructive/20 bg-destructive/[0.04] px-5 py-3 text-xs leading-relaxed text-destructive sm:px-6"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p>{error}</p>
        </div>
      )}

      {recoveryWarning && (
        <div
          role="alert"
          className="border-b border-amber-500/25 bg-amber-500/10 px-5 py-4 sm:px-6"
        >
          <div className="flex items-start gap-2.5">
            <TriangleAlert
              className="mt-0.5 size-4 shrink-0 text-amber-800 dark:text-amber-200"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-3">
              <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200">
                {recoveryWarning.message}
              </p>
              <Button
                type="button"
                variant="outline"
                className="w-full sm:w-auto"
                onClick={() => void recoverPrevious()}
                disabled={recovering}
              >
                {recovering ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw aria-hidden="true" />
                )}
                {recoveryWarning.action === "retry"
                  ? recovering
                    ? "Retrying…"
                    : "Retry import"
                  : recovering
                    ? "Restoring…"
                    : "Restore previous workspace"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {selected ? (
        <ImportReview
          selected={selected}
          connected={connected}
          pendingChanges={pendingChanges}
          conflictCount={conflictCount}
          otherItems={otherItems}
          confirmation={confirmation}
          importing={importing}
          confirmed={confirmed}
          onConfirmationChange={setConfirmation}
          onCancel={cancelReview}
          onConfirm={() => void confirmImport()}
        />
      ) : (
        <>
          <div className="divide-y divide-border/70">
            <ManagementRow
              icon={<Upload className="size-4" />}
              title="Import workspace"
              description={
                connected
                  ? "Replace your cloud workspace and this device with the contents of an export file."
                  : "Replace this device's local workspace with the contents of an export file."
              }
              action={
                <Button
                  type="button"
                  variant="outline"
                  className="w-full sm:w-auto sm:min-w-40"
                  onClick={() => void startImport()}
                  disabled={busy !== null}
                >
                  {busy === "inspect" ? (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload aria-hidden="true" />
                  )}
                  Import workspace…
                </Button>
              }
            />

            <ManagementRow
              icon={<Download className="size-4" />}
              title="Export workspace"
              description="Download the current workspace as a file."
              action={
                <Button
                  type="button"
                  variant="outline"
                  className="w-full sm:w-auto sm:min-w-40"
                  onClick={() => void exportWorkspace()}
                  disabled={busy !== null}
                >
                  {busy === "export" ? (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Download aria-hidden="true" />
                  )}
                  Export workspace
                </Button>
              }
            />

            {connected && onImportLocal && (
              <ManagementRow
                icon={<Laptop className="size-4" />}
                title="Import local workspace"
                description="Copy projects, spaces and tasks from this device's offline workspace into your cloud workspace."
                action={
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full sm:w-auto sm:min-w-40"
                    onClick={onImportLocal}
                    disabled={localImportBusy || localImportDisabled}
                  >
                    {localImportBusy ? (
                      <Loader2 className="animate-spin" aria-hidden="true" />
                    ) : (
                      <CloudUpload aria-hidden="true" />
                    )}
                    Import local workspace
                  </Button>
                }
              />
            )}
          </div>
          {!bridge && (
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
              onChange={(event) => void handleWebFile(event)}
            />
          )}
        </>
      )}
    </SettingsSection>
  );
}

function ManagementRow({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 px-5 py-5 sm:flex-row sm:items-center sm:gap-5 sm:px-6">
      <div className="flex min-w-0 flex-1 items-start gap-4 sm:items-center sm:gap-5">
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted/60 text-muted-foreground"
        >
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-body font-medium text-foreground">{title}</h3>
          <p className="mt-1 max-w-lg text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        </div>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}

function ImportReview({
  selected,
  connected,
  pendingChanges,
  conflictCount,
  otherItems,
  confirmation,
  importing,
  confirmed,
  onConfirmationChange,
  onCancel,
  onConfirm,
}: {
  selected: SelectedBackup;
  connected: boolean;
  pendingChanges: number;
  conflictCount: number;
  otherItems: number;
  confirmation: string;
  importing: boolean;
  confirmed: boolean;
  onConfirmationChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div>
      <div className="p-5 sm:p-6">
        <div className="flex items-start gap-4">
          <span
            aria-hidden="true"
            className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted/60 text-muted-foreground"
          >
            <Upload className="size-4" />
          </span>
          <div className="min-w-0 pt-0.5">
            <p className="truncate text-body font-medium text-foreground">{selected.fileName}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Exported {formatExportedAt(selected.exportedAt)}
            </p>
          </div>
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-border/60 pt-4 sm:grid-cols-4">
          <ImportDetail label="Projects" value={selected.summary.projects} />
          <ImportDetail label="Spaces" value={selected.summary.boards} />
          <ImportDetail label="Tasks" value={selected.summary.tasks} />
          <ImportDetail label="Other items" value={otherItems} />
        </dl>
      </div>

      <div className="border-y border-destructive/15 bg-destructive/[0.04] px-5 py-4 sm:px-6">
        <p className="text-xs font-medium text-destructive">
          Import replaces your current workspace.
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-destructive marker:text-destructive/50">
          <li>
            {connected
              ? "Your cloud workspace and this device's synced copy will be overwritten with the export contents."
              : "This device's local workspace will be overwritten with the export contents. Cloud data is not affected."}
          </li>
          <li>
            Nothing is merged. Every current project, space, task and note is replaced, and ids are
            preserved so nothing is duplicated.
          </li>
          {connected && pendingChanges > 0 && (
            <li>
              {pendingChanges} unsynced change{pendingChanges === 1 ? "" : "s"} will be replaced by
              the import.
            </li>
          )}
          {connected && conflictCount > 0 && (
            <li>
              {conflictCount} unresolved conflict{conflictCount === 1 ? "" : "s"} will be replaced
              by the import.
            </li>
          )}
          <li>
            Masar automatically saves a recovery copy of your current workspace before replacing it.
          </li>
        </ul>
      </div>

      <div className="p-5 sm:p-6">
        <div className="max-w-sm space-y-1.5">
          <Label htmlFor="restore-confirmation">
            Type{" "}
            <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
              {IMPORT_CONFIRMATION_PHRASE}
            </span>{" "}
            to confirm
          </Label>
          <Input
            id="restore-confirmation"
            value={confirmation}
            onChange={(event) => onConfirmationChange(event.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            disabled={importing}
            placeholder={IMPORT_CONFIRMATION_PHRASE}
          />
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            className="w-full sm:w-auto"
            onClick={onCancel}
            disabled={importing}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            className="w-full sm:w-auto"
            disabled={!confirmed || importing}
            onClick={onConfirm}
          >
            {importing ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <Upload aria-hidden="true" />
            )}
            {importing ? "Importing…" : "Import workspace"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ImportDetail({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="text-2xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-body font-medium text-foreground tabular-nums">{value}</dd>
    </div>
  );
}
