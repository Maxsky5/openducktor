import { useCheckoutReviewOnOpen } from "@openducktor/frontend-core/queries/checkout-review";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { Button } from "@/components/ui/button";
import { TrustReviewDialog } from "./trust-review-dialog";
import { useSharedSettingNames } from "./use-shared-setting-names";

const noCatalog = () => null;
export function CheckoutTrustPrompt({
  scope,
  workspaceName,
}: {
  scope: WorkspaceCheckoutRef;
  workspaceName: string;
}) {
  const { review, error, refreshing, retry, dismiss } = useCheckoutReviewOnOpen(scope);
  const names = useSharedSettingNames({
    workspaceId: scope.workspaceId,
    getCatalogForRuntime: noCatalog,
  });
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
  if (!review) return null;
  return (
    <TrustReviewDialog
      open
      scope={scope}
      opening={{ refreshing, retry }}
      workspaceName={workspaceName}
      review={review}
      names={names}
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    />
  );
}
