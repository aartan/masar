export function SpaceDescription({ description }: { description: string | null | undefined }) {
  if (!description) return null;
  return <p className="mt-1 max-w-2xl truncate text-xs text-muted-foreground">{description}</p>;
}
