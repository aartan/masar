"use client";

import { UserX } from "lucide-react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { avatarColorForUserId } from "@/lib/avatar-colors";
import { cn, initials } from "@/lib/utils";

/**
 * Resolve a user's profile image or initials fallback. The fallback colour is
 * deterministic from the user's stable id — never from names or initials — so
 * the same account renders the same colour everywhere and identical initials
 * can still be told apart. Deleted accounts are a privacy tombstone: they
 * always use the generic icon, never initials, never a picture and never a
 * palette colour.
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
  return (
    <Avatar
      // Radix keeps its loaded state across image removals; remount when the
      // source changes so replaced pictures load and removals reveal initials.
      key={deleted ? "deleted" : (imageUrl ?? "fallback")}
      role="img"
      aria-label={label}
      title={label}
      className={cn("size-5", className)}
    >
      {!deleted && imageUrl ? <AvatarImage src={imageUrl} alt="" /> : null}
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
    </Avatar>
  );
}
