import type { RunnerId, RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import { RotateCcw } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { RuntimeImpactDialog } from "./runtime-impact-dialog";
import { type RuntimeImpactAction, useRuntimeImpactReview } from "./runtime-impact-review";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";

type RuntimeRestartControlProps = {
  runtimeKind: RuntimeKind;
  runtimeProfileId: RuntimeProfileId;
  runtimeLabel: string;
  /** `Retry apply` retries a saved runtime setting through the same restart command. */
  actionLabel: "Restart" | "Retry apply";
  /** True while the host runs a lifecycle action for this runtime profile. */
  isLifecycleBusy: boolean;
};

/**
 * Reviews live-session impact, then restarts one runtime profile. The review stays current through
 * host events while it is open. Progress comes from status events.
 */
export function RuntimeRestartControl({
  runtimeKind,
  runtimeProfileId,
  runtimeLabel,
  actionLabel,
  isLifecycleBusy,
}: RuntimeRestartControlProps): ReactElement {
  const hostClient = useHostClient();
  const target = useRunnerSelection();
  const runnerId = target.ready ? target.runnerId : null;
  const { review, open, confirm, cancel } = useRuntimeImpactReview({
    runnerId,
    kinds: [runtimeKind],
  });
  const isOpen = review !== null;
  const isDialogMounted = useDialogPresence(isOpen);

  const restart =
    (runnerId: RunnerId): RuntimeImpactAction =>
    async (impact) => {
      try {
        const result = await hostClient.runtimeRestart(
          runnerId,
          runtimeKind,
          impact.confirmation,
          runtimeProfileId,
        );
        // The diagnostics entry shows the new state, or the failed stage and reason.
        return result.type === "impact_changed" ? result : { type: "completed" };
      } catch (cause) {
        return { type: "failed", error: errorMessage(cause) };
      }
    };

  const openReview = (): void => {
    if (runnerId === null) return;
    void open({
      readImpact: () => hostClient.runtimeRestartImpact(runnerId, runtimeKind, runtimeProfileId),
      run: restart(runnerId),
    });
  };

  const isActionDisabled = runnerId === null || isLifecycleBusy || (review?.isPending ?? false);

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={isActionDisabled}
        onClick={openReview}
        aria-label={`${actionLabel} ${runtimeLabel} runtime`}
      >
        <RotateCcw className="size-3.5" />
        {actionLabel}
      </Button>
      {isDialogMounted ? (
        <RuntimeImpactDialog
          open={isOpen}
          title={`${actionLabel} ${runtimeLabel} runtime`}
          runner={target.runner}
          description="The runner stops the current runtime and starts it again with the saved executable."
          confirmLabel={actionLabel}
          confirmIcon={RotateCcw}
          impact={review?.impact ?? null}
          isLoadingImpact={review?.isLoadingImpact ?? false}
          impactError={review?.impactError ?? null}
          notice={review?.notice ?? null}
          isPending={review?.isPending ?? false}
          error={review?.error ?? null}
          onConfirm={confirm}
          onCancel={cancel}
        />
      ) : null}
    </>
  );
}
