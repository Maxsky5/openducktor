import type { RuntimeProfileSettings } from "@openducktor/contracts";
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
    <p role="alert" className="text-sm text-destructive">
      Settings could not refresh: {settingsError}
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw data-icon="inline-start" />
        Retry settings
      </Button>
    </p>
  );
}

type SettingsConfirmationDialogsProps = {
  profileConfirmEntries: readonly RuntimeProfileConfirmEntry[] | null;
  onConfirmProfileConfirm: () => void;
  onCancelProfileConfirm: () => void;
  runtimeProfiles?: readonly RuntimeProfileSettings[] | undefined;
  runtimeReview: RuntimeImpactReviewState | null;
  onConfirmRuntimeReview: () => void;
  onCancelRuntimeReview: () => void;
};

export function SettingsConfirmationDialogs({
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
        open={profileConfirmEntries !== null}
        entries={profileConfirmEntries ?? []}
        onConfirm={onConfirmProfileConfirm}
        onCancel={onCancelProfileConfirm}
      />
      <RuntimeImpactDialog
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
