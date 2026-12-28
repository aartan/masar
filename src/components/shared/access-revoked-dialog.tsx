"use client";

import * as React from "react";
import { useNavigate } from "react-router-dom";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/**
 * Blocking notice shown when access to the currently open project was
 * revoked. Editing is frozen behind it and acknowledgement returns the user
 * to the overview. Deliberately not dismissable via Escape or overlay click:
 * the server has already rejected further writes, so the view must not look
 * usable.
 */
export function AccessRevokedDialog({
  open,
  onAcknowledge,
  projectName,
}: {
  open: boolean;
  onAcknowledge: () => void;
  projectName?: string;
}) {
  const navigate = useNavigate();

  return (
    <AlertDialog open={open} onOpenChange={() => undefined}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Access removed</AlertDialogTitle>
          <AlertDialogDescription>
            {projectName
              ? `Your access to “${projectName}” has been removed.`
              : "Your access to this project has been removed."}{" "}
            Any unsynchronised edits were preserved locally, and the project is no longer available
            in this workspace.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button
            onClick={() => {
              onAcknowledge();
              navigate("/");
            }}
          >
            Back to overview
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
