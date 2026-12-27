import { describe, expect, it } from "vitest";

import { ClientApiError } from "@/lib/client-api";
import { TaskDraftSaveLoop, type TaskDraftStatus } from "@/lib/task-draft-save-loop";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function harness() {
  const saves: Array<{ boardId: string; snapshot: string | null }> = [];
  const requests = new Map<number, Deferred<void>>();
  const statuses: TaskDraftStatus[] = [];
  let concurrent = 0;
  let maxConcurrent = 0;
  const loop = new TaskDraftSaveLoop({
    boardId: "board-1",
    save: (boardId, snapshot) => {
      saves.push({ boardId, snapshot });
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      const request = deferred<void>();
      requests.set(saves.length - 1, request);
      void request.promise.then(
        () => {
          concurrent -= 1;
        },
        () => {
          concurrent -= 1;
        },
      );
      return request.promise;
    },
    onStatus: (status) => statuses.push(status),
    now: () => 1_000,
  });
  return { loop, saves, requests, statuses, maxConcurrent: () => maxConcurrent };
}

function lastPhase(statuses: TaskDraftStatus[]): string | undefined {
  return statuses[statuses.length - 1]?.phase;
}

describe("TaskDraftSaveLoop", () => {
  it("serializes saves and coalesces rapid edits to the newest snapshot", async () => {
    const { loop, saves, requests, statuses, maxConcurrent } = harness();
    loop.setSavedSnapshot(null);

    loop.change('{"title":"a"}');
    loop.change('{"title":"ab"}');
    loop.flush();
    expect(saves).toEqual([{ boardId: "board-1", snapshot: '{"title":"ab"}' }]);

    loop.change('{"title":"abc"}');
    loop.change('{"title":"abcd"}');
    loop.flush();
    expect(saves).toHaveLength(1);
    expect(loop.saving).toBe(true);
    expect(loop.pendingSnapshot).toBe('{"title":"abcd"}');

    requests.get(0)!.resolve();
    await settle();
    expect(saves).toEqual([
      { boardId: "board-1", snapshot: '{"title":"ab"}' },
      { boardId: "board-1", snapshot: '{"title":"abcd"}' },
    ]);
    expect(maxConcurrent()).toBe(1);

    requests.get(1)!.resolve();
    await settle();
    expect(loop.pendingSnapshot).toBeNull();
    expect(loop.lastSavedSnapshot).toBe('{"title":"abcd"}');
    expect(lastPhase(statuses)).toBe("saved");
  });

  it("persists null as a draft deletion and skips redundant saves", async () => {
    const { loop, saves, requests } = harness();
    loop.setSavedSnapshot(null);

    loop.change(null);
    loop.flush();
    expect(saves).toEqual([]);

    loop.change('{"title":"saved"}');
    loop.flush();
    requests.get(0)!.resolve();
    await settle();
    expect(loop.lastSavedSnapshot).toBe('{"title":"saved"}');

    loop.change(null);
    loop.flush();
    expect(saves).toHaveLength(2);
    expect(saves[1]).toEqual({ boardId: "board-1", snapshot: null });
    requests.get(1)!.resolve();
    await settle();
    expect(loop.lastSavedSnapshot).toBeNull();
    expect(loop.pendingSnapshot).toBeNull();
  });

  it("requeues an edit that returns to the stored value during an in-flight save", async () => {
    const { loop, saves, requests, statuses } = harness();
    loop.setSavedSnapshot("A");
    loop.change("B");
    loop.flush();
    loop.change("A");

    expect(loop.pendingSnapshot).toBe("A");
    requests.get(0)!.resolve();
    await settle();
    expect(saves).toEqual([
      { boardId: "board-1", snapshot: "B" },
      { boardId: "board-1", snapshot: "A" },
    ]);
    requests.get(1)!.resolve();
    await settle();
    expect(lastPhase(statuses)).toBe("saved");
    expect(loop.lastSavedSnapshot).toBe("A");
  });

  it("keeps failed content queued and retries on flush", async () => {
    const { loop, saves, requests, statuses } = harness();
    loop.setSavedSnapshot(null);

    loop.change("draft-1");
    loop.flush();
    requests.get(0)!.reject(new ClientApiError("save failed", 500));
    await settle();

    expect(lastPhase(statuses)).toBe("error");
    expect(loop.pendingSnapshot).toBe("draft-1");
    expect(loop.saving).toBe(false);

    loop.flush();
    expect(saves).toHaveLength(2);
    requests.get(1)!.resolve();
    await settle();
    expect(lastPhase(statuses)).toBe("saved");
    expect(loop.lastSavedSnapshot).toBe("draft-1");
  });

  it("pause waits for the in-flight save and drops queued edits without late writes", async () => {
    const { loop, saves, requests } = harness();
    loop.setSavedSnapshot(null);

    loop.change("first");
    loop.flush();
    loop.change("second");
    let paused = false;
    const pausePromise = loop.pause().then(() => {
      paused = true;
    });
    await settle();
    expect(paused).toBe(false);

    requests.get(0)!.resolve();
    await pausePromise;
    expect(paused).toBe(true);
    expect(loop.pendingSnapshot).toBeNull();
    expect(saves).toHaveLength(1);

    loop.change("after pause");
    loop.flush();
    expect(saves).toHaveLength(1);

    loop.resume();
    loop.change("after resume");
    loop.flush();
    expect(saves).toHaveLength(2);
    expect(saves[1]!.snapshot).toBe("after resume");
  });

  it("dispose flushes queued work silently and rejects later changes", async () => {
    const { loop, saves, requests, statuses } = harness();
    loop.setSavedSnapshot(null);

    loop.change("one");
    loop.flush();
    loop.change("two");
    const idle = loop.flushAndWait();
    loop.dispose();

    requests.get(0)!.resolve();
    await settle();
    expect(saves.map((item) => item.snapshot)).toEqual(["one", "two"]);
    requests.get(1)!.resolve();
    await idle;
    expect(loop.lastSavedSnapshot).toBe("two");

    loop.change("three");
    loop.flush();
    expect(saves).toHaveLength(2);
    expect(statuses.every((status) => status.phase !== "error")).toBe(true);
  });
});
