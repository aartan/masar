"use client";

import { UserX } from "lucide-react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { avatarColorForUserId } from "@/lib/avatar-colors";
import { localAvatarUrl } from "@/lib/avatar-url";
import { cn, initials } from "@/lib/utils";

interface AvatarFrameProps {
  label: string;
  src: string | null;
  deleted: boolean;
  color: { background: string; text: string } | null;
  className?: string;
  fallbackClassName?: string;
}

function AvatarFrame({
  label,
  src,
  deleted,
  color,
  className,
  fallbackClassName,
}: AvatarFrameProps) {
  return (
    <Avatar role="img" aria-label={label} title={label} className={cn("size-5", className)}>
      {src ? <AvatarImage src={src} alt="" /> : null}
      <AvatarFallback
        className={cn(
          color
            ? `${color.background} text-2xs font-semibold ${color.text}`
            : "bg-muted text-2xs font-semibold text-muted-foreground",
          fallbackClassName,
        )}
      >
        {deleted ? <UserX className="size-3" aria-hidden="true" /> : initials(label)}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * Resolve a user's profile image or initials fallback. While an existing
 * picture loads, the initials fallback is shown; the picture replaces it
 * only after a successful load, and failures keep the deterministic fallback.
 * The fallback colour is derived from the user's stable id — never from names
 * or initials — so the same account renders the same colour everywhere and
 * identical initials can still be told apart. Deleted accounts are a privacy
 * tombstone: they always use the generic icon, never initials, never a picture
 * and never a palette colour.
 */
export function UserAvatar({
  name,
  imageUrl,
  deleted = false,
  userId,
  className,
  fallbackClassName,
}: {
  name: string | null | undefined;
  imageUrl?: string | null;
  deleted?: boolean;
  /** Stable account id; drives the deterministic fallback colour. */
  userId?: string | null;
  className?: string;
  fallbackClassName?: string;
}) {
  const label = deleted ? "Deleted user" : name?.trim() || "Unknown user";
  const stableUserId = typeof userId === "string" ? userId.trim() : "";
  const color = !deleted && stableUserId ? avatarColorForUserId(stableUserId) : null;
  // Normalise here so every surface gets the same local/online behaviour,
  // regardless of whether its data was rewritten by the server or came from
  // the premium account payload.
  const src = deleted ? null : localAvatarUrl(imageUrl);

  return (
    <AvatarFrame
      // A new source gets fresh image-loading state, so replacements show
      // initials rather than the previous picture and removals reveal the
      // fallback immediately.
      key={src ?? (deleted ? "deleted" : "fallback")}
      label={label}
      src={src}
      deleted={deleted}
      color={color}
      className={className}
      fallbackClassName={fallbackClassName}
    />
  );
}
