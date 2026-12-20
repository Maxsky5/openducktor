import type { BackgroundOperationStep } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  backgroundOperationStatus,
  backgroundStepStatus,
  canFinishClosingTask,
} from "@openducktor/frontend-core/operations/background-operation-presentation";
import {
  backgroundAttemptOrigin,
  type BackgroundAttempt,
} from "@openducktor/frontend-core/operations/background-operation-store";
import { useBackgroundAttempts } from "@openducktor/frontend-core/operations/use-background-attempts";
import { useRouter } from "expo-router";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useStore } from "zustand";
import { useFeedbackStore } from "@/app-shell/app-services";
import { startupCoveredBy } from "@/feedback/feedback-store";
import { routes } from "@/navigation/routes";
import { ToastControls, ToastStatusIcon, type ToastTone } from "@/feedback/toast-parts";
import { toastStyles } from "@/feedback/toast-styles";
import { Button } from "@/ui/button";
import type { IconName } from "@/ui/icon";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { SwapTransition } from "@/ui/swap-transition";
import { Text } from "@/ui/text";
import {
  useStartupPresentation,
  useStartupPresentationActions,
} from "./startup-presentation-context";
import { StartupStepRow } from "./startup-step-row";
import { ActiveStepLine, StepStatusIcon, ToastSubtitle } from "./step-status";

const OPERATION_ICONS = {
  running: "loader-circle",
  succeeded: "check",
  failed: "circle-alert",
  unconfirmed: "triangle-alert",
} satisfies Record<BackgroundAttempt["phase"], IconName>;
const OPERATION_TONES = {
  running: "running",
  succeeded: "success",
  failed: "error",
  unconfirmed: "warning",
} satisfies Record<BackgroundAttempt["phase"], ToastTone>;

const NO_STEPS: readonly BackgroundOperationStep[] = [];

/** The toast of an operation that runs on the host, in the layout of the startup toast. */
export function BackgroundOperationCard({ attempt }: { attempt: BackgroundAttempt }): ReactElement {
  const { expanded, toggle } = useStartupPresentation();
  const steps = attempt.progress?.steps ?? NO_STEPS;
  const opened = expanded[attempt.id];
  const open = steps.length > 0 && opened?.has("progress") === true;
  // An opened failed step shows its own failure under it.
  const failure =
    attempt.phase === "failed" &&
    attempt.message &&
    (!open || !steps.some((step) => step.failure?.message === attempt.message))
      ? attempt.message
      : undefined;
  return (
    <View style={styles.content} accessibilityLiveRegion="polite">
      <OperationHeader attempt={attempt} steps={steps} open={open} />
      {open ? (
        <View>
          {steps.map((step, index) => (
            <StartupStepRow
              key={step.id}
              attemptId={attempt.id}
              step={step}
              last={index === steps.length - 1}
              expanded={opened?.has(step.id) === true}
              toggle={() => toggle(attempt.id, step.id)}
            />
          ))}
        </View>
      ) : (
        <ActiveStepLine rows={steps.map((step) => ({ step }))} />
      )}
      {attempt.phase === "running" && steps.length === 0 ? (
        <Text variant="footnote" tone="tertiary" style={toastStyles.textColumn}>
          Waiting for the host…
        </Text>
      ) : null}
      {attempt.progress?.phase === "succeeded" && steps.length === 0 ? (
        <Text variant="footnote" tone="tertiary" style={toastStyles.textColumn}>
          No changes needed.
        </Text>
      ) : null}
      {failure ? (
        <Text variant="footnote" style={[toastStyles.textColumn, toastStyles.errorText]}>
          {failure}
        </Text>
      ) : null}
      {attempt.phase === "unconfirmed" ? (
        <Text variant="footnote" style={[toastStyles.textColumn, toastStyles.warningText]}>
          {attempt.message}
        </Text>
      ) : null}
    </View>
  );
}

function OperationHeader({
  attempt,
  steps,
  open,
}: {
  attempt: BackgroundAttempt;
  steps: readonly BackgroundOperationStep[];
  open: boolean;
}): ReactElement {
  const { backgroundOperations } = useClientConnection();
  const { toggle } = useStartupPresentationActions();
  const { id, phase } = attempt;
  const running = phase === "running";
  return (
    <>
      <View style={toastStyles.header}>
        <SwapTransition swapKey={phase}>
          <ToastStatusIcon icon={OPERATION_ICONS[phase]} tone={OPERATION_TONES[phase]} />
        </SwapTransition>
        <View style={toastStyles.heading}>
          <Text variant="headline" accessibilityRole="header" numberOfLines={2}>
            {attempt.action} · {backgroundOperationStatus[phase]}
          </Text>
        </View>
        <ToastControls
          expanded={open}
          onToggle={steps.length > 0 ? () => toggle(id, "progress") : undefined}
          toggleLabels={{ expand: "Show operation steps", collapse: "Hide operation steps" }}
          // A running operation keeps running. Its toast hides until the operation ends.
          onClose={() => backgroundOperations.dismissToast(id)}
          closeLabel={running ? "Hide until the operation ends" : "Dismiss"}
        />
      </View>
      <ToastSubtitle origin={backgroundAttemptOrigin(attempt)} />
    </>
  );
}

function OperationStep({
  step,
  detailed,
}: {
  step: BackgroundOperationStep;
  detailed?: boolean;
}): ReactElement {
  const quiet = step.state === "pending" || step.state === "not_run";
  return (
    <View style={styles.step}>
      <View
        style={styles.stepRow}
        accessible
        accessibilityLabel={`${step.label}. ${backgroundStepStatus[step.state]}`}
      >
        <StepStatusIcon state={step.state} />
        <Text
          variant="subhead"
          weight="medium"
          tone={quiet ? "secondary" : "label"}
          style={styles.stepLabel}
        >
          {step.label}
        </Text>
        <Text variant="footnote" tone={step.state === "failed" ? "red" : "secondary"}>
          {backgroundStepStatus[step.state]}
        </Text>
      </View>
      {detailed ? (
        <View style={[toastStyles.textColumn, styles.stepDetails]}>
          {step.details.map((detail) => (
            <Text key={detail} variant="footnote">
              {detail}
            </Text>
          ))}
          {step.resources?.map((resource) => (
            <Text key={`${resource.kind}:${resource.value}`} variant="footnote" tone="secondary">
              {resource.state === "removed" ? "Removed " : ""}
              {resource.value}
            </Text>
          ))}
          {step.failure ? (
            <Text variant="footnote" tone="red">
              {step.failure.message}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function BackgroundOperationResults() {
  const { backgroundOperations } = useClientConnection();
  const feedback = useFeedbackStore();
  const covered = useStore(
    feedback.store,
    (state) => startupCoveredBy(state) || state.nativeModalCount > 0,
  );
  const next = useBackgroundAttempts().find(
    (attempt) => attempt.phase === "failed" && !attempt.failureDismissed,
  );
  const router = useRouter();
  const [showing, setShowing] = useState<BackgroundAttempt>();
  const [closing, setClosing] = useState<"dismiss" | "finish">();
  if (!showing && !covered && next) setShowing(next);
  if (!showing) return null;
  const { id, target, workspace, progress } = showing;
  const steps = progress?.steps ?? [];
  return (
    <InPlaceSheet
      title={`${showing.action} failed`}
      visible={!closing}
      onClose={() => setClosing("dismiss")}
      onDismiss={() => {
        backgroundOperations.dismissFailure(id);
        setShowing(undefined);
        setClosing(undefined);
        if (closing === "finish" && target.kind === "task")
          router.push(routes.task(workspace.workspaceId, target.taskId, "close"));
      }}
      footer={
        target.kind === "task" && canFinishClosingTask(showing) ? (
          <Button
            label="Finish closing task"
            variant="filled"
            size="lg"
            fill
            onPress={() => setClosing("finish")}
          />
        ) : undefined
      }
    >
      <Text tone="secondary">{backgroundAttemptOrigin(showing)}</Text>
      {steps.map((step) => (
        <OperationStep key={step.id} step={step} detailed />
      ))}
      {showing.message && !steps.some((step) => step.failure?.message === showing.message) ? (
        <Text tone="red">{showing.message}</Text>
      ) : null}
      {progress?.phase === "failed" ? <Text>{progress.failure.nextAction}</Text> : null}
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.space.sm, padding: theme.space.md },
  steps: { gap: theme.space.xs },
  step: { gap: theme.space.xxs },
  stepRow: { flexDirection: "row", alignItems: "center", gap: theme.space.md, minHeight: 28 },
  stepLabel: { flex: 1, minWidth: 0 },
  stepDetails: { gap: theme.space.xxs },
}));
