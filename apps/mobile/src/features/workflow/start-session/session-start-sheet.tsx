import { fixedRunner } from "@openducktor/frontend-core/queries/runners";
import type { SessionStartModalModel } from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import { useStartupAttempt } from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { startupIsPending } from "@openducktor/frontend-core/sessions/startup/startup-navigation";
import { startupShowsProgress } from "@openducktor/frontend-core/sessions/startup/startup-trace";
import type { ReactElement } from "react";
import { StartupTrace } from "@/features/session-startup/startup-trace";
import { GroupedSheet } from "@/navigation/grouped-sheet";
import { RunnerLabel } from "@/features/runners/runner-field";
import type { BranchesFailure } from "../use-workspace-repo-settings";
import { RepoSettingsNotice } from "./repo-settings-notice";
import { SessionStartForm } from "./session-start-form";

/** The state of the repository settings that a start needs. */
type StartSettings = {
  blockedReason: string | null;
  error: string | null;
  refreshError: string | null;
  retry: () => Promise<void>;
};

/** The same guarded start step serves quick actions, approvals, and review feedback. */
export function SessionStartSheet({
  model,
  settings,
  branchesFailure,
  onClose,
  onEdit,
}: {
  model: SessionStartModalModel;
  settings: StartSettings;
  branchesFailure: BranchesFailure | null;
  onClose?: (() => void) | undefined;
  onEdit?: (() => void) | undefined;
}): ReactElement {
  const attemptId = model.phase.kind === "progress" ? model.phase.startupAttemptId : null;
  const attempt = useStartupAttempt(attemptId);
  const showProgress = startupShowsProgress(attempt);
  const isStarting =
    model.isStarting || startupIsPending(attempt) || (attemptId !== null && !showProgress);
  const runner = model.runnerChoice?.reason ? undefined : fixedRunner(model.runnerChoice);
  return (
    <GroupedSheet
      title={model.title}
      intro={
        // An empty intro would leave a gap under the title.
        runner || settings.error || settings.refreshError ? (
          <>
            {runner ? <RunnerLabel runnerId={runner.runnerId} /> : null}
            <RepoSettingsNotice
              error={settings.error}
              refreshError={settings.refreshError}
              onRetry={settings.retry}
            />
          </>
        ) : null
      }
      onClose={onClose ?? (() => model.onOpenChange(false))}
      closable={!isStarting}
    >
      {attemptId && showProgress ? (
        <StartupTrace
          attemptId={attemptId}
          onEditChoices={model.onEditChoices}
          onContinueInBackground={model.onContinueInBackground}
        />
      ) : (
        <SessionStartForm
          model={{ ...model, isStarting }}
          blockedReason={settings.blockedReason}
          branchesFailure={branchesFailure}
          onEdit={onEdit}
        />
      )}
    </GroupedSheet>
  );
}
