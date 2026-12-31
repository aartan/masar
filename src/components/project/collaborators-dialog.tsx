"use client";

import * as React from "react";
import { Crown, Loader2, MailPlus, UserX } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api, errorMessage } from "@/lib/client-api";
import { coalesceLatest } from "@/lib/coalesce-latest";
import type { InviteRole } from "@/lib/server/premium-collaboration";
import { notifyAssignmentDirectoryChanged } from "@/lib/use-membership-refresh";

export interface Collaborator {
  userId: string;
  name: string;
  email: string;
  role: "owner" | "editor" | "viewer";
  /** Local proxy path to the member's profile picture, or null. */
  imageUrl?: string | null;
}

interface MembersPayload {
  members: Collaborator[];
  currentUserId: string | null;
}

/**
 * Coalesces concurrent member-list fetches per project: React StrictMode
 * double-mounting in dev, or two dialog instances, must not issue duplicate
 * requests. A trigger arriving mid-flight schedules one trailing refetch; the
 * registry entry clears as soon as the execution settles, so a failed attempt
 * never poisons later retries.
 */
function fetchMembers(projectId: string): Promise<MembersPayload> {
  return coalesceLatest(`project-members:${projectId}`, () =>
    api<MembersPayload>(`/api/projects/${projectId}/members`),
  );
}

/**
 * Project collaboration management: member list, role changes, invitations,
 * removal, leaving and ownership transfer. Every action goes through the
 * loopback proxy, which forwards to the premium API with the session token.
 */
export function CollaboratorsDialog({
  projectId,
  projectName,
  open,
  onOpenChange,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
}) {
  // Mount the content fresh on every open so state starts clean and the
  // loader shows while members load.
  if (!open) return null;
  return (
    <CollaboratorsDialogContent
      projectId={projectId}
      projectName={projectName}
      onOpenChange={onOpenChange}
      onChanged={onChanged}
    />
  );
}

function CollaboratorsDialogContent({
  projectId,
  projectName,
  onOpenChange,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
}) {
  const [members, setMembers] = React.useState<Collaborator[] | null>(null);
  const [currentUserId, setCurrentUserId] = React.useState<string | null>(null);
  const [transferTo, setTransferTo] = React.useState<string>("");
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [email, setEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<InviteRole>("editor");
  // Per-action pending states: the affected control shows a spinner and
  // disables while everything else stays responsive.
  const [removingUserId, setRemovingUserId] = React.useState<string | null>(null);
  const [leaving, setLeaving] = React.useState(false);
  // Removal is irreversible for the removed member: confirm before acting.
  const [removeTarget, setRemoveTarget] = React.useState<{
    userId: string;
    name: string;
  } | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    fetchMembers(projectId)
      .then((result) => {
        if (!cancelled) {
          setMembers(result.members);
          setCurrentUserId(result.currentUserId);
        }
      })
      .catch((error) => {
        if (!cancelled) setLoadError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const me = members?.find((member) => member.userId === currentUserId) ?? null;

  async function invite(event: React.FormEvent) {
    event.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    try {
      await api(`/api/projects/${projectId}/invites`, {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), role: inviteRole }),
      });
      setEmail("");
      toast.success("Invitation sent");
    } catch (error) {
      toast.error("Could not send invitation", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  async function changeRole(userId: string, role: InviteRole) {
    setBusy(true);
    try {
      const result = await api<{ members: Collaborator[] }>(
        `/api/projects/${projectId}/members/${userId}`,
        { method: "PATCH", body: JSON.stringify({ role }) },
      );
      setMembers(result.members);
      onChanged?.();
    } catch (error) {
      toast.error("Could not change role", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  async function remove(userId: string) {
    setRemovingUserId(userId);
    setRemoveTarget(null);
    try {
      await api(`/api/projects/${projectId}/members/${userId}`, { method: "DELETE" });
      // The server committed; drop the row locally instead of refetching the
      // whole member list (the premium round-trip made removal feel frozen).
      setMembers((current) => current?.filter((member) => member.userId !== userId) ?? null);
      notifyAssignmentDirectoryChanged(projectId);
      onChanged?.();
    } catch (error) {
      toast.error("Could not remove member", { description: errorMessage(error) });
    } finally {
      setRemovingUserId(null);
    }
  }

  async function leave() {
    setLeaving(true);
    try {
      await api(`/api/projects/${projectId}/members/${me!.userId}`, { method: "DELETE" });
      onOpenChange(false);
      onChanged?.();
      toast.success(`You left ${projectName}`);
    } catch (error) {
      toast.error("Could not leave the project", { description: errorMessage(error) });
    } finally {
      setLeaving(false);
    }
  }

  async function transfer(newOwnerUserId: string) {
    setBusy(true);
    try {
      const result = await api<{ members: Collaborator[] }>(`/api/projects/${projectId}/transfer`, {
        method: "POST",
        body: JSON.stringify({ newOwnerUserId }),
      });
      setMembers(result.members);
      setTransferTo("");
      onChanged?.();
      toast.success("Ownership transferred");
    } catch (error) {
      toast.error("Could not transfer ownership", { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  const owner = members?.find((member) => member.role === "owner") ?? null;

  return (
    <>
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Collaborators</DialogTitle>
            <DialogDescription>
              Invite people to {projectName} and manage their access.
            </DialogDescription>
          </DialogHeader>

          {loadError ? (
            <p className="py-6 text-center text-[12.5px] text-muted-foreground">{loadError}</p>
          ) : members === null ? (
            <div className="flex items-center justify-center gap-2 py-8 text-[12.5px] text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading members…
            </div>
          ) : (
            <>
              <ul className="scrollbar-thin max-h-64 space-y-1 overflow-y-auto pr-1">
                {members.map((member) => (
                  <li
                    key={member.userId}
                    className="flex items-center gap-2 rounded-lg px-2 py-1.5"
                  >
                    <UserAvatar
                      name={member.name}
                      userId={member.userId}
                      imageUrl={member.imageUrl}
                      className="size-7 shrink-0"
                      fallbackClassName="text-[11px]"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 truncate text-[12.5px] font-medium">
                        {member.name}
                        {member.role === "owner" && (
                          <Crown className="size-3 shrink-0 text-amber-500" aria-label="Owner" />
                        )}
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">{member.email}</p>
                    </div>
                    {owner?.userId === me?.userId && member.role !== "owner" ? (
                      <Select
                        value={member.role}
                        onValueChange={(role) => void changeRole(member.userId, role as InviteRole)}
                        disabled={busy || removingUserId === member.userId}
                      >
                        <SelectTrigger
                          className="h-7 w-[92px] text-[11.5px]"
                          aria-label={`Role for ${member.name}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="editor">Editor</SelectItem>
                          <SelectItem value="viewer">Viewer</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="w-[92px] text-right text-[11px] text-muted-foreground capitalize">
                        {member.role}
                      </span>
                    )}
                    {owner?.userId === me?.userId && member.role !== "owner" && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Remove ${member.name}`}
                        title={`Remove ${member.name}`}
                        disabled={removingUserId === member.userId}
                        onClick={() =>
                          setRemoveTarget({ userId: member.userId, name: member.name })
                        }
                        className="text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                      >
                        {removingUserId === member.userId ? (
                          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <UserX className="size-3.5" aria-hidden="true" />
                        )}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>

              {owner?.userId === me?.userId && (
                <form onSubmit={invite} className="mt-3 border-t border-border/60 pt-3">
                  <p className="mb-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                    Invite by email
                  </p>
                  <div className="flex gap-2">
                    <Input
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="name@example.com"
                      className="h-8 text-[12.5px]"
                      aria-label="Invitee email"
                    />
                    <Select
                      value={inviteRole}
                      onValueChange={(role) => setInviteRole(role as InviteRole)}
                      disabled={busy}
                    >
                      <SelectTrigger
                        className="h-8 w-[96px] text-[11.5px]"
                        aria-label="Invite role"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="editor">Editor</SelectItem>
                        <SelectItem value="viewer">Viewer</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      type="submit"
                      size="sm"
                      className="h-8 text-[11.5px]"
                      disabled={busy || !email.trim()}
                    >
                      <MailPlus className="size-3.5" />
                      Invite
                    </Button>
                  </div>
                </form>
              )}

              {owner?.userId === me?.userId &&
                owner &&
                members.some((member) => member.role !== "owner") && (
                  <div className="mt-3 border-t border-border/60 pt-3">
                    <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                      Transfer ownership
                    </p>
                    <div className="flex gap-2">
                      <Select value={transferTo} onValueChange={setTransferTo} disabled={busy}>
                        <SelectTrigger className="h-8 flex-1 text-[11.5px]" aria-label="New owner">
                          <SelectValue placeholder="Choose a new owner" />
                        </SelectTrigger>
                        <SelectContent>
                          {members
                            .filter((member) => member.role !== "owner")
                            .map((member) => (
                              <SelectItem key={member.userId} value={member.userId}>
                                {member.name}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 text-[11.5px]"
                        disabled={busy || !transferTo}
                        onClick={() => void transfer(transferTo)}
                      >
                        Transfer
                      </Button>
                    </div>
                    <p className="mt-1.5 text-[11px] text-muted-foreground/70">
                      The new owner takes over immediately; you become an editor.
                    </p>
                  </div>
                )}

              {me && me.role !== "owner" && (
                <div className="mt-3 border-t border-border/60 pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={leaving}
                    onClick={() => void leave()}
                  >
                    {leaving && (
                      <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                    )}
                    Leave project
                  </Button>
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(next) => {
          if (!next) setRemoveTarget(null);
        }}
        title={`Remove ${removeTarget?.name ?? "member"}?`}
        description={`${
          removeTarget?.name ?? "They"
        } will lose access to this project immediately. Their unsaved changes stay on their device.`}
        confirmLabel="Remove"
        onConfirm={() => {
          if (removeTarget) void remove(removeTarget.userId);
        }}
      />
    </>
  );
}
