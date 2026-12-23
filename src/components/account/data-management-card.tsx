import * as React from "react";
import { DatabaseBackup, Download, Loader2, RotateCcw, Upload } from "lucide-react";
import { toast } from "sonner";

import {
  BackupValidationError,
  isRestoreConfirmed,
  parseBackup,
  RESTORE_CONFIRMATION_PHRASE,
  summarizeBackup,
  type BackupFile,
  type BackupSummary,
} from "@/backup/format";
import { api } from "@/lib/client-api";
import type { BackupSummaryView } from "@/lib/desktop-bridge";
import { useSyncStatus } from "@/lib/use-sync-status";
import { useWorkspace } from "@/components/layout/workspace-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

interface SelectedBackup {
  handle: string | null;
  fileName: string;
  exportedAt: string;
  summary: BackupSummary;
}

interface RecoveryInfoView {
  available: boolean;
  scope: string;
  source: "latest" | "pending" | null;
  snapshot: {
    id: string;
    createdAt: string;
    reason: string;
    scope: string;
    summary: BackupSummaryView;
  } | null;
  error?: string;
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

export function DataManagementCard({ connected }: { connected: boolean }) {
  const bridge = window.masarDesktop;
  const workspace = useWorkspace();
  const syncStatus = useSyncStatus();

  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<SelectedBackup | null>(null);
  const [confirmation, setConfirmation] = React.useState("");
  const [restoring, setRestoring] = React.useState(false);
  const [recoveryInfo, setRecoveryInfo] = React.useState<RecoveryInfoView | null>(null);
  const [recoveryWarning, setRecoveryWarning] = React.useState<RecoveryWarning | null>(null);
  const [confirmRecovery, setConfirmRecovery] = React.useState(false);
  const [recovering, setRecovering] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const pendingBackupRef = React.useRef<BackupFile | null>(null);

  const confirmed = isRestoreConfirmed(confirmation);
  const pendingChanges = syncStatus?.pendingChanges ?? 0;
  const conflictCount = workspace.conflictCount;

  const requestRecoveryInfo = React.useCallback(async (): Promise<RecoveryInfoView | null> => {
    try {
      const response = await fetch("/api/backup/recovery", { cache: "no-store" });
      if (!response.ok) return null;
      return (await response.json()) as RecoveryInfoView;
    } catch {
      /* the recovery section is supplementary; never block the page on it */
      return null;
    }
  }, []);

  const refreshRecoveryInfo = React.useCallback(() => {
    void requestRecoveryInfo().then((payload) => {
      if (payload) setRecoveryInfo(payload);
    });
  }, [requestRecoveryInfo]);

  React.useEffect(() => {
    let active = true;
    void requestRecoveryInfo().then((payload) => {
      if (active && payload) setRecoveryInfo(payload);
    });
    return () => {
      active = false;
    };
  }, [requestRecoveryInfo]);

  async function exportWorkspace() {
    if (busy) return;
    setBusy("export");
    setError(null);
    try {
      if (bridge) {
        const result = await bridge.exportBackup();
        if (result.canceled) return;
        toast.success("Workspace backup saved", {
          description: `Backup written to ${result.filePath} (${Math.round(result.bytes / 1024)} KiB).`,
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
      toast.success("Workspace backup downloaded", {
        description: summary
          ? `Backup contains ${summary.projects} project(s), ${summary.boards} space(s) and ${summary.tasks} task(s).`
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

  async function startRestore() {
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
      const message = caught instanceof Error ? caught.message : "Could not read the backup file.";
      setError(message);
      toast.error("Could not read the backup", { description: message });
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
        throw new BackupValidationError("This file is not a valid Masar backup.");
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
        caught instanceof Error ? caught.message : "This file is not a valid Masar backup.";
      setError(message);
      toast.error("Invalid backup file", { description: message });
    }
  }

  async function confirmRestore() {
    if (!confirmed || restoring) return;
    setRestoring(true);
    setError(null);
    setRecoveryWarning(null);
    try {
      if (bridge) {
        if (!selected?.handle) throw new Error("Choose a backup file first.");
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
          setRestoring(false);
          toast.warning("Restore needs attention", { description: result.cleanupWarning });
          refreshRecoveryInfo();
          return;
        }
        return;
      }
      const backup = pendingBackupRef.current;
      if (!backup) throw new Error("Choose a backup file first.");
      await api("/api/backup/restore", {
        method: "POST",
        body: JSON.stringify({ backup }),
      });
      window.location.href = "/account?restored=1";
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "The restore could not be completed.";
      setError(message);
      toast.error("Restore failed", { description: message });
      setRestoring(false);
      refreshRecoveryInfo();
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
        setConfirmRecovery(false);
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
      refreshRecoveryInfo();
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
  const recoverySnapshot = recoveryInfo?.available ? recoveryInfo.snapshot : null;

  return (
    <Card className="mt-6">
      <CardHeader>
        <div className="flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-lg bg-primary/10 text-primary">
            <DatabaseBackup className="size-4" />
          </span>
          <CardTitle>Backup &amp; restore</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/25 bg-destructive/8 px-3 py-2 text-[12px] leading-relaxed text-destructive"
          >
            {error}
          </p>
        )}

        {recoveryWarning && (
          <div
            role="alert"
            className="space-y-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-3 text-[12px] leading-relaxed text-amber-800 dark:text-amber-200"
          >
            <p>{recoveryWarning.message}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void recoverPrevious()}
                disabled={recovering}
              >
                {recovering ? <Loader2 className="animate-spin" /> : <RotateCcw />}
                {recoveryWarning.action === "retry"
                  ? recovering
                    ? "Retrying…"
                    : "Retry restore"
                  : recovering
                    ? "Restoring…"
                    : "Restore previous workspace"}
              </Button>
            </div>
          </div>
        )}

        {selected ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-border/70 bg-muted/20 px-4 py-3">
              <div className="flex items-start gap-2.5">
                <Upload className="mt-0.5 size-4 shrink-0 text-primary" />
                <div className="min-w-0">
                  <p className="truncate text-[12.5px] font-medium text-foreground">
                    {selected.fileName}
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                    Exported {formatExportedAt(selected.exportedAt)}
                  </p>
                </div>
              </div>
              <Separator className="my-3" />
              <dl className="grid grid-cols-2 gap-1.5 text-[12px] sm:grid-cols-4">
                <RestoreDetail label="Projects" value={selected.summary.projects} />
                <RestoreDetail label="Spaces" value={selected.summary.boards} />
                <RestoreDetail label="Tasks" value={selected.summary.tasks} />
                <RestoreDetail label="Other items" value={otherItems} />
              </dl>
            </div>

            <div className="rounded-lg border border-destructive/25 bg-destructive/8 px-3.5 py-3 text-[12px] leading-relaxed text-destructive">
              <p className="font-medium">Restore replaces your current workspace.</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4">
                <li>
                  {connected
                    ? `Your cloud workspace and this device's synced copy will be overwritten with the backup contents.`
                    : `This device's local workspace will be overwritten with the backup contents. Cloud data is not affected.`}
                </li>
                <li>
                  Nothing is merged. Every current project, space, task and note is replaced, and
                  ids are preserved so nothing is duplicated.
                </li>
                {connected && pendingChanges > 0 && (
                  <li>
                    {pendingChanges} unsynced change{pendingChanges === 1 ? "" : "s"} will be
                    replaced by the backup (kept in the automatic recovery copy).
                  </li>
                )}
                {connected && conflictCount > 0 && (
                  <li>
                    {conflictCount} unresolved conflict{conflictCount === 1 ? "" : "s"} will be
                    replaced by the backup (kept in the automatic recovery copy).
                  </li>
                )}
                <li>
                  Masar automatically saves a recovery copy of your current workspace before
                  replacing it. You can restore the previous workspace from this page if needed;
                  exporting a separate backup is still recommended.
                </li>
              </ul>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="restore-confirmation">
                Type{" "}
                <span className="rounded bg-muted px-1 py-0.5 font-mono text-[11.5px] text-foreground">
                  {RESTORE_CONFIRMATION_PHRASE}
                </span>{" "}
                to confirm
              </Label>
              <Input
                id="restore-confirmation"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                disabled={restoring}
                placeholder={RESTORE_CONFIRMATION_PHRASE}
              />
            </div>

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" onClick={cancelReview} disabled={restoring}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={!confirmed || restoring}
                onClick={() => void confirmRestore()}
              >
                {restoring ? <Loader2 className="animate-spin" /> : <Upload />}
                {restoring ? "Restoring…" : "Restore workspace"}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[12.5px] font-medium text-foreground/85">Export workspace</p>
                <p className="mt-0.5 max-w-md text-[11.5px] leading-relaxed text-muted-foreground">
                  Download a backup of the current workspace as a file. Keep it somewhere safe — it
                  contains your projects, spaces, tasks and notes.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void exportWorkspace()}
                disabled={busy !== null}
              >
                {busy === "export" ? <Loader2 className="animate-spin" /> : <Download />}
                Export workspace
              </Button>
            </div>

            <Separator />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[12.5px] font-medium text-foreground/85">Restore from backup</p>
                <p className="mt-0.5 max-w-md text-[11.5px] leading-relaxed text-muted-foreground">
                  {connected
                    ? "Replace your cloud workspace and this device with the contents of a backup file."
                    : "Replace this device's local workspace with the contents of a backup file."}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void startRestore()}
                disabled={busy !== null}
              >
                {busy === "inspect" ? <Loader2 className="animate-spin" /> : <Upload />}
                Restore from backup…
              </Button>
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
            </div>

            {recoverySnapshot && (
              <>
                <Separator />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-[12.5px] font-medium text-foreground/85">
                      Recovery copy available
                    </p>
                    <p className="mt-0.5 max-w-md text-[11.5px] leading-relaxed text-muted-foreground">
                      Automatic copy saved before the last restore (
                      {formatExportedAt(recoverySnapshot.createdAt)}). Restoring it first saves a
                      recovery copy of your current workspace too.
                    </p>
                  </div>
                  {confirmRecovery ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setConfirmRecovery(false)}
                        disabled={recovering}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => void recoverPrevious()}
                        disabled={recovering}
                      >
                        {recovering ? <Loader2 className="animate-spin" /> : <RotateCcw />}
                        {recovering ? "Restoring…" : "Confirm restore"}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setConfirmRecovery(true)}
                      disabled={recovering}
                    >
                      <RotateCcw />
                      Restore previous workspace
                    </Button>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RestoreDetail({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-border/40 py-1 last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium text-foreground">{value}</dd>
    </div>
  );
}
