"use client";

import * as React from "react";
import { UserX } from "lucide-react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { avatarColorForUserId } from "@/lib/avatar-colors";
import { cn, initials } from "@/lib/utils";

type ImageStatus = "loading" | "loaded" | "error" | "none";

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
  const [imageStatus, setImageStatus] = React.useState<ImageStatus>(src ? "loading" : "none");

  return (
    <Avatar role="img" aria-label={label} title={label} className={cn("size-5", className)}>
      {src ? (
        <AvatarImage
          src={src}
          alt=""
          onLoadingStatusChange={(status) => {
            if (status === "loading" || status === "loaded" || status === "error") {
              setImageStatus(status);
            }
          }}
        />
      ) : null}
      {imageStatus === "loading" ? (
        <span
          data-slot="avatar-placeholder"
          aria-hidden="true"
          className="shimmer size-full rounded-full bg-foreground/[0.06]"
        />
      ) : null}
      {imageStatus === "none" || imageStatus === "error" ? (
        <AvatarFallback
          className={cn(
            color
              ? `${color.background} text-[8px] font-semibold ${color.text}`
              : "bg-muted text-[8px] font-semibold text-muted-foreground",
            deleted && "text-muted-foreground/80",
            fallbackClassName,
          )}
        >
          {deleted ? <UserX className="size-3" aria-hidden="true" /> : initials(label)}
        </AvatarFallback>
      ) : null}
    </Avatar>
  );
}

/**
 * Resolve a user's profile image or initials fallback. While an existing
 * picture loads, a neutral placeholder is shown instead of initials; the
 * picture appears only after a successful load, and failures reveal the
 * deterministic fallback. The fallback colour is derived from the user's
 * stable id — never from names or initials — so the same account renders the
 * same colour everywhere and identical initials can still be told apart.
 * Deleted accounts are a privacy tombstone: they always use the generic icon,
 * never initials, never a picture and never a palette colour.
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
  const color = !deleted && userId ? avatarColorForUserId(userId) : null;
  const src = !deleted && imageUrl ? imageUrl : null;

  return (
    <AvatarFrame
      // A new source gets a fresh loading state, so replacements never expose
      // the previous picture and removals immediately reveal the fallback.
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
