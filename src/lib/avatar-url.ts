/**
 * Map premium-relative avatar paths to the local image proxy path. Callers
 * may pass local proxy paths, premium paths or external/blob URLs; the helper
 * is idempotent and treats blank strings as no image.
 */
export function localAvatarUrl(imageUrl: string | null | undefined): string | null {
  const trimmed = imageUrl?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/api/")) return trimmed;
  const prefix = "/v1/images/";
  if (trimmed.startsWith(prefix)) return `/api/images/${trimmed.slice(prefix.length)}`;
  return trimmed;
}
