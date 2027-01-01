import { Cloud, CreditCard, ExternalLink, Loader2, LogOut, RefreshCw } from "lucide-react";

import { ProfilePictureCard } from "@/components/account/profile-picture-card";
import { SettingsSection } from "@/components/account/settings-section";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ClientProfile } from "@/lib/client-profile";
import type { PremiumStatus } from "@/lib/premium-types";
import {
  billingIntervalLabel,
  entitlementEndLabel,
  entitlementSummary,
  formatBillingAmount,
  formatBillingDate,
  statusLabel,
  statusTone,
} from "@/lib/subscription-format";

interface AccountOverviewProps {
  premium: PremiumStatus;
  busy: string | null;
  onRefresh: () => void;
  onCheckout: () => void;
  onPortal: () => void;
  onLogout: () => void;
  onProfileChanged: (profile: ClientProfile) => void;
}

/**
 * The connected account section: profile identity and photo controls followed
 * by subscription status, plan facts and the actions that affect them.
 */
export function AccountOverview({
  premium,
  busy,
  onRefresh,
  onCheckout,
  onPortal,
  onLogout,
  onProfileChanged,
}: AccountOverviewProps) {
  const entitlement = premium.entitlement;
  const summary = entitlement ? entitlementSummary(entitlement) : null;
  const price = formatBillingAmount(premium.subscription?.amount, premium.subscription?.currency);
  const interval = billingIntervalLabel(premium.subscription?.interval);
  const endDate = formatBillingDate(premium.subscription?.currentPeriodEnd);
  const endLabel = entitlement ? entitlementEndLabel(entitlement) : "Current period ends";
  const showSubscribe = premium.billingConfigured && !entitlement?.entitled;
  const canManageBilling = premium.billingConfigured && Boolean(premium.subscription);
  const priceLabel = price ? `${price}${interval ? ` / ${interval}` : ""}` : null;
  const planName = premium.subscription ? (premium.subscription.planName ?? "Cloud Sync") : null;

  return (
    <SettingsSection
      title="Account"
      description="Your profile and cloud subscription across devices."
    >
      {premium.user && (
        <ProfilePictureCard user={premium.user} onProfileChanged={onProfileChanged} />
      )}

      <div className="border-t border-border/70 p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-body font-semibold text-foreground">Subscription</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Cloud workspace access and billing.
            </p>
          </div>
          {entitlement && (
            <Badge variant={statusTone(entitlement)}>{statusLabel(entitlement)}</Badge>
          )}
        </div>

        {entitlement && summary && (
          <div className="mt-4">
            <p className="text-body font-medium text-foreground">{summary.title}</p>
            <p className="mt-1 max-w-[60ch] text-body leading-relaxed text-muted-foreground">
              {summary.description}
            </p>
          </div>
        )}

        {premium.subscription && (
          <dl className="mt-5 grid divide-y divide-border/60 border-y border-border/60 sm:auto-cols-fr sm:grid-flow-col sm:divide-x sm:divide-y-0">
            <Fact label="Plan" value={planName} />
            <Fact label="Price" value={priceLabel} />
            {!entitlement && <Fact label={endLabel} value={endDate} />}
          </dl>
        )}

        <div className="mt-4 space-y-3">
          {premium.error && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/25 bg-destructive/[0.05] px-3 py-2 text-xs leading-relaxed text-destructive"
            >
              {premium.error}
            </p>
          )}
          {!premium.billingConfigured && (
            <p className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
              Billing is not currently available. Existing access rules still apply.
            </p>
          )}
          <p className="flex max-w-xl items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <Cloud className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              You&apos;re using your cloud workspace. Changes sync automatically in the background
              while you&apos;re signed in. Your local workspace remains untouched and becomes active
              again when you sign out.
            </span>
          </p>
        </div>

        <div className="mt-5 flex flex-col gap-2 border-t border-border/70 pt-4 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {showSubscribe && <SubscribeButton busy={busy} onCheckout={onCheckout} />}
            {canManageBilling && (
              <Button
                variant={showSubscribe ? "outline" : "default"}
                className="w-full sm:w-auto"
                onClick={onPortal}
                disabled={busy !== null}
              >
                {busy === "portal" ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <ExternalLink aria-hidden="true" />
                )}
                Manage billing
              </Button>
            )}
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              onClick={onRefresh}
              disabled={busy !== null}
            >
              {busy === "refresh" ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw aria-hidden="true" />
              )}
              Refresh status
            </Button>
          </div>
          <Button
            variant="ghost"
            className="w-full justify-start sm:ml-auto sm:w-auto"
            onClick={onLogout}
            disabled={busy !== null}
          >
            {busy === "logout" ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <LogOut aria-hidden="true" />
            )}
            Sign out
          </Button>
        </div>
      </div>
    </SettingsSection>
  );
}

function SubscribeButton({ busy, onCheckout }: { busy: string | null; onCheckout: () => void }) {
  return (
    <Button className="w-full sm:w-auto" onClick={onCheckout} disabled={busy !== null}>
      {busy === "checkout" ? (
        <Loader2 className="animate-spin" aria-hidden="true" />
      ) : (
        <CreditCard aria-hidden="true" />
      )}
      Subscribe
    </Button>
  );
}

function Fact({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="px-0 py-3 sm:px-4 sm:py-3.5 sm:first:pl-0 sm:last:pr-0">
      <dt className="text-2xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-body font-medium text-foreground tabular-nums">{value}</dd>
    </div>
  );
}
