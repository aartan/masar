export type RealtimeEventType =
  "project_changed" | "notification" | "membership_changed" | "profile_changed";

export interface RealtimeEvent {
  type: RealtimeEventType;
  projectId?: string;
  notificationCount?: number;
  /** The account whose profile changed (profile_changed events). */
  userId?: string;
}

export interface EventsSubscriptionOptions {
  apiUrl: string;
  token: string;
  onEvent(event: RealtimeEvent): void;
  onDisconnect(reason: "closed" | "network" | "auth"): void;
  /** Aborts the connection and stops reconnecting. */
  signal: AbortSignal;
  log?(line: string): void;
}

const MAX_BACKOFF_MS = 30_000;

/**
 * Server-Sent Events client for the premium API, built on `fetch` streaming
 * (no new dependencies). Reconnects with exponential backoff on network
 * failure and server close; `onDisconnect("auth")` is reported for 401/403
 * so the caller can stop the subscription on session expiry.
 */
export function subscribeToEvents(options: EventsSubscriptionOptions): () => void {
  let stopped = false;
  let retries = 0;

  const log = options.log ?? (() => {});
  const abort = () => {
    stopped = true;
  };
  options.signal.addEventListener("abort", abort, { once: true });

  async function connect(): Promise<void> {
    if (stopped || options.signal.aborted) return;
    let response: Response;
    try {
      response = await fetch(`${options.apiUrl}/v1/events`, {
        headers: { Authorization: `Bearer ${options.token}` },
        signal: options.signal,
      });
    } catch (error) {
      if (stopped || options.signal.aborted) return;
      log(`[events] connection failed: ${error instanceof Error ? error.message : String(error)}`);
      options.onDisconnect("network");
      scheduleReconnect();
      return;
    }

    if (response.status === 401 || response.status === 403) {
      log(`[events] authentication rejected (${response.status})`);
      options.onDisconnect("auth");
      return;
    }
    if (!response.ok || !response.body) {
      if (stopped) return;
      log(`[events] unexpected response ${response.status}`);
      options.onDisconnect("network");
      scheduleReconnect();
      return;
    }

    retries = 0;
    log("[events] connected");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (!stopped && !options.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const data = trimmed.slice("data:".length).trim();
          if (data === "{}") continue; // heartbeat
          try {
            const event = JSON.parse(data) as RealtimeEvent;
            options.onEvent(event);
          } catch {
            log(`[events] unparsable event: ${data}`);
          }
        }
      }
    } catch (error) {
      if (stopped || options.signal.aborted) return;
      log(`[events] stream interrupted: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (stopped || options.signal.aborted) return;
    log("[events] connection closed");
    options.onDisconnect("closed");
    scheduleReconnect();
  }

  function scheduleReconnect(): void {
    if (stopped || options.signal.aborted) return;
    const delay = Math.min(1000 * 2 ** retries, MAX_BACKOFF_MS);
    retries += 1;
    log(`[events] reconnecting in ${delay}ms`);
    setTimeout(() => void connect(), delay).unref?.();
  }

  void connect();
  return abort;
}
