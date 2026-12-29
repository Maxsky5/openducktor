import type { RuntimeProfileSettings, RunnerSummary } from "@openducktor/contracts";
import { RefreshCw, Save } from "lucide-react";
import type { ReactElement } from "react";
import { RuntimeImpactDialog } from "@/components/features/runtimes/runtime-impact-dialog";
import type { RuntimeImpactReviewState } from "@/components/features/runtimes/runtime-impact-review";
import { Button } from "@/components/ui/button";
import {
  RuntimeProfileConfirmDialog,
  type RuntimeProfileConfirmEntry,
} from "./settings-runtime-profile-confirm-dialog";
import { runtimeImpactPathChanges } from "./settings-save/runtime-settings-application";

type SettingsRefreshErrorAlertProps = {
  settingsError: string | null;
  hasSnapshotDraft: boolean;
  onRetry: () => void;
};

export function SettingsRefreshErrorAlert({
  settingsError,
  hasSnapshotDraft,
  onRetry,
}: SettingsRefreshErrorAlertProps): ReactElement | null {
  if (!settingsError || !hasSnapshotDraft) return null;
  return (
    <p
      role="alert"
      className="max-h-[25vh] overflow-y-auto px-5 pb-3 text-sm wrap-anywhere text-destructive"
    >
      Settings could not refresh: {settingsError}
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw data-icon="inline-start" />
        Retry settings
      </Button>
    </p>
  );
}

type SettingsConfirmationDialogsProps = {
  onCloseAutoFocus: (event: Event) => void;
  runner: RunnerSummary | undefined;
  profileConfirmEntries: readonly RuntimeProfileConfirmEntry[] | null;
  onConfirmProfileConfirm: () => void;
  onCancelProfileConfirm: () => void;
  runtimeProfiles?: readonly RuntimeProfileSettings[] | undefined;
  runtimeReview: RuntimeImpactReviewState | null;
  onConfirmRuntimeReview: () => void;
  onCancelRuntimeReview: () => void;
};

export function SettingsConfirmationDialogs({
  onCloseAutoFocus,
  runner,
  profileConfirmEntries,
  onConfirmProfileConfirm,
  onCancelProfileConfirm,
  runtimeProfiles,
  runtimeReview,
  onConfirmRuntimeReview,
  onCancelRuntimeReview,
}: SettingsConfirmationDialogsProps): ReactElement {
  return (
    <>
      <RuntimeProfileConfirmDialog
        onCloseAutoFocus={onCloseAutoFocus}
        runner={runner}
        open={profileConfirmEntries !== null}
        entries={profileConfirmEntries ?? []}
        onConfirm={onConfirmProfileConfirm}
        onCancel={onCancelProfileConfirm}
      />
      <RuntimeImpactDialog
        onCloseAutoFocus={onCloseAutoFocus}
        runner={runner}
        open={runtimeReview !== null}
        title="Apply runtime changes"
        description="Saving these settings stops or replaces agent runtimes."
        confirmLabel="Save and apply"
        confirmIcon={Save}
        impact={runtimeReview?.impact ?? null}
        isLoadingImpact={runtimeReview?.isLoadingImpact ?? false}
        impactError={runtimeReview?.impactError ?? null}
        notice={runtimeReview?.notice ?? null}
        pathChanges={
          runtimeReview?.impact
            ? runtimeImpactPathChanges(runtimeReview.impact, runtimeProfiles)
            : []
        }
        isPending={runtimeReview?.isPending ?? false}
        error={null}
        onConfirm={onConfirmRuntimeReview}
        onCancel={onCancelRuntimeReview}
      />
    </>
  );
}
