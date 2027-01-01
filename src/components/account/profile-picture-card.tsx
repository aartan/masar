"use client";

import * as React from "react";
import { Loader2, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/client-api";
import {
  localAvatarUrl,
  removeProfileAvatar,
  uploadProfileAvatar,
  type ClientProfile,
} from "@/lib/client-profile";
import { IMAGE_ACCEPT } from "@/lib/image-file";
import type { PremiumUser } from "@/lib/premium-types";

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
  const [pending, setPending] = React.useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<"upload" | "remove" | null>(null);
  const [confirmRemove, setConfirmRemove] = React.useState(false);

  React.useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  function selectFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Clear the value so selecting the same file again re-fires the change.
    event.target.value = "";
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    setPending(file);
  }

  function cancel() {
    setPending(null);
    setPreviewUrl(null);
  }

  async function save() {
    if (!pending) return;
    setBusy("upload");
    try {
      const profile = await uploadProfileAvatar(pending);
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

  return (
    <>
      <div className="p-5 sm:p-6">
        <div className="flex items-start gap-4 sm:gap-5">
          <UserAvatar
            name={user.name}
            userId={user.id}
            imageUrl={imageUrl}
            className="size-16 shrink-0 sm:size-20"
            fallbackClassName="text-2xl font-semibold"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
              <div className="min-w-0 pt-0.5">
                <h3 className="truncate text-lg leading-snug font-semibold tracking-[-0.02em] text-foreground">
                  {user.name}
                </h3>
                <p className="mt-0.5 truncate text-body text-muted-foreground">{user.email}</p>
              </div>
              <div className="flex shrink-0 flex-col gap-2 sm:items-end">
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                  <Button
                    variant="outline"
                    className="w-full sm:w-auto"
                    onClick={() => inputRef.current?.click()}
                    disabled={busy !== null}
                  >
                    {busy === "upload" ? (
                      <Loader2 className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Upload aria-hidden="true" />
                    )}
                    {hasPicture ? "Replace" : "Upload"}
                  </Button>
                  {hasPicture && !pending && (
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
                </div>
                {pending && (
                  <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                    <Button
                      className="w-full sm:w-auto"
                      onClick={() => void save()}
                      disabled={busy !== null}
                    >
                      {busy === "upload" && <Loader2 className="animate-spin" aria-hidden="true" />}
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
            </div>
            <p className="mt-3 max-w-xl text-xs leading-relaxed text-muted-foreground">
              {pending
                ? "New picture selected. Previewing before saving — cancel to keep your current picture."
                : "Shown next to your tasks and comments in shared projects. JPEG, PNG or WebP, up to 5 MB. Cropped to a square automatically."}
            </p>
          </div>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          className="hidden"
          aria-label="Choose a profile picture"
          disabled={busy !== null}
          onChange={selectFile}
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
