import { PremiumApiClient, PremiumApiError } from "./client";

/**
 * Probe the sync API for whether the freshly authenticated account has data to
 * download. One cheap paged request: `workspaceRevision` is the server's
 * current revision, so 0 means the account has never synced anything.
 *
 * Returns false for empty accounts and for accounts that cannot sync (402),
 * so the initial-sync gate is skipped for them. Any other failure is
 * inconclusive — data may exist, and skipping the gate would flash an empty
 * app — so it returns true and lets the sync cycle surface the real error.
 */
export async function probeRemoteData(client: PremiumApiClient): Promise<boolean> {
  try {
    const probe = await client.pullChanges(0, 1);
    return probe.workspaceRevision > 0;
  } catch (error) {
    if (error instanceof PremiumApiError && error.status === 402) return false;
    return true;
  }
}
