/**
 * Deterministic avatar colours for initials-based user avatars.
 *
 * The colour comes from the user's stable id — never from names or initials —
 * so the same account renders the same colour across projects, tasks,
 * collaborators and devices, and two people with identical initials can land
 * on different colours.
 *
 * Selection uses rendezvous (highest-random-weight) hashing: each user id is
 * hashed together with each palette colour's own definition, and the highest
 * score wins. This gives every colour an equal share of the id space,
 * independent of palette ordering. Appending a colour in a future release
 * only keeps a user's existing colour or moves them to the new colour.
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
 *
 * Every class must stay a complete literal string: Tailwind v4 discovers
 * utilities by scanning source text, so constructing `bg-[${hex}]` at runtime
 * would omit the rules from the stylesheet and leave fallback avatars
 * transparent.
 */
export const AVATAR_PALETTE: readonly AvatarColor[] = [
  { background: "bg-[#4f46e5]", text: "text-white" }, // indigo-600
  { background: "bg-[#7c3aed]", text: "text-white" }, // violet-600
  { background: "bg-[#c026d3]", text: "text-white" }, // fuchsia-600
  { background: "bg-[#db2777]", text: "text-white" }, // pink-600
  { background: "bg-[#dc2626]", text: "text-white" }, // red-600
  { background: "bg-[#b45309]", text: "text-white" }, // amber-700
  { background: "bg-[#15803d]", text: "text-white" }, // green-700
  { background: "bg-[#0369a1]", text: "text-white" }, // sky-700
  { background: "bg-[#0f766e]", text: "text-white" }, // teal-700
  { background: "bg-[#be123c]", text: "text-white" }, // rose-700
];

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

/**
 * Map a user id to a palette colour. Pure and order-independent: each colour
 * is scored independently by hashing the user id with the colour's own
 * definition, so callers may pass any arrangement of the same entries and
 * receive identical assignments.
 */
export function selectAvatarColor(palette: readonly AvatarColor[], userId: string): AvatarColor {
  let selected: AvatarColor | null = null;
  let bestScore = -1;

  for (const color of palette) {
    const score = avalanche(fnv1a(`${userId}\u0000${color.background}`));
    if (
      selected === null ||
      score > bestScore ||
      (score === bestScore && color.background > selected.background)
    ) {
      selected = color;
      bestScore = score;
    }
  }

  if (!selected) {
    throw new Error("Avatar palette must contain at least one colour.");
  }
  return { background: selected.background, text: selected.text };
}

/** Colour for a user's initials avatar, from their stable user id. */
export function avatarColorForUserId(userId: string): AvatarColor {
  return selectAvatarColor(AVATAR_PALETTE, userId);
}
