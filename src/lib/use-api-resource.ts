import * as React from "react";

/**
 * Loads an API resource into `{ data, error, loading }` state.
 *
 * All state updates happen inside promise callbacks, never synchronously in
 * the effect body, so a load can never trigger a cascading render. `loading`
 * is true while the request for the current `key`/`attempt` has not settled
 * yet; it is re-armed synchronously during render when the request identity
 * changes. `refresh()` re-runs the load for background sync updates and
 * settles the pending flag too, so a refresh can never leave the resource
 * stuck loading. Stale responses from a previous request are always dropped.
 */
export interface ApiResource<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  attempt: number;
  retry(): void;
  refresh(): Promise<T | null>;
}

interface Snapshot<T> {
  key: string;
  attempt: number;
  data: T;
}

interface Request {
  key: string;
  attempt: number;
}

export function useApiResource<T>(
  key: string,
  load: () => Promise<T>,
  fallbackMessage = "Could not load the data.",
): ApiResource<T> {
  const [attempt, setAttempt] = React.useState(0);
  const [snapshot, setSnapshot] = React.useState<Snapshot<T> | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(true);

  // Re-arm the loading flag synchronously during render when the request
  // identity changes, so a retry or a navigation shows the skeleton
  // immediately instead of the previous (now stale) state.
  const [pendingRequest, setPendingRequest] = React.useState<Request>({ key, attempt });
  if (pendingRequest.key !== key || pendingRequest.attempt !== attempt) {
    setPendingRequest({ key, attempt });
    setPending(true);
  }

  const loadRef = React.useRef(load);
  React.useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const requestRef = React.useRef<Request | null>(null);

  React.useEffect(() => {
    const request = { key, attempt };
    requestRef.current = request;
    void loadRef
      .current()
      .then((data) => {
        if (requestRef.current !== request) return;
        setSnapshot({ key, attempt, data });
        setError(null);
      })
      .catch((caught: unknown) => {
        if (requestRef.current !== request) return;
        setError(caught instanceof Error ? caught.message : fallbackMessage);
      })
      .finally(() => {
        if (requestRef.current === request) setPending(false);
      });
    return () => {
      if (requestRef.current === request) requestRef.current = null;
    };
  }, [key, attempt, fallbackMessage]);

  const retry = React.useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  const refresh = React.useCallback(async (): Promise<T | null> => {
    const request = { key, attempt };
    requestRef.current = request;
    try {
      const data = await loadRef.current();
      if (requestRef.current !== request) return null;
      setPending(false);
      setSnapshot({ key, attempt, data });
      setError(null);
      return data;
    } catch {
      if (requestRef.current === request) setPending(false);
      return null;
    }
  }, [key, attempt]);

  const data =
    snapshot !== null && snapshot.key === key && snapshot.attempt === attempt
      ? snapshot.data
      : null;

  return { data, error, loading: pending, attempt, retry, refresh };
}
