import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { SettingsRunnersSection } from "@/components/features/settings/settings-runners-section";
import { Check, LoaderCircle, Server } from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
  const [started, setStarted] = useState<string | null>(null);
  const target = useRunnerSelection(undefined, null, started);
  if (target.isPending)
    return (
      <OnboardingFrame className="max-w-4xl" headerActions={props.headerActions}>
        <p role="status">Loading runners…</p>
      </OnboardingFrame>
    );
  // The steps keep their runner and drafts when the connection drops or another runner appears.
  if (!started && target.ready && target.runner?.kind === "embedded" && target.options.length === 1)
    setStarted(target.runner.runnerId);
  if (started) {
    return (
      <OnboardingSteps
        key={started}
        {...props}
        runnerId={started}
        embedded={target.runner?.kind === "embedded"}
        unavailable={target.reason}
        onChooseRunner={() => setStarted(null)}
      />
    );
  }
  return (
    <OnboardingFrame className="max-w-3xl" headerActions={props.headerActions}>
      <section className="my-auto grid gap-6 py-10 sm:pb-24">
        <h1 className="text-center text-3xl font-semibold tracking-tight">
          Where will your agents run?
        </h1>
        <div className="min-w-0 rounded-xl border border-border bg-card shadow-sm">
          <SettingsRunnersSection
            next={{
              label: "Set up workspace",
              disabled: false,
              onSelect: (id) => {
                target.select(id);
                setStarted(id);
              },
            }}
          />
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
  unavailable,
  onChooseRunner,
}: OnboardingPageProps & {
  runnerId: string;
  embedded: boolean;
  /** Why the runner cannot work now. The steps keep their drafts until it returns. */
  unavailable: string | null;
  onChooseRunner: () => void;
}): ReactElement {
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
      {/* The workspace step shows the state of its own runner. */}
      {unavailable && stage !== "workspace" ? (
        <Alert variant="warning" className="mb-4 flex-wrap items-center">
          <AlertDescription className="flex-1 wrap-anywhere">{unavailable}</AlertDescription>
          <Button type="button" size="sm" variant="outline" onClick={onChooseRunner}>
            <Server /> Choose another runner
          </Button>
        </Alert>
      ) : null}
      {stage === "welcome" ? (
        <WelcomeStage embedded={embedded} onContinue={() => changeStage("runtimes")} />
      ) : null}
      {stage === "runtimes" ? (
        <fieldset disabled={unavailable !== null} className="min-w-0">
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
        </fieldset>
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
              disabled={runtimeSetup.isSaving || unavailable !== null}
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
