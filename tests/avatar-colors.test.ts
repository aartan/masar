import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { AVATAR_PALETTE, avatarColorForUserId, selectAvatarColor } from "@/lib/avatar-colors";

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

describe("avatar-colors", () => {
  it("returns a palette colour for any user id", () => {
    const color = avatarColorForUserId("user-1");
    expect(AVATAR_PALETTE).toContainEqual(color);
  });

  it("is deterministic across calls", () => {
    expect(avatarColorForUserId("user-1")).toEqual(avatarColorForUserId("user-1"));
  });

  it("uses a curated palette of ten accessible colours with white text", () => {
    expect(AVATAR_PALETTE).toHaveLength(10);
    for (const entry of AVATAR_PALETTE) {
      expect(entry.text).toBe("text-white");
      expect(entry.background).toMatch(/^bg-\[#[0-9a-f]{6}\]$/);
    }
  });

  it("meets WCAG AA contrast with white initials", () => {
    for (const entry of AVATAR_PALETTE) {
      const match = /^bg-\[(#[0-9a-f]{6})\]$/.exec(entry.background);
      expect(match, entry.background).not.toBeNull();
      expect(contrastRatio("#ffffff", match![1]!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every palette class as a static source literal for Tailwind discovery", () => {
    const source = readFileSync(resolve(process.cwd(), "src/lib/avatar-colors.ts"), "utf8");
    for (const entry of AVATAR_PALETTE) {
      expect(source).toContain(`"${entry.background}"`);
    }
  });

  it("spreads users evenly across the palette so identical initials can differ", () => {
    const ids = Array.from({ length: 1000 }, (_, index) => `user-${index}`);
    const counts = new Map<string, number>();
    for (const id of ids) {
      const background = avatarColorForUserId(id).background;
      counts.set(background, (counts.get(background) ?? 0) + 1);
    }
    expect(counts.size).toBe(AVATAR_PALETTE.length);
    const average = ids.length / AVATAR_PALETTE.length;
    // Rendezvous hashing gives each colour an equal expected share; keep a
    // generous deterministic bound that still catches dominant buckets.
    expect(Math.max(...counts.values())).toBeLessThan(average * 1.6);
    expect(Math.min(...counts.values())).toBeGreaterThan(average * 0.5);
  });

  it("does not cluster common user ids onto one colour", () => {
    const common = ["alice", "bob", "user-grace"];
    const used = new Set(common.map((id) => avatarColorForUserId(id).background));
    expect(used.size).toBe(common.length);
  });

  it("is independent of palette ordering", () => {
    const ids = ["user-a", "user-b", "user-c", "user-d", "user-e"];
    const forward = ids.map((id) => selectAvatarColor(AVATAR_PALETTE, id));
    const reversed = ids.map((id) => selectAvatarColor([...AVATAR_PALETTE].reverse(), id));
    expect(reversed).toEqual(forward);
  });

  it("is independent of render order", () => {
    const ids = ["alice", "bob", "me", "local-user", "user-1"];
    const forward = new Map(ids.map((id) => [id, avatarColorForUserId(id)]));
    const reverse = new Map([...ids].reverse().map((id) => [id, avatarColorForUserId(id)]));
    for (const id of ids) {
      expect(reverse.get(id)).toEqual(forward.get(id));
    }
  });

  it("assigns stable colours consistently across local and online id formats", () => {
    const ids = ["local-user", "7c9e6679-7425-40de-944b-e07fc1f90ae7"];
    for (const id of ids) {
      const color = avatarColorForUserId(id);
      expect(AVATAR_PALETTE).toContainEqual(color);
      expect(avatarColorForUserId(id)).toEqual(color);
      expect(selectAvatarColor([...AVATAR_PALETTE].reverse(), id)).toEqual(color);
    }
  });

  it("only reassigns users near a newly appended colour", () => {
    const ids = Array.from({ length: 200 }, (_, index) => `stable-${index}`);
    const before = new Map(ids.map((id) => [id, selectAvatarColor(AVATAR_PALETTE, id).background]));
    const newColor = { background: "bg-[#123456]", text: "text-white" };
    const grown = [...AVATAR_PALETTE, newColor];

    for (const id of ids) {
      const after = selectAvatarColor(grown, id).background;
      // Existing users either keep their colour or move to the new one —
      // never to another existing colour.
      if (after !== newColor.background) {
        expect(after).toBe(before.get(id));
      }
    }
  });
});
