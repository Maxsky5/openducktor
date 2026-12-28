import { useCheckoutReviewOnOpen } from "@openducktor/frontend-core/queries/checkout-review";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { afterModalDialogs } from "@/components/ui/open-dialogs";
import { TrustReviewDialog } from "./trust-review-dialog";
import { useSharedSettingNames } from "./use-shared-setting-names";

/**
 * Asks for trust in the shared files of an opened checkout. The question waits until the user closes
 * the modal dialog or sheet that is open.
 */
export function CheckoutTrustPrompt({
  scope,
  workspaceName,
  launching = false,
}: {
  scope: WorkspaceCheckoutRef;
  workspaceName: string;
  /** A launch dialog of the workspace is open. The question then comes over it, before Start. */
  launching?: boolean;
}) {
  const { review, error, refreshing, retry, dismiss } = useCheckoutReviewOnOpen(scope);
  // The dialog keeps the last review while it closes.
  const [shown, setShown] = useState(review);
  if (review && review !== shown) setShown(review);
  const asks = review !== null;
  const [admitted, setAdmitted] = useState(false);
  if (!asks && admitted) setAdmitted(false);
  if (asks && launching && !admitted) setAdmitted(true);
  useEffect(() => {
    if (!asks || admitted) return;
    return afterModalDialogs(() => {
      setAdmitted(true);
      return true;
    });
  }, [asks, admitted]);
  const open = asks && admitted;
  const mounted = useDialogPresence(open);
  const names = useSharedSettingNames({ workspaceId: scope.workspaceId });
  if (error)
    return (
      <div
        role="alert"
        className="flex items-center justify-between gap-2 border-b border-destructive-border bg-destructive-surface px-4 py-2 text-sm text-destructive"
      >
        Could not review shared files for {workspaceName}. {error.message}
        <Button variant="outline" size="sm" disabled={refreshing} onClick={retry}>
          Retry review
        </Button>
      </div>
    );
  if (!mounted || !shown) return null;
  return (
    <TrustReviewDialog
      open={open}
      scope={scope}
      opening={{ refreshing, retry }}
      workspaceName={workspaceName}
      review={shown}
      names={names}
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    />
  );
}
