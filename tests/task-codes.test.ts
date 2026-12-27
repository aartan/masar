import { describe, expect, it } from "vitest";

import {
  BASE_TASK_CODE_LENGTH,
  TASK_CODE_ALPHABET,
  TASK_CODE_PREFIX,
  availableTaskCode,
  canonicalTaskCodes,
  deriveTaskCode,
  formatTaskCode,
  isTaskCode,
  normalizeTaskCode,
  planTaskCodeWrites,
} from "@/lib/server/task-codes";

const GOLDEN_UUID = "00000000-0000-4000-8000-000000000001";
const SECOND_UUID = "3f2a9c1e-6b4d-4a8e-9c0f-2d5e7a1b3c4d";

function expectCrockford(code: string) {
  for (const char of code) {
    expect(TASK_CODE_ALPHABET).toContain(char);
  }
}

describe("deriveTaskCode", () => {
  it("is deterministic and pins the SHA-256 Crockford base32 derivation", () => {
    expect(deriveTaskCode(GOLDEN_UUID)).toBe("27JS9X");
    expect(deriveTaskCode(SECOND_UUID)).toBe("9BW5WA");
    expect(deriveTaskCode(GOLDEN_UUID)).toBe(deriveTaskCode(GOLDEN_UUID));
  });

  it("extends by taking more characters of the same hash", () => {
    expect(deriveTaskCode(GOLDEN_UUID, 9)).toBe("27JS9X41J");
    expect(deriveTaskCode(GOLDEN_UUID, 12)).toBe("27JS9X41JP61");
    expect(deriveTaskCode(GOLDEN_UUID, 9).startsWith(deriveTaskCode(GOLDEN_UUID))).toBe(true);
  });

  it("only uses Crockford base32 characters (no I, L, O, U)", () => {
    for (let index = 0; index < 200; index += 1) {
      const code = deriveTaskCode(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
      expect(code).toHaveLength(BASE_TASK_CODE_LENGTH);
      expectCrockford(code);
      expect(code).not.toMatch(/[ILOU]/);
    }
  });

  it("produces different codes for different task ids", () => {
    expect(deriveTaskCode(GOLDEN_UUID)).not.toBe(deriveTaskCode(SECOND_UUID));
  });
});

describe("formatTaskCode", () => {
  it("prefixes the stored code with MAS-", () => {
    expect(TASK_CODE_PREFIX).toBe("MAS-");
    expect(formatTaskCode("K7F291")).toBe("MAS-K7F291");
    expect(formatTaskCode("K7F2914XQ")).toBe("MAS-K7F2914XQ");
  });
});

describe("isTaskCode", () => {
  it("accepts derived codes of every length and rejects malformed values", () => {
    expect(isTaskCode(deriveTaskCode(GOLDEN_UUID))).toBe(true);
    expect(isTaskCode(deriveTaskCode(GOLDEN_UUID, 9))).toBe(true);
    expect(isTaskCode(deriveTaskCode(GOLDEN_UUID, 12))).toBe(true);
    expect(isTaskCode("K7F29")).toBe(false);
    expect(isTaskCode("k7f291")).toBe(false);
    expect(isTaskCode("K7F29I")).toBe(false);
    expect(isTaskCode("K7F291-4XQ")).toBe(false);
    expect(isTaskCode("MAS-K7F291")).toBe(false);
    expect(isTaskCode(null)).toBe(false);
    expect(isTaskCode(undefined)).toBe(false);
  });
});

describe("normalizeTaskCode", () => {
  it("is case-insensitive and strips the MAS prefix", () => {
    expect(normalizeTaskCode("MAS-K7F291")).toBe("K7F291");
    expect(normalizeTaskCode("mas-k7f291")).toBe("K7F291");
    expect(normalizeTaskCode("Mas-K7f291")).toBe("K7F291");
  });

  it("tolerates omitted separators and surrounding whitespace", () => {
    expect(normalizeTaskCode("  mas k7f291 ")).toBe("K7F291");
    expect(normalizeTaskCode("k7f-291")).toBe("K7F291");
    expect(normalizeTaskCode("K7F291")).toBe("K7F291");
    expect(normalizeTaskCode("MASK7F291")).toBe("K7F291");
  });

  it("preserves extended identifiers", () => {
    expect(normalizeTaskCode("MAS-K7F291-4XQ")).toBe("K7F2914XQ");
    expect(normalizeTaskCode("mas-k7f2914xq")).toBe("K7F2914XQ");
  });
});

/** Fake derivation: a per-id 6-char base plus a per-id tail filling any length. */
function collidingDerive() {
  return (id: string, length = 6) => {
    const base = id.toUpperCase().padEnd(6, "0").slice(0, 6);
    const suffix = id
      .toUpperCase()
      .repeat(length)
      .slice(0, length - 6);
    return (base + suffix).slice(0, length);
  };
}

describe("availableTaskCode", () => {
  it("returns the base derivation when free", () => {
    const derive = collidingDerive();
    expect(availableTaskCode("x", new Set(), derive)).toBe("X00000");
  });

  it("extends past every taken length", () => {
    const derive = collidingDerive();
    const base = derive("x", 6);
    expect(availableTaskCode("x", new Set([base]), derive)).toBe(derive("x", 9));
    expect(availableTaskCode("x", new Set([base, derive("x", 9)]), derive)).toBe(derive("x", 12));
  });
});

describe("canonicalTaskCodes", () => {
  it("gives the colliding pair to the smaller UUID in ascending order regardless of input order", () => {
    const sameSix = (id: string, length = 6) =>
      `K7F291${id.toUpperCase().repeat(length)}`.slice(0, length);
    expect(sameSix("a", 6)).toBe(sameSix("b", 6));

    const forward = canonicalTaskCodes(["b", "a"], sameSix);
    const reverse = canonicalTaskCodes(["a", "b"], sameSix);

    const expected = new Map([
      ["a", sameSix("a", 6)],
      ["b", sameSix("b", 9)],
    ]);
    expect(forward).toEqual(expected);
    expect(reverse).toEqual(expected);
  });

  it("assigns distinct codes to non-colliding ids", () => {
    const derive = (id: string, length = 6) =>
      `${id.toUpperCase().padEnd(6, "Z")}`.slice(0, length);
    const result = canonicalTaskCodes(["x", "y"], derive);
    expect(result.get("x")).toBe("XZZZZZ");
    expect(result.get("y")).toBe("YZZZZZ");
  });

  it("extends all but the smallest UUID in a three-way collision", () => {
    const derive = (id: string, length = 6) =>
      length === 6 ? "K7F291" : `K7F291${id.toUpperCase().repeat(3)}`.slice(0, length);

    const result = canonicalTaskCodes(["c", "a", "b"], derive);
    expect(result.get("a")).toBe("K7F291");
    expect(result.get("b")).toBe(derive("b", 9));
    expect(result.get("c")).toBe(derive("c", 9));
    expect(new Set(result.values()).size).toBe(3);
  });

  it("recurses to 12 chars when 9-char derivations collide too", () => {
    const derive = (id: string, length = 6) =>
      length === 6 ? "K7F291" : length === 9 ? "K7F291XXX" : `K7F291XXX${id.toUpperCase()}Z`;

    const result = canonicalTaskCodes(["c", "a", "b"], derive);
    expect(result.get("a")).toBe("K7F291");
    expect(result.get("b")).toBe("K7F291XXX");
    expect(result.get("c")).toBe(derive("c", 12));
  });

  it("assigns nothing for an empty group", () => {
    expect(canonicalTaskCodes([]).size).toBe(0);
  });
});

/** Applies writes one at a time, failing if any step would violate the unique index. */
function simulateWrites(
  current: Map<string, string | null>,
  writes: Array<{ id: string; code: string }>,
): void {
  const owner = new Map<string, string>();
  for (const [id, code] of current) {
    if (code) owner.set(code, id);
  }
  for (const write of writes) {
    const holder = owner.get(write.code);
    if (holder && holder !== write.id) {
      throw new Error(`unique violation: ${write.code} held by ${holder}, writing ${write.id}`);
    }
    const previous = current.get(write.id);
    if (previous) owner.delete(previous);
    owner.set(write.code, write.id);
    current.set(write.id, write.code);
  }
}

describe("planTaskCodeWrites", () => {
  it("emits nothing when final codes match current codes", () => {
    const writes = planTaskCodeWrites(
      new Map([
        ["a", "K7F291"],
        ["b", "K7F291AAA"],
      ]),
      new Map([
        ["a", "K7F291"],
        ["b", "K7F291AAA"],
      ]),
    );
    expect(writes).toEqual([]);
  });

  it("emits writes only for changed tasks", () => {
    const writes = planTaskCodeWrites(
      new Map([
        ["a", "K7F291AAA"],
        ["b", "K7F291"],
        ["c", null],
      ]),
      new Map([
        ["a", "K7F291"],
        ["b", "K7F291BBB"],
        ["c", "9BW5WA"],
      ]),
    );
    expect(writes).toHaveLength(3);
    expect(writes.map((write) => write.id).sort()).toEqual(["a", "b", "c"]);
  });

  it("frees a contested code before writing it to the canonical owner", () => {
    const current = new Map<string, string | null>([
      ["small", "K7F291AAA"],
      ["large", "K7F291"],
    ]);
    const writes = planTaskCodeWrites(
      current,
      new Map([
        ["small", "K7F291"],
        ["large", "K7F291BBB"],
      ]),
    );
    expect(writes.findIndex((write) => write.id === "large")).toBeLessThan(
      writes.findIndex((write) => write.id === "small"),
    );
    simulateWrites(
      new Map<string, string | null>([
        ["small", "K7F291AAA"],
        ["large", "K7F291"],
      ]),
      writes,
    );
  });

  it("resolves swap cycles through a temporary derivation without violating uniqueness", () => {
    const current = new Map<string, string | null>([
      ["a", "K7F291AAA"],
      ["b", "K7F291"],
    ]);
    const writes = planTaskCodeWrites(
      current,
      new Map([
        ["a", "K7F291"],
        ["b", "K7F291AAA"],
      ]),
    );
    simulateWrites(
      new Map<string, string | null>([
        ["a", "K7F291AAA"],
        ["b", "K7F291"],
      ]),
      writes,
    );
    expect(writes).toHaveLength(3);
    expect(writes.some((write) => write.code.length > 12)).toBe(true);
    // Final state matches the requested assignment.
    const finalA = writes.filter((write) => write.id === "a").at(-1)?.code;
    const finalB = writes.filter((write) => write.id === "b").at(-1)?.code;
    expect(finalA).toBe("K7F291");
    expect(finalB).toBe("K7F291AAA");
  });
});
