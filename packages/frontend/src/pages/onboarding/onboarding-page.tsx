import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { RunnerPicker } from "@/components/features/runners/runner-picker";
import { SettingsRunnersSection } from "@/components/features/settings/settings-runners-section";
import { Check, LoaderCircle } from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { OnboardingFrame, OnboardingLayout, type OnboardingStage } from "./onboarding-layout";
import {
  NotificationsStage,
  RuntimeStage,
  WelcomeStage,
  WorkspaceStage,
} from "./onboarding-stages";
import { useOnboardingNotificationSetup } from "./use-onboarding-notification-setup";
import { useOnboardingRuntimeSetup } from "./use-onboarding-runtime-setup";
import { useOnboardingWorkspaceCompletion } from "./use-onboarding-workspace-completion";

type OnboardingPageProps = {
  onComplete: () => void;
  headerActions?: ReactNode;
};

export function OnboardingPage(props: OnboardingPageProps): ReactElement {
  const [selected, setSelected] = useState<string | null>(null);
  const target = useRunnerSelection(undefined, null, selected);
  if (target.isPending)
    return (
      <OnboardingFrame className="max-w-4xl" headerActions={props.headerActions}>
        <p role="status">Loading runners…</p>
      </OnboardingFrame>
    );
  const embedded = target.runner?.kind === "embedded";
  if (target.ready && target.runner && (selected || (embedded && target.options.length === 1))) {
    return (
      <OnboardingSteps
        key={target.runner.runnerId}
        {...props}
        runnerId={target.runner.runnerId}
        embedded={embedded}
      />
    );
  }
  return <RunnerSetup headerActions={props.headerActions} onContinue={setSelected} />;
}

function RunnerSetup({
  headerActions,
  onContinue,
}: {
  headerActions?: ReactNode;
  onContinue: (id: string) => void;
}): ReactElement {
  const choice = useRunnerSelection();
  const { runnerId, options, ready } = choice;
  return (
    <OnboardingFrame className="max-w-4xl" headerActions={headerActions}>
      <section className="grid gap-6 py-6">
        <h1 className="text-3xl font-semibold tracking-tight">
          {options.length ? "Choose a runner" : "Connect your first runner"}
        </h1>
        {options.length ? (
          <div className="grid items-end gap-4 rounded-xl border border-border bg-card p-5 sm:grid-cols-[1fr_auto]">
            <RunnerPicker choice={choice} />
            <Button
              disabled={!ready || !runnerId}
              onClick={() => {
                if (runnerId) {
                  choice.select(runnerId);
                  onContinue(runnerId);
                }
              }}
            >
              Set up workspace
            </Button>
          </div>
        ) : null}
        <div className="min-w-0 rounded-xl border border-border bg-card shadow-sm">
          <SettingsRunnersSection />
        </div>
      </section>
    </OnboardingFrame>
  );
}

function OnboardingSteps({
  onComplete,
  headerActions,
  runnerId,
  embedded,
}: OnboardingPageProps & { runnerId: string; embedded: boolean }): ReactElement {
  const [stage, setStage] = useState<OnboardingStage>("welcome");
  const changeStage = useCallback((nextStage: OnboardingStage): void => {
    if (!document.startViewTransition) {
      setStage(nextStage);
      return;
    }

    const root = document.documentElement;
    root.classList.add("onboarding-stage-transition");
    const transition = document.startViewTransition(() => {
      flushSync(() => setStage(nextStage));
    });
    // Skipping the animation rejects ready but still runs the stage update.
    void transition.ready.catch(() => {});
    const clearTransitionClass = (): void => {
      root.classList.remove("onboarding-stage-transition");
    };
    // updateCallbackDone still reports stage-update failures.
    void transition.finished.then(clearTransitionClass, clearTransitionClass);
  }, []);
  const openWorkspaceStage = useCallback((): void => changeStage("workspace"), [changeStage]);
  const openNotificationsStage = useCallback(
    (): void => changeStage("notifications"),
    [changeStage],
  );
  const runtimeSetup = useOnboardingRuntimeSetup({ runnerId, onContinue: openNotificationsStage });
  const notificationSetup = useOnboardingNotificationSetup({
    settingsSnapshot: runtimeSetup.settingsSnapshot,
    onContinue: openWorkspaceStage,
  });
  const workspaceCompletion = useOnboardingWorkspaceCompletion({
    settingsSnapshot: runtimeSetup.settingsSnapshot,
    onComplete,
  });

  return (
    <OnboardingLayout stage={stage} headerActions={headerActions}>
      {stage === "welcome" ? (
        <WelcomeStage embedded={embedded} onContinue={() => changeStage("runtimes")} />
      ) : null}
      {stage === "runtimes" ? (
        <RuntimeStage
          runtimeDraft={runtimeSetup.runtimeDraft}
          definitions={runtimeSetup.definitions}
          results={runtimeSetup.checkResults}
          requestError={runtimeSetup.requestError}
          discoveryError={runtimeSetup.discoveryError}
          stageError={runtimeSetup.stageError}
          stageErrorRef={runtimeSetup.stageErrorRef}
          activity={runtimeSetup.activity}
          isSaving={runtimeSetup.isSaving}
          checkingRuntimeKinds={runtimeSetup.checkingRuntimeKinds}
          showNoRuntimeWarning={runtimeSetup.showNoRuntimeWarning}
          continueDisabled={runtimeSetup.continueDisabled}
          onChange={runtimeSetup.updateDraft}
          onCheckAgain={() => void runtimeSetup.checkAgain()}
          onRetry={runtimeSetup.retryRuntimeRequests}
          onBack={() => changeStage("welcome")}
          onContinue={() => void runtimeSetup.saveRuntimes()}
        />
      ) : null}
      {stage === "notifications" ? (
        <NotificationsStage
          notifications={notificationSetup.notifications}
          isSaving={notificationSetup.isSaving}
          saveError={notificationSetup.saveError}
          saveErrorRef={notificationSetup.saveErrorRef}
          onUpdateNotifications={notificationSetup.updateNotifications}
          onBack={() => changeStage("runtimes")}
          onContinue={() => void notificationSetup.saveNotifications()}
        />
      ) : null}
      {stage === "workspace" ? (
        <WorkspaceStage
          workspaceState={workspaceCompletion.workspaceState}
          onComplete={workspaceCompletion.completeWorkspace}
          isFinalizing={workspaceCompletion.isFinalizing}
          onBack={() => changeStage("notifications")}
        />
      ) : null}

      <Dialog
        open={runtimeSetup.confirmNoRuntime}
        onOpenChange={(open) => {
          if (!runtimeSetup.isSaving) runtimeSetup.setConfirmNoRuntime(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Continue without a coding agent?</DialogTitle>
            <DialogDescription>
              Agent sessions will not work until you configure and enable a valid coding agent in
              Settings.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={runtimeSetup.isSaving}
              onClick={() => runtimeSetup.setConfirmNoRuntime(false)}
            >
              Cancel
            </Button>
            <Button
              disabled={runtimeSetup.isSaving}
              onClick={() => void runtimeSetup.saveRuntimes(true)}
            >
              {runtimeSetup.isSaving ? (
                <LoaderCircle className="animate-spin" data-icon="inline-start" />
              ) : (
                <Check data-icon="inline-start" />
              )}
              {runtimeSetup.isSaving ? "Saving…" : "Continue without a coding agent"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </OnboardingLayout>
  );
}
