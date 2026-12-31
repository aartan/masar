"use client";

import * as React from "react";
import { Image as ImageIcon, Loader2, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { errorMessage } from "@/lib/client-api";
import {
  localAvatarUrl,
  removeProfileAvatar,
  uploadProfileAvatar,
  type ClientProfile,
} from "@/lib/client-profile";
import { IMAGE_ACCEPT } from "@/lib/image-file";
import type { PremiumUser } from "@/lib/premium-types";
import { cn } from "@/lib/utils";

/**
 * Profile picture management for the connected premium account: view the
 * current picture, preview a new selection, save or cancel, replace and
 * remove. The parent owns the premium status and receives every successful
 * profile change so the avatar updates immediately everywhere.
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
    <Card className="mt-6">
      <CardHeader className="gap-2">
        <CardTitle className="flex items-center gap-2">
          <ImageIcon className="size-4 text-primary" aria-hidden="true" />
          Profile picture
        </CardTitle>
        <CardDescription>Shown next to your tasks and comments in shared projects.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center gap-4">
          <UserAvatar
            name={user.name}
            userId={user.id}
            imageUrl={imageUrl}
            className={cn("size-16 shrink-0", pending && "opacity-90")}
            fallbackClassName="text-[22px]"
          />
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => inputRef.current?.click()}
                disabled={busy !== null}
              >
                {busy === "upload" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Upload className="size-3.5" />
                )}
                {hasPicture ? "Replace" : "Upload"}
              </Button>
              {hasPicture && !pending && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmRemove(true)}
                  disabled={busy !== null}
                >
                  {busy === "remove" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="size-3.5" />
                  )}
                  Remove
                </Button>
              )}
            </div>
            {pending && (
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => void save()} disabled={busy !== null}>
                  Save picture
                </Button>
                <Button variant="ghost" size="sm" onClick={cancel} disabled={busy !== null}>
                  Cancel
                </Button>
              </div>
            )}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              JPEG, PNG or WebP, up to 5 MB. Cropped to a square automatically.
            </p>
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
      </CardContent>
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove profile picture?"
        description="Your picture is removed for everyone and your initials are shown instead."
        confirmLabel="Remove picture"
        onConfirm={() => void remove()}
        loading={busy === "remove"}
      />
    </Card>
  );
}
