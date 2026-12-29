import { describe, expect, it } from "vitest";

import { isBlockedWrite, setLocalWriteBlocked } from "@/server/restore-guard";

describe("restore write guard", () => {
  it("lets reads through while writes are blocked", () => {
    setLocalWriteBlocked(true);
    try {
      expect(isBlockedWrite("GET", "/api/tasks")).toBe(false);
      expect(isBlockedWrite("OPTIONS", "/api/tasks")).toBe(false);
      expect(isBlockedWrite("HEAD", "/api/boards/abc")).toBe(false);
    } finally {
      setLocalWriteBlocked(false);
    }
  });

  it("blocks user-facing mutations during a restore", () => {
    setLocalWriteBlocked(true);
    try {
      expect(isBlockedWrite("POST", "/api/tasks")).toBe(true);
      expect(isBlockedWrite("PATCH", "/api/boards/abc")).toBe(true);
      expect(isBlockedWrite("DELETE", "/api/projects/abc")).toBe(true);
      expect(isBlockedWrite("POST", "/api/collaboration/comments")).toBe(true);
      expect(isBlockedWrite("PUT", "/api/workspace/name")).toBe(true);
    } finally {
      setLocalWriteBlocked(false);
    }
  });

  it("keeps the restore's own endpoints usable", () => {
    setLocalWriteBlocked(true);
    try {
      expect(isBlockedWrite("POST", "/api/sync/import-local")).toBe(false);
      expect(isBlockedWrite("POST", "/api/backup/recover")).toBe(false);
      expect(isBlockedWrite("POST", "/api/sync/conflicts/1/apply-cloud")).toBe(false);
    } finally {
      setLocalWriteBlocked(false);
    }
  });

  it("allows everything once the restore finishes", () => {
    setLocalWriteBlocked(false);
    expect(isBlockedWrite("POST", "/api/tasks")).toBe(false);
    expect(isBlockedWrite("PATCH", "/api/boards/abc")).toBe(false);
  });
});
