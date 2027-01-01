"use client";

import * as React from "react";
import { Camera, Loader2, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/client-api";
import {
  AVATAR_IMAGE_ACCEPT,
  AVATAR_INVALID_MESSAGE,
  localAvatarUrl,
  removeProfileAvatar,
  uploadProfileAvatar,
  validateProfileAvatarFile,
  type ClientProfile,
} from "@/lib/client-profile";
import type { PremiumUser } from "@/lib/premium-types";

/** One logical upload attempt; retries reuse it, new selections rotate it. */
function createUploadAttemptKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `avatar-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Profile identity and picture controls for the connected account. The parent
 * owns the premium status and receives every successful profile change so the
 * avatar updates immediately everywhere.
 */
export function ProfilePictureCard({
  user,
  onProfileChanged,
}: {
  user: PremiumUser;
  onProfileChanged: (profile: ClientProfile) => void;
}) {
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const selectionRef = React.useRef(0);
  const messageId = React.useId();
  const [pending, setPending] = React.useState<File | null>(null);
  const [uploadKey, setUploadKey] = React.useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<"upload" | "remove" | null>(null);
  const [confirmRemove, setConfirmRemove] = React.useState(false);

  React.useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  React.useEffect(() => {
    return () => {
      selectionRef.current += 1;
    };
  }, []);

  async function selectFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Clear the value so selecting the same file again re-fires the change.
    event.target.value = "";
    if (!file) return;

    const selection = selectionRef.current + 1;
    selectionRef.current = selection;
    setFileError(null);

    const validation = await validateProfileAvatarFile(file).catch(() => ({
      ok: false as const,
      message: AVATAR_INVALID_MESSAGE,
    }));
    if (selectionRef.current !== selection) return;

    if (!validation.ok) {
      setFileError(validation.message);
      return;
    }

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(validation.file));
    setPending(validation.file);
    setUploadKey(createUploadAttemptKey());
  }

  function cancel() {
    selectionRef.current += 1;
    setPending(null);
    setUploadKey(null);
    setPreviewUrl(null);
    setFileError(null);
  }

  async function save() {
    if (!pending) return;
    selectionRef.current += 1;
    setFileError(null);
    setBusy("upload");
    try {
      const profile = await uploadProfileAvatar(
        pending,
        uploadKey ? { idempotencyKey: uploadKey } : {},
      );
      onProfileChanged(profile);
      cancel();
      toast.success("Profile picture updated");
    } catch (error) {
      toast.error("Could not upload your profile picture", {
        description: errorMessage(error),
      });
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy("remove");
    try {
      const profile = await removeProfileAvatar();
      onProfileChanged(profile);
      setConfirmRemove(false);
      setUploadKey(null);
      setFileError(null);
      toast.success("Profile picture removed");
    } catch (error) {
      toast.error("Could not remove your profile picture", {
        description: errorMessage(error),
      });
    } finally {
      setBusy(null);
    }
  }

  const hasPicture = Boolean(user.imageUrl);
  const imageUrl = pending ? previewUrl : localAvatarUrl(user.imageUrl);
  const triggerLabel = pending
    ? "Choose a different profile picture"
    : hasPicture
      ? "Change profile picture"
      : "Upload profile picture";
  const showActions = pending || hasPicture;
  const message = fileError ?? (pending ? "New picture selected." : null);

  return (
    <>
      <div className="p-5 sm:p-6">
        <div className="flex items-start gap-4 sm:gap-5">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy !== null}
            aria-label={triggerLabel}
            aria-busy={busy === "upload"}
            aria-describedby={message ? messageId : undefined}
            className="group relative shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-60"
          >
            <UserAvatar
              name={user.name}
              userId={user.id}
              imageUrl={imageUrl}
              className="size-16 shrink-0 sm:size-20"
              fallbackClassName="text-2xl font-semibold"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-full bg-foreground/0 transition-colors duration-150 group-hover:bg-foreground/10 group-focus-visible:bg-foreground/10 group-active:bg-foreground/15"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-0.5 -bottom-0.5 grid size-5 place-items-center rounded-full border border-border bg-card text-muted-foreground shadow-sm ring-2 ring-card transition-colors duration-150 group-hover:border-primary group-hover:bg-primary group-hover:text-primary-foreground group-focus-visible:border-primary group-focus-visible:bg-primary group-focus-visible:text-primary-foreground sm:size-6"
            >
              {busy === "upload" ? (
                <Loader2 className="size-3 animate-spin sm:size-3.5" />
              ) : (
                <Camera className="size-3 sm:size-3.5" />
              )}
            </span>
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
              <div className="min-w-0 pt-0.5">
                <h3 className="truncate text-lg leading-snug font-semibold tracking-[-0.02em] text-foreground">
                  {user.name}
                </h3>
                <p className="mt-0.5 truncate text-body text-muted-foreground">{user.email}</p>
              </div>
              {showActions && (
                <div className="flex shrink-0 flex-col gap-2 sm:items-end">
                  {!pending && hasPicture && (
                    <Button
                      variant="outline"
                      className="w-full sm:w-auto"
                      onClick={() => setConfirmRemove(true)}
                      disabled={busy !== null}
                    >
                      {busy === "remove" ? (
                        <Loader2 className="animate-spin" aria-hidden="true" />
                      ) : (
                        <Trash2 aria-hidden="true" />
                      )}
                      Remove
                    </Button>
                  )}
                  {pending && (
                    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                      <Button
                        className="w-full sm:w-auto"
                        onClick={() => void save()}
                        disabled={busy !== null}
                      >
                        {busy === "upload" && (
                          <Loader2 className="animate-spin" aria-hidden="true" />
                        )}
                        Save picture
                      </Button>
                      <Button
                        variant="ghost"
                        className="w-full sm:w-auto"
                        onClick={cancel}
                        disabled={busy !== null}
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
            {fileError ? (
              <p
                id={messageId}
                role="alert"
                className="mt-3 flex items-start gap-1.5 text-xs leading-relaxed text-destructive"
              >
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{fileError}</span>
              </p>
            ) : pending ? (
              <p
                id={messageId}
                role="status"
                className="mt-3 text-xs leading-relaxed text-muted-foreground"
              >
                New picture selected.
              </p>
            ) : null}
          </div>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={AVATAR_IMAGE_ACCEPT}
          className="hidden"
          aria-label="Choose a profile picture"
          disabled={busy !== null}
          onChange={(event) => void selectFile(event)}
        />
      </div>
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove profile picture?"
        description="Your picture is removed for everyone and your initials are shown instead."
        confirmLabel="Remove picture"
        onConfirm={() => void remove()}
        loading={busy === "remove"}
      />
    </>
  );
}
