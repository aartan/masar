import type { BillingStatusResponse } from "./client";

/**
 * Load the premium status view with both network reads in flight
 * concurrently: the (TTL-cached) entitlement fetch and the account-profile
 * refresh. Callers pass a **total** profile loader — one that never rejects
 * (like `refreshSessionUser`, which handles 401 and network failures
 * internally) — so a profile hiccup cannot turn a healthy entitlement read
 * into a failed status; rejections still propagate when they do occur.
 */
export async function loadStatusView(
  billing: () => Promise<BillingStatusResponse>,
  profile: () => Promise<unknown>,
): Promise<BillingStatusResponse> {
  const billingPromise = billing();
  await Promise.all([billingPromise, profile()]);
  return billingPromise;
}
