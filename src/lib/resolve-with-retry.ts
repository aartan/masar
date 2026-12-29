function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ResolveWithRetryOptions {
  /** Total attempts, including the immediate first one. */
  attempts: number;
  /** Pause between attempts (never before the first). */
  delayMs: number;
}

/**
 * Resolve a value with bounded retries. Used to resolve notification targets
 * against the local mirror, which can lag the realtime notification broadcast
 * by one sync cycle: the first attempt is immediate, then a handful of short
 * waits give the in-flight sync time to apply the content. A thrown error is
 * treated as "not found (yet)" — the caller's fallback ladder decides what a
 * permanently missing target means. The bound is client-side scheduling only;
 * no request timeouts are changed.
 */
export async function resolveWithRetry<T>(
  resolve: () => Promise<T | null>,
  options: ResolveWithRetryOptions = { attempts: 8, delayMs: 250 },
): Promise<T | null> {
  for (let attempt = 0; attempt < options.attempts; attempt++) {
    if (attempt > 0) await delay(options.delayMs);
    try {
      const result = await resolve();
      if (result !== null && result !== undefined) return result;
    } catch {
      // Not available locally yet: retry.
    }
  }
  return null;
}
