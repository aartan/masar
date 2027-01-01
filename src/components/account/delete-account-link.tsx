import { Trash2, TriangleAlert } from "lucide-react";
import { Link } from "react-router-dom";

import { SettingsSection } from "@/components/account/settings-section";
import { Button } from "@/components/ui/button";

export function DeleteAccountLink() {
  return (
    <SettingsSection
      title="Danger zone"
      description="Irreversible actions that affect your Masar account."
      surfaceClassName="border-destructive/20"
    >
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:gap-5 sm:p-6">
        <div className="flex min-w-0 flex-1 items-start gap-4 sm:items-center sm:gap-5">
          <span
            aria-hidden="true"
            className="grid size-9 shrink-0 place-items-center rounded-lg bg-destructive/[0.07] text-destructive"
          >
            <TriangleAlert className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-body font-medium text-foreground">Delete account</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Permanently remove your account and synced data.
            </p>
          </div>
        </div>
        <Button
          variant="outline"
          asChild
          className="w-full border-destructive/30 text-destructive hover:border-destructive/40 hover:bg-destructive/[0.05] hover:text-destructive sm:w-auto"
        >
          <Link to="/account/delete">
            <Trash2 aria-hidden="true" />
            Delete account
          </Link>
        </Button>
      </div>
    </SettingsSection>
  );
}
