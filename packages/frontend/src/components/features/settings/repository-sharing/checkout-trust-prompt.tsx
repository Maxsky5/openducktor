import { useCheckoutReviewOnOpen } from "@openducktor/frontend-core/queries/checkout-review";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { TrustReviewDialog } from "./trust-review-dialog";
import { useSharedSettingNames } from "./use-shared-setting-names";

export function CheckoutTrustPrompt({
  scope,
  workspaceName,
}: {
  scope: WorkspaceCheckoutRef;
  workspaceName: string;
}) {
  const { review, error, refreshing, retry, dismiss } = useCheckoutReviewOnOpen(scope);
  // The dialog keeps the last review while it closes.
  const [shown, setShown] = useState(review);
  if (review && review !== shown) setShown(review);
  const mounted = useDialogPresence(review !== null);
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
      open={review !== null}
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
