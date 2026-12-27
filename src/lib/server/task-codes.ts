import { createHash } from "node:crypto";

/**
 * Human-readable task identifiers: `MAS-K7F291`.
 *
 * The stored code is the bare Crockford Base32 string; `MAS-` is formatting.
 * Derivation is a pure function of the task UUID (SHA-256 → Crockford base32),
 * so every device computes the same candidate code offline with no counters.
 * Collisions are resolved by taking more characters of the same hash:
 * 6 → 9 → 12. See `spec/SPEC-task-identifiers.md`.
 */
export const TASK_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const TASK_CODE_PREFIX = "MAS-";
export const BASE_TASK_CODE_LENGTH = 6;

const CODE_LENGTH_STEP = 3;
/** Base32 of a 256-bit digest is 52 characters — the longest derivable code. */
const MAX_DERIVABLE_CODE_LENGTH = 52;

export type TaskCodeDerive = (taskId: string, length?: number) => string;

function encodeCrockford(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += TASK_CODE_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += TASK_CODE_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function deriveTaskCode(taskId: string, length: number = BASE_TASK_CODE_LENGTH): string {
  if (!Number.isInteger(length) || length < 1 || length > MAX_DERIVABLE_CODE_LENGTH) {
    throw new RangeError(`Invalid task code length: ${length}`);
  }
  const digest = createHash("sha256").update(taskId, "utf8").digest();
  return encodeCrockford(digest).slice(0, length);
}

export function formatTaskCode(code: string): string {
  return `${TASK_CODE_PREFIX}${code}`;
}

const BARE_CODE_PATTERN = new RegExp(
  `^[${TASK_CODE_ALPHABET}]{${BASE_TASK_CODE_LENGTH},${MAX_DERIVABLE_CODE_LENGTH}}$`,
);

/** Whether an untrusted value (e.g. a sync payload field) is a well-formed stored code. */
export function isTaskCode(value: unknown): value is string {
  return typeof value === "string" && BARE_CODE_PATTERN.test(value);
}

/**
 * Tolerant lookup normalization: case-insensitive, strips the `mas` prefix and
 * any hyphens/spaces. Returns the bare uppercase stored-code form.
 */
export function normalizeTaskCode(input: string): string {
  const compact = input
    .trim()
    .replace(/[\s-]+/g, "")
    .toUpperCase();
  return compact.startsWith("MAS") ? compact.slice(3) : compact;
}

function derivableLengths(): number[] {
  const lengths: number[] = [];
  for (
    let length = BASE_TASK_CODE_LENGTH;
    length < MAX_DERIVABLE_CODE_LENGTH;
    length += CODE_LENGTH_STEP
  ) {
    lengths.push(length);
  }
  lengths.push(MAX_DERIVABLE_CODE_LENGTH);
  return lengths;
}

/**
 * Shortest derivation of `taskId` whose code is not reported as taken.
 * Used at import (extend only the incoming task) and by the canonical rule.
 */
export function availableTaskCode(
  taskId: string,
  takenCodes: ReadonlySet<string>,
  derive: TaskCodeDerive = deriveTaskCode,
): string {
  for (const length of derivableLengths()) {
    const candidate = derive(taskId, length);
    if (!takenCodes.has(candidate)) return candidate;
  }
  throw new Error(`Could not assign a task code for ${taskId}`);
}

/**
 * Canonical collision assignment: process the colliding group in ascending
 * UUID order and give each task the shortest derivation not yet taken. A pure
 * function of the id set, so every device and every entry point (creation,
 * import, sync apply, backfill) converges to the same codes.
 *
 * `taskIds` must be the complete colliding group — every task whose current
 * code shares the group's 6-char prefix. Codes of tasks outside that prefix
 * can never be produced by any member of the group.
 */
export function canonicalTaskCodes(
  taskIds: string[],
  derive: TaskCodeDerive = deriveTaskCode,
): Map<string, string> {
  const sorted = [...new Set(taskIds)].sort();
  const taken = new Set<string>();
  const assignments = new Map<string, string>();
  for (const taskId of sorted) {
    const code = availableTaskCode(taskId, taken, derive);
    taken.add(code);
    assignments.set(taskId, code);
  }
  return assignments;
}

export interface TaskCodeWrite {
  id: string;
  code: string;
}

/**
 * Orders the UPDATE statements needed to move a colliding group from its
 * current codes to the canonical assignment without any intermediate state
 * violating the unique index: a code is only written after its previous
 * holder has moved off it. Longest targets are written first, which resolves
 * the normal 6→9 pair in two safe steps. A pure swap (only reachable through
 * a recursive derivation collision) parks one row on a temporary long
 * derivation first.
 */
export function planTaskCodeWrites(
  currentCodes: ReadonlyMap<string, string | null>,
  finalCodes: ReadonlyMap<string, string>,
): TaskCodeWrite[] {
  const current = new Map<string, string | null>(currentCodes);
  const pending = new Map<string, string>();
  for (const [id, finalCode] of finalCodes) {
    if ((current.get(id) ?? null) !== finalCode) pending.set(id, finalCode);
  }

  const writes: TaskCodeWrite[] = [];
  let guard = pending.size * 3 + 10;
  while (pending.size > 0) {
    guard -= 1;
    if (guard < 0) throw new Error("Could not order task code writes");

    const holderOf = (code: string): string | null => {
      for (const [id, currentCode] of current) {
        if (currentCode === code) return id;
      }
      return null;
    };

    const ordered = [...pending.entries()].sort(
      (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
    );
    let progressed = false;
    for (const [id, target] of ordered) {
      if (!pending.has(id)) continue;
      const holder = holderOf(target);
      if (holder !== null && holder !== id) {
        // The holder must move first; if it is not part of this plan the
        // caller's colliding group was incomplete.
        if (!pending.has(holder)) {
          throw new Error(`Task code ${target} is already held by ${holder}`);
        }
        continue;
      }
      writes.push({ id, code: target });
      current.set(id, target);
      pending.delete(id);
      progressed = true;
    }
    if (!progressed) {
      // Swap cycle: park the first pending task on a unique temporary code.
      const first = ordered[0];
      if (!first) break;
      const [id] = first;
      const temporary = deriveTaskCode(id, MAX_DERIVABLE_CODE_LENGTH);
      writes.push({ id, code: temporary });
      current.set(id, temporary);
    }
  }
  return writes;
}
