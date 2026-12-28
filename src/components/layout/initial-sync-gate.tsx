import * as React from "react";
import { Loader2, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useSyncStatus } from "@/lib/use-sync-status";

/**
 * The escape hatch appears only once the initial sync has run long enough that
 * the user may reasonably want to start working without it. Quick syncs never
 * show the button at all.
 */
const ESCAPE_HATCH_DELAY_MS = 10_000;

function dismiss() {
  void window.masarDesktop?.dismissInitialSync();
}

/**
 * Full-screen gate for the first sync of a freshly signed-in account. The app
 * shell stays mounted underneath, so existing refresh subscriptions stay live
 * and data appears as soon as the cycle completes.
 *
 * Dismissal goes through the main process (`masar:dismiss-initial-sync`), which
 * clears the flag and broadcasts it — so the gate cannot reappear, including
 * after a window reload, while the in-flight cycle continues in the background.
 */
export function InitialSyncGate() {
  const status = useSyncStatus();

  if (!status?.initialSync) return null;

  if (status.phase === "error") {
    return (
      <div role="alert" className="fixed inset-0 z-50 grid place-items-center bg-background px-6">
        <div className="max-w-sm text-center">
          <TriangleAlert aria-hidden className="mx-auto size-8 text-muted-foreground" />
          <h1 className="mt-4 font-display text-xl font-semibold">
            Couldn&apos;t sync your workspace
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
            {status.lastError ??
              "Your data could not be downloaded. Nothing has been lost — you can keep working and sync later."}
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Button onClick={() => void window.masarDesktop?.syncNow()}>Retry</Button>
            <Button variant="outline" onClick={dismiss}>
              Continue anyway
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // The engine holds phase `syncing` across the whole initial download, but a
  // defensive idle is possible while the flag is still set (a preliminary
  // cycle ending between batches) — the gate must not lift either way.
  if (status.phase !== "syncing" && status.phase !== "idle") return null;

  // Mounted fresh for each syncing phase, so the escape hatch re-arms with a
  // full delay after retries or later sign-ins.
  return <InitialSyncProgress />;
}

function InitialSyncProgress() {
  const [escapeVisible, setEscapeVisible] = React.useState(false);

  React.useEffect(() => {
    const timer = setTimeout(() => setEscapeVisible(true), ESCAPE_HATCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="fixed inset-0 z-50 grid place-items-center bg-background px-6"
    >
      <div className="max-w-sm text-center">
        <Loader2 aria-hidden className="mx-auto size-8 animate-spin text-muted-foreground" />
        <h1 className="mt-4 font-display text-xl font-semibold">Syncing your workspace…</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
          Downloading your data. This can take a moment.
        </p>
        {escapeVisible && (
          <Button className="mt-6" variant="outline" onClick={dismiss}>
            Start using Masar now
          </Button>
        )}
      </div>
    </div>
  );
}
