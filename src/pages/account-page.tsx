import * as React from "react";
import { CheckCircle2, TriangleAlert } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { AccountOverview } from "@/components/account/account-overview";
import { AccountSettingsHeading } from "@/components/account/account-settings-heading";
import {
  CloudSyncBrowserNotice,
  CloudSyncSection,
  type AuthMode,
} from "@/components/account/cloud-sync-section";
import { DataManagementCard } from "@/components/account/data-management-card";
import { DeleteAccountLink } from "@/components/account/delete-account-link";
import { PageSkeleton, PageSurface } from "@/components/layout/page-surface";
import { useWorkspace } from "@/components/layout/workspace-provider";
import { Skeleton } from "@/components/ui/skeleton";
import type { PremiumStatus } from "@/lib/premium-types";
import { refreshProjectMembership } from "@/lib/use-membership-refresh";
import { useDelayedLoading } from "@/lib/use-delayed-loading";
import { currentSharedProjectIds } from "@/lib/use-shared-projects";

export function AccountPage() {
  const bridge = window.masarDesktop;
  const { applyProfile } = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  const [premium, setPremium] = React.useState<PremiumStatus | null>(null);
  const [loading, setLoading] = React.useState(() => !bridge);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<AuthMode>("login");
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [resetRequested, setResetRequested] = React.useState(false);
  const [resetMessage, setResetMessage] = React.useState<string | null>(null);
  const showSkeleton = useDelayedLoading(loading || !premium);

  React.useEffect(() => {
    if (!bridge) return;
    let active = true;
    void (async () => {
      try {
        const status = await bridge.getPremiumStatus();
        if (active) setPremium(status);
      } catch (caught) {
        if (active) {
          setError(caught instanceof Error ? caught.message : "Could not load your account.");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [bridge]);

  /**
   * `?deleted=1` arrives from the account-deletion flow. The notice is kept in
   * state so it survives the history replacement that strips the query
   * string; the effect only performs the external side effects.
   */
  const deletedRequested = React.useMemo(() => {
    const params = new URLSearchParams(location.search);
    return params.get("deleted") === "1";
  }, [location.search]);

  const [deletedHandled, setDeletedHandled] = React.useState(false);
  if (deletedRequested && !deletedHandled) {
    setDeletedHandled(true);
    setNotice(
      "Your Masar account and all synced data were permanently deleted. Your offline local workspace is still available.",
    );
  }

  React.useEffect(() => {
    if (!deletedHandled) return;
    toast.success("Account deleted", {
      description: "Your account and synced data were permanently deleted.",
    });
    navigate("/account", { replace: true });
  }, [deletedHandled, navigate]);

  /**
   * `?restored=1` arrives from the backup restore flow. Like the deleted
   * notice, it is kept in state so it survives the history replacement that
   * strips the query string.
   */
  const restoredRequested = React.useMemo(() => {
    const params = new URLSearchParams(location.search);
    return params.get("restored") === "1";
  }, [location.search]);

  const [restoredHandled, setRestoredHandled] = React.useState(false);
  if (restoredRequested && !restoredHandled) {
    setRestoredHandled(true);
    setNotice("Your workspace was imported from the export. The imported data is now active.");
  }

  React.useEffect(() => {
    if (!restoredHandled) return;
    toast.success("Workspace imported", {
      description: "Your workspace now matches the export contents.",
    });
    navigate("/account", { replace: true });
  }, [restoredHandled, navigate]);

  /** `?recovered=1` arrives when the previous workspace recovery copy is restored. */
  const recoveredRequested = React.useMemo(() => {
    const params = new URLSearchParams(location.search);
    return params.get("recovered") === "1";
  }, [location.search]);

  const [recoveredHandled, setRecoveredHandled] = React.useState(false);
  if (recoveredRequested && !recoveredHandled) {
    setRecoveredHandled(true);
    setNotice(
      "Your previous workspace was restored from the automatic recovery copy and verified.",
    );
  }

  React.useEffect(() => {
    if (!recoveredHandled) return;
    toast.success("Previous workspace restored", {
      description: "The recovery copy was restored and verified against the saved snapshot.",
    });
    navigate("/account", { replace: true });
  }, [recoveredHandled, navigate]);

  async function perform(label: string, action: () => Promise<PremiumStatus>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const status = await action();
      setPremium(status);
      return status;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The action could not be completed.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  function changeMode(next: AuthMode) {
    setMode(next);
    setError(null);
    setNotice(null);
    setResetRequested(false);
    setResetMessage(null);
  }

  async function submitPasswordReset(event: React.FormEvent) {
    event.preventDefault();
    if (!bridge || busy) return;
    if (!email.trim()) {
      setError("Enter your email address.");
      return;
    }

    setBusy("forgot");
    setError(null);
    setNotice(null);
    setResetRequested(false);
    setResetMessage(null);
    try {
      const result = await bridge.requestPasswordReset(email.trim());
      setResetRequested(true);
      setResetMessage(result.message);
      toast.success("Check your email", {
        description: result.message,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not request a password reset.");
    } finally {
      setBusy(null);
    }
  }

  async function submitAuth(event: React.FormEvent) {
    event.preventDefault();
    if (!bridge) return;
    if (!email.trim() || (mode === "register" ? password.trim().length : password.length) < 8) {
      setError("Enter a valid email and a password of at least 8 characters.");
      return;
    }
    if (mode === "register" && !name.trim()) {
      setError("Enter your name.");
      return;
    }
    const result = await perform(mode, () =>
      mode === "register"
        ? bridge.register({ name: name.trim(), email: email.trim(), password })
        : bridge.login({ email: email.trim(), password }),
    );
    if (result) {
      setPassword("");
      const entitled = Boolean(result.entitlement?.entitled);
      toast.success(mode === "register" ? "Account created" : "Signed in", {
        description: entitled
          ? "Cloud sync is active."
          : "Choose a subscription to unlock cloud sync.",
      });
      if (entitled) void bridge.syncNow().catch(() => undefined);
    }
  }

  async function importLocalWorkspace() {
    if (!bridge) return;
    setBusy("import");
    setError(null);
    setNotice(null);
    try {
      const result = await bridge.importLocalWorkspace();
      if (result.boards === 0) {
        setNotice(
          "There is no local workspace to import. Spaces you create here are synced automatically.",
        );
        return;
      }
      toast.success("Local workspace imported", {
        description: `${result.boards} space(s) and ${result.tasks} task(s) copied to your cloud workspace and queued for sync.`,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not import the local workspace.");
    } finally {
      setBusy(null);
    }
  }

  async function openBilling(action: "checkout" | "portal") {
    if (!bridge) return;
    setBusy(action);
    setError(null);
    try {
      if (action === "checkout") await bridge.startCheckout();
      else await bridge.openPortal();
      setNotice("Complete the secure Stripe step in your browser, then refresh your status here.");
      toast.success("Browser opened");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not open billing.");
    } finally {
      setBusy(null);
    }
  }

  if (!bridge) {
    return (
      <PageSurface scroll>
        <div className="page-pad mx-auto w-full max-w-3xl lg:py-10">
          <AccountSettingsHeading
            title="Settings"
            description="Manage your account, subscription, sync, and workspace data. Your local workspace is always available offline."
          />
          <div className="mt-7 space-y-8 sm:mt-8 sm:space-y-9">
            {error && <Alert tone="error" title={error} />}
            {notice && <Alert tone="info" title={notice} />}
            <CloudSyncBrowserNotice />
            <DataManagementCard connected={false} />
          </div>
        </div>
      </PageSurface>
    );
  }

  if (loading || !premium) {
    if (error) {
      return (
        <PageSurface className="grid h-full place-items-center px-6 text-center">
          <div className="max-w-sm">
            <p className="text-body font-medium">Could not load your account</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{error}</p>
          </div>
        </PageSurface>
      );
    }

    if (!showSkeleton) {
      return <div className="h-full" aria-busy="true" />;
    }

    return (
      <PageSkeleton label="Loading settings" scroll>
        <AccountSkeleton />
      </PageSkeleton>
    );
  }

  return (
    <PageSurface scroll>
      <div className="page-pad mx-auto w-full max-w-3xl lg:py-10">
        <AccountSettingsHeading
          title="Settings"
          description="Manage your account, subscription, sync, and workspace data. Your local workspace is always available offline."
        />
        <div className="mt-7 space-y-8 sm:mt-8 sm:space-y-9">
          {error && <Alert tone="error" title={error} />}
          {notice && <Alert tone="info" title={notice} />}

          {premium.connected ? (
            <>
              <AccountOverview
                premium={premium}
                busy={busy}
                onRefresh={() =>
                  void perform("refresh", async () => {
                    const status = await bridge.refreshBilling();
                    toast.success("Account status refreshed");
                    if (status.entitlement?.entitled) {
                      void bridge.syncNow().catch(() => undefined);
                    }
                    return status;
                  })
                }
                onCheckout={() => void openBilling("checkout")}
                onPortal={() => void openBilling("portal")}
                onLogout={() =>
                  void perform("logout", async () => {
                    const status = await bridge.logout();
                    toast.success("Signed out");
                    return status;
                  })
                }
                onProfileChanged={(profile) => {
                  setPremium((previous) =>
                    previous?.user
                      ? { ...previous, user: { ...previous.user, ...profile } }
                      : previous,
                  );
                  // Apply the response directly so the sidebar updates now; the
                  // server's profile_changed event remains the cross-device path.
                  applyProfile(profile);
                  // The server also pushes profile_changed; refresh eagerly so the
                  // account's own identity updates in every open project now.
                  for (const projectId of currentSharedProjectIds()) {
                    void refreshProjectMembership(projectId);
                  }
                }}
              />
              <DataManagementCard
                connected
                onImportLocal={() => void importLocalWorkspace()}
                localImportBusy={busy === "import"}
                localImportDisabled={busy !== null}
              />
              <DeleteAccountLink />
            </>
          ) : (
            <>
              <CloudSyncSection
                mode={mode}
                busy={busy}
                name={name}
                email={email}
                password={password}
                resetRequested={resetRequested}
                resetMessage={resetMessage}
                onModeChange={changeMode}
                onNameChange={setName}
                onEmailChange={setEmail}
                onPasswordChange={setPassword}
                onSubmit={submitAuth}
                onResetSubmit={submitPasswordReset}
              />
              <DataManagementCard connected={false} />
            </>
          )}
        </div>
      </div>
    </PageSurface>
  );
}

function AccountSkeleton() {
  return (
    <div className="page-pad mx-auto w-full max-w-3xl lg:py-10">
      <div>
        <Skeleton className="h-2.5 w-28" />
        <Skeleton className="mt-2 h-8 w-36" />
        <Skeleton className="mt-3 h-3.5 w-full max-w-xl" />
      </div>

      <div className="mt-7 space-y-8 sm:mt-8 sm:space-y-9">
        <div>
          <Skeleton className="h-4 w-24" />
          <Skeleton className="mt-2 h-3 w-64 max-w-full" />
          <div className="mt-3 rounded-xl border border-border/70 bg-card p-5 shadow-soft sm:p-6">
            <div className="flex items-start gap-4 sm:gap-5">
              <Skeleton className="size-16 shrink-0 rounded-full sm:size-20" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-4 w-40 max-w-full" />
                <Skeleton className="h-3 w-56 max-w-full" />
                <Skeleton className="h-3 w-full max-w-md" />
              </div>
              <Skeleton className="hidden h-9 w-24 rounded-lg sm:block" />
            </div>
            <div className="mt-6 border-t border-border/70 pt-6">
              <div className="flex items-center justify-between gap-3">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
              <Skeleton className="mt-4 h-3.5 w-48 max-w-full" />
              <Skeleton className="mt-2 h-3 w-full max-w-lg" />
              <div className="mt-5 grid gap-4 border-y border-border/60 py-4 sm:grid-cols-3 sm:gap-6">
                <Skeleton className="h-8 w-24" />
                <Skeleton className="h-8 w-28" />
                <Skeleton className="h-8 w-32" />
              </div>
              <div className="mt-5 flex flex-wrap gap-2">
                <Skeleton className="h-9 w-36 rounded-lg" />
                <Skeleton className="h-9 w-32 rounded-lg" />
              </div>
            </div>
          </div>
        </div>

        <div>
          <Skeleton className="h-4 w-32" />
          <Skeleton className="mt-2 h-3 w-72 max-w-full" />
          <div className="mt-3 rounded-xl border border-border/70 bg-card p-5 shadow-soft sm:p-6">
            <div className="flex items-center gap-4">
              <Skeleton className="size-9 shrink-0 rounded-lg" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-36" />
                <Skeleton className="h-3 w-full max-w-sm" />
              </div>
              <Skeleton className="hidden h-9 w-40 rounded-lg sm:block" />
            </div>
            <div className="mt-5 border-t border-border/70 pt-5">
              <div className="flex items-center gap-4">
                <Skeleton className="size-9 shrink-0 rounded-lg" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-3 w-full max-w-xs" />
                </div>
                <Skeleton className="hidden h-9 w-40 rounded-lg sm:block" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Alert({ tone, title }: { tone: "error" | "info"; title: string }) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={
        tone === "error"
          ? "flex items-start gap-2.5 rounded-xl border border-destructive/25 bg-destructive/[0.05] px-4 py-3 text-body leading-relaxed text-destructive"
          : "flex items-start gap-2.5 rounded-xl border border-primary/20 bg-primary/[0.04] px-4 py-3 text-body leading-relaxed text-foreground/85"
      }
    >
      {tone === "error" ? (
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      ) : (
        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
      )}
      {title}
    </div>
  );
}
