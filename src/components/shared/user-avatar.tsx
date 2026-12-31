"use client";

import { UserX } from "lucide-react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn, initials } from "@/lib/utils";

/**
 * Resolve a user's profile image or initials fallback. Deleted accounts are a
 * privacy tombstone: they always use the generic icon and never initials.
 */
export function UserAvatar({
  name,
  imageUrl,
  deleted = false,
  className,
  fallbackClassName,
}: {
  name: string | null | undefined;
  imageUrl?: string | null;
  deleted?: boolean;
  className?: string;
  fallbackClassName?: string;
}) {
  const label = deleted ? "Deleted user" : name?.trim() || "Unknown user";
  return (
    <Avatar role="img" aria-label={label} title={label} className={cn("size-5", className)}>
      {!deleted && imageUrl ? <AvatarImage src={imageUrl} alt="" /> : null}
      <AvatarFallback
        className={cn(
          "bg-muted text-[8px] font-semibold text-muted-foreground",
          deleted && "text-muted-foreground/80",
          fallbackClassName,
        )}
      >
        {deleted ? <UserX className="size-3" aria-hidden="true" /> : initials(label)}
      </AvatarFallback>
    </Avatar>
  );
}
