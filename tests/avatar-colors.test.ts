import { describe, expect, it } from "vitest";

import { AVATAR_PALETTE, avatarColorForUserId, selectAvatarColor } from "@/lib/avatar-colors";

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

  it("spreads users across the palette so identical initials can differ", () => {
    const ids = Array.from({ length: 200 }, (_, index) => `user-${index}`);
    const used = new Set(ids.map((id) => avatarColorForUserId(id).background));
    expect(used.size).toBeGreaterThan(1);
    // With 200 users across 10 colours, nearly the whole palette is used.
    expect(used.size).toBeGreaterThanOrEqual(8);
  });

  it("is independent of palette ordering", () => {
    const ids = ["user-a", "user-b", "user-c", "user-d", "user-e"];
    const forward = ids.map((id) => selectAvatarColor(AVATAR_PALETTE, id));
    const reversed = ids.map((id) => selectAvatarColor([...AVATAR_PALETTE].reverse(), id));
    expect(reversed).toEqual(forward);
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
