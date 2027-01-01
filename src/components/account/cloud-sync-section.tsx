import * as React from "react";
import { ArrowLeft, CheckCircle2, Cloud, Loader2, LogIn, Mail, UserPlus } from "lucide-react";

import { SettingsSection } from "@/components/account/settings-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type AuthMode = "login" | "register" | "forgot";

interface CloudSyncSectionProps {
  mode: AuthMode;
  busy: string | null;
  name: string;
  email: string;
  password: string;
  resetRequested: boolean;
  resetMessage: string | null;
  onModeChange: (mode: AuthMode) => void;
  onNameChange: (value: string) => void;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  onResetSubmit: (event: React.FormEvent) => void;
}

/**
 * Signed-out Settings: the Cloud Sync explanation and the account access form
 * share one surface so the benefit and the action read together.
 */
export function CloudSyncSection({
  mode,
  busy,
  name,
  email,
  password,
  resetRequested,
  resetMessage,
  onModeChange,
  onNameChange,
  onEmailChange,
  onPasswordChange,
  onSubmit,
  onResetSubmit,
}: CloudSyncSectionProps) {
  const title =
    mode === "login" ? "Sign in" : mode === "register" ? "Create an account" : "Reset password";

  return (
    <SettingsSection title="Cloud Sync">
      <div className="grid md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div className="border-b border-border/70 p-5 sm:p-6 md:border-r md:border-b-0">
          <span
            aria-hidden="true"
            className="grid size-9 place-items-center rounded-lg bg-muted/60 text-muted-foreground"
          >
            <Cloud className="size-4" />
          </span>
          <p className="mt-4 text-body leading-relaxed text-muted-foreground">
            Your local workspace stays free and fully functional offline. Sign in to access your
            cloud workspace. Changes sync automatically across your devices while your subscription
            is active. Your local data is only uploaded when you choose to import it.
          </p>
        </div>

        <div className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base leading-snug font-semibold tracking-[-0.02em] text-foreground">
              {title}
            </h3>
            {mode !== "forgot" && (
              <div
                role="group"
                aria-label="Account access"
                className="flex rounded-lg border border-border/70 bg-muted/40 p-0.5"
              >
                <ModeButton
                  active={mode === "login"}
                  onClick={() => onModeChange("login")}
                  disabled={busy !== null}
                >
                  Sign in
                </ModeButton>
                <ModeButton
                  active={mode === "register"}
                  onClick={() => onModeChange("register")}
                  disabled={busy !== null}
                >
                  Register
                </ModeButton>
              </div>
            )}
          </div>

          {mode === "forgot" ? (
            resetRequested ? (
              <div className="mt-5 space-y-4">
                <div
                  role="status"
                  className="rounded-lg border border-primary/20 bg-primary/[0.04] px-4 py-3"
                >
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 size-4 shrink-0 text-primary"
                      aria-hidden="true"
                    />
                    <div>
                      <p className="text-body font-medium text-foreground">Check your email</p>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {resetMessage ??
                          "If an account exists for that email, we've sent password reset instructions."}
                      </p>
                      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                        The link expires after a short time. Check your spam folder if you
                        don&apos;t see it.
                      </p>
                    </div>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => onModeChange("login")}
                >
                  <ArrowLeft aria-hidden="true" />
                  Back to sign in
                </Button>
              </div>
            ) : (
              <form onSubmit={onResetSubmit} className="mt-5 space-y-4">
                <p className="text-body leading-relaxed text-muted-foreground">
                  Enter the email address for your Masar account and we&apos;ll send a secure
                  password reset link.
                </p>
                <div className="space-y-1.5">
                  <Label htmlFor="reset-email">Email</Label>
                  <Input
                    id="reset-email"
                    type="email"
                    value={email}
                    onChange={(event) => onEmailChange(event.target.value)}
                    autoComplete="email"
                    placeholder="you@example.com"
                    disabled={busy !== null}
                    autoFocus
                  />
                </div>
                <Button type="submit" className="w-full" disabled={busy !== null}>
                  {busy === "forgot" ? (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Mail aria-hidden="true" />
                  )}
                  Send reset link
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => onModeChange("login")}
                  disabled={busy !== null}
                >
                  <ArrowLeft aria-hidden="true" />
                  Back to sign in
                </Button>
              </form>
            )
          ) : (
            <form onSubmit={onSubmit} className="mt-5 space-y-4">
              {mode === "register" && (
                <div className="space-y-1.5">
                  <Label htmlFor="account-name">Name</Label>
                  <Input
                    id="account-name"
                    value={name}
                    onChange={(event) => onNameChange(event.target.value)}
                    autoComplete="name"
                    placeholder="Your name"
                    disabled={busy !== null}
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="account-email">Email</Label>
                <Input
                  id="account-email"
                  type="email"
                  value={email}
                  onChange={(event) => onEmailChange(event.target.value)}
                  autoComplete="email"
                  placeholder="you@example.com"
                  disabled={busy !== null}
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="account-password">Password</Label>
                  {mode === "login" && (
                    <button
                      type="button"
                      onClick={() => onModeChange("forgot")}
                      className="rounded-sm text-xs font-medium text-primary outline-none transition-colors hover:text-primary/80 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:pointer-events-none disabled:opacity-50"
                      disabled={busy !== null}
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <Input
                  id="account-password"
                  type="password"
                  value={password}
                  onChange={(event) => onPasswordChange(event.target.value)}
                  autoComplete={mode === "register" ? "new-password" : "current-password"}
                  placeholder="At least 8 characters"
                  disabled={busy !== null}
                />
              </div>
              <Button type="submit" className="w-full" disabled={busy !== null}>
                {busy === "login" || busy === "register" ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : mode === "login" ? (
                  <LogIn aria-hidden="true" />
                ) : (
                  <UserPlus aria-hidden="true" />
                )}
                {mode === "login" ? "Sign in" : "Create account"}
              </Button>
            </form>
          )}
        </div>
      </div>
    </SettingsSection>
  );
}

/** Browser-preview notice where desktop account features are unavailable. */
export function CloudSyncBrowserNotice() {
  return (
    <SettingsSection title="Cloud Sync">
      <div className="flex items-start gap-4 p-5 sm:p-6">
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted/60 text-muted-foreground"
        >
          <Cloud className="size-4" />
        </span>
        <p className="pt-1.5 text-body leading-relaxed text-muted-foreground">
          Cloud sync is available in the Masar desktop application. This browser preview always uses
          the local SQLite workspace and works fully offline.
        </p>
      </div>
    </SettingsSection>
  );
}

function ModeButton({
  active,
  children,
  ...props
}: React.ComponentProps<"button"> & { active: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={
        active
          ? "h-7 rounded-md bg-card px-2.5 text-xs font-medium text-foreground shadow-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card disabled:pointer-events-none disabled:opacity-50"
          : "h-7 rounded-md px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card disabled:pointer-events-none disabled:opacity-50"
      }
      {...props}
    >
      {children}
    </button>
  );
}
