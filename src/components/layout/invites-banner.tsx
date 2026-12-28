"use client";

import * as React from "react";
import { Inbox, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/client-api";
import { useSharedProjects } from "@/lib/use-shared-projects";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";

interface Invite {
  id: string;
  projectId: string;
  projectName: string;
  email: string;
  role: string;
  inviterName: string;
  expiresAt: number | null;
}

/**
 * Pending project invitations, shown on the overview. Invitations are
 * fetched through the loopback proxy (which forwards to the premium API) and
 * refreshed on every sync cycle.
 */
export function InvitesBanner() {
  const { enabled } = useSharedProjects();
  const [invites, setInvites] = React.useState<Invite[] | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(() => {
    if (!enabled) return;
    api<{ invites: Invite[] }>("/api/invites")
      .then((result) => setInvites(result.invites))
      .catch(() => setInvites([]));
  }, [enabled]);

  React.useEffect(() => {
    load();
  }, [load]);

  useOnSyncComplete(load);

  async function respond(inviteId: string, action: "accept" | "decline") {
    setBusy(true);
    try {
      await api(`/api/invites/${inviteId}/${action}`, { method: "POST" });
      setInvites((current) => current?.filter((invite) => invite.id !== inviteId) ?? []);
      if (action === "accept") {
        toast.success("Invitation accepted — syncing project…", {
          description: "The shared project will appear once it finishes downloading.",
        });
      }
    } catch (error) {
      toast.error(`Could not ${action} the invitation`, {
        description: errorMessage(error),
      });
    } finally {
      setBusy(false);
    }
  }

  if (!enabled || !invites || invites.length === 0) return null;

  return (
    <section className="mx-auto mb-4 w-full max-w-[1220px]" aria-label="Project invitations">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-border/70 bg-background/95 px-4 py-3 shadow-float">
        <Inbox className="size-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1 text-[12.5px]">
          {invites.length === 1 ? (
            <p>
              <span className="font-medium">{invites[0]!.inviterName}</span> invited you to{" "}
              <span className="font-medium">{invites[0]!.projectName}</span> as {invites[0]!.role}.
            </p>
          ) : (
            <p>
              You have <span className="font-medium">{invites.length} project invitations</span>.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {busy && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
          {invites.map((invite) => (
            <React.Fragment key={invite.id}>
              <Button
                size="sm"
                className="h-7 text-[11.5px]"
                disabled={busy}
                onClick={() => void respond(invite.id, "accept")}
              >
                Accept
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-[11.5px]"
                disabled={busy}
                onClick={() => void respond(invite.id, "decline")}
              >
                Decline
              </Button>
            </React.Fragment>
          ))}
        </div>
      </div>
    </section>
  );
}
