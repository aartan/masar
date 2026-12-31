/**
 * Deterministic avatar colours for initials-based user avatars.
 *
 * The colour comes from the user's stable id — never from names or initials —
 * so the same account renders the same colour across projects, tasks,
 * collaborators and devices, and two people with identical initials can land
 * on different colours.
 *
 * Selection uses consistent hashing: every palette colour carries a fixed
 * 32-bit anchor derived from its own definition, and a user maps to the
 * colour whose anchor is the nearest one at or below the hash of their id
 * (wrapping around the ring). This makes the assignment independent of
 * palette ordering, and appending a colour in a future release only
 * re-assigns users whose hash lands in the new colour's anchor interval —
 * existing users keep their colour.
 */

export interface AvatarColor {
  /** Tailwind background class for the avatar circle. */
  background: string;
  /** Foreground text class. Every palette entry pairs with white text. */
  text: string;
}

/**
 * Ten curated, accessible colours (contrast >= ~4.5:1 with white text in
 * light and dark modes). Append-only: never reorder, remove or recolour
 * existing entries, or existing users' assignments would shift.
 */
const PALETTE_HEX = [
  "#4f46e5", // indigo-600
  "#7c3aed", // violet-600
  "#c026d3", // fuchsia-600
  "#db2777", // pink-600
  "#dc2626", // red-600
  "#b45309", // amber-700
  "#15803d", // green-700
  "#0369a1", // sky-700
  "#0f766e", // teal-700
  "#be123c", // rose-700
] as const;

export const AVATAR_PALETTE: readonly AvatarColor[] = PALETTE_HEX.map((hex) => ({
  background: `bg-[${hex}]`,
  text: "text-white",
}));

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** FNV-1a 32-bit hash — small, stable and dependency-free. */
export function fnv1a(input: string): number {
  let hash = FNV_OFFSET;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return hash >>> 0;
}

/**
 * Murmur3-style finalizer. FNV-1a leaves the trailing bytes poorly mixed, so
 * ids that share a prefix (or differ in a few trailing characters) would
 * cluster on the ring; the avalanche spreads even sequential ids evenly.
 */
function avalanche(hash: number): number {
  let mixed = hash >>> 0;
  mixed ^= mixed >>> 16;
  mixed = Math.imul(mixed, 0x85ebca6b);
  mixed ^= mixed >>> 13;
  mixed = Math.imul(mixed, 0xc2b2ae35);
  mixed ^= mixed >>> 16;
  return mixed >>> 0;
}

interface PaletteEntry extends AvatarColor {
  /** Fixed position on the 32-bit ring, derived from the colour itself. */
  anchor: number;
}

/**
 * Map a user id to a palette colour. Pure and order-independent: the palette
 * is anchored by the colours' own definitions, so callers may pass any
 * arrangement of the same entries and receive identical assignments.
 */
export function selectAvatarColor(palette: readonly AvatarColor[], userId: string): AvatarColor {
  const entries: PaletteEntry[] = palette
    .map((color) => ({ ...color, anchor: avalanche(fnv1a(color.background)) }))
    .sort((left, right) => left.anchor - right.anchor);
  const hash = avalanche(fnv1a(userId));

  // Nearest anchor at or below the hash; wrap to the largest anchor when the
  // hash precedes every anchor on the ring.
  let selected = entries[entries.length - 1]!;
  for (const entry of entries) {
    if (entry.anchor <= hash) selected = entry;
    else break;
  }
  return { background: selected.background, text: selected.text };
}

/** Colour for a user's initials avatar, from their stable user id. */
export function avatarColorForUserId(userId: string): AvatarColor {
  return selectAvatarColor(AVATAR_PALETTE, userId);
}
