/**
 * Coalesce concurrent identical requests per key: parallel triggers issue one
 * execution, and a trigger arriving while an execution is in flight schedules
 * exactly one trailing rerun — never more, never silently dropped — so the
 * final state always reflects the latest trigger. Purely client-side; no
 * server dependencies.
 *
 * Promise semantics:
 * - The first call runs `fn` and returns its promise.
 * - A call that arrives mid-flight returns a promise that settles only after
 *   both the in-flight execution and the trailing rerun it scheduled have
 *   settled — awaiting a trigger accounts for its rerun.
 * - Errors are never swallowed: the in-flight execution's rejection
 *   propagates to every caller that triggered it (first or mid-flight). The
 *   trailing rerun's own rejection has no awaiter — it re-fetches state whose
 *   first attempt already surfaced an outcome — so it is observed internally
 *   to avoid an unhandled rejection; the registry still clears.
 * - The latest `fn` per key is kept so a trailing rerun runs the freshest
 *   closure (a stale first caller never wins).
 */
const inFlight = new Map<string, Promise<unknown>>();
const rerunRequested = new Set<string>();
const latestFn = new Map<string, () => Promise<unknown>>();
const scheduledReruns = new Map<string, Promise<unknown>>();

export function coalesceLatest<T>(key: string, fn: () => Promise<T>): Promise<T> {
  latestFn.set(key, fn as () => Promise<unknown>);
  const existing = inFlight.get(key);
  if (existing) {
    rerunRequested.add(key);
    // Chain onto the in-flight execution AND the trailing rerun this trigger
    // just scheduled: awaiting this call accounts for the rerun. The rerun
    // promise is stored by the execution's finally, which runs before these
    // reactions (registered later), so the lookup below always sees it.
    return new Promise<T>((resolve, reject) => {
      const settle = (action: () => void) => {
        const rerun = scheduledReruns.get(key);
        if (rerun) {
          // The rerun's outcome is irrelevant to this caller: the in-flight
          // execution already produced the value or error being reported.
          void rerun.then(action, action);
        } else {
          action();
        }
      };
      existing.then(
        (value) => settle(() => resolve(value as T)),
        (error) => settle(() => reject(error)),
      );
    });
  }

  const run = (async () => fn())().finally(() => {
    inFlight.delete(key);
    if (rerunRequested.delete(key)) {
      const next = latestFn.get(key);
      if (next) {
        // At most one trailing rerun per settled execution; the rerun is its
        // own execution, so triggers arriving during it schedule again.
        const rerun = coalesceLatest(key, next).catch(() => undefined);
        scheduledReruns.set(key, rerun);
        void rerun.finally(() => {
          if (scheduledReruns.get(key) === rerun) scheduledReruns.delete(key);
        });
      } else {
        latestFn.delete(key);
      }
    } else {
      latestFn.delete(key);
    }
  });
  inFlight.set(key, run);
  return run;
}
