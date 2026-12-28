import type { StartupStep } from "@openducktor/contracts";
import {
  type StartupStepDisplayState,
  startupStepDisplayState,
  startupStepHasDetails,
} from "@openducktor/frontend-core/sessions/startup/startup-trace";
import { terminalCommandSucceeded } from "@openducktor/frontend-core/terminals/terminal-command-result";
import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { TOAST_STATUS_COLUMN, toastStyles } from "@/feedback/toast-styles";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { terminalCommandResultLabel } from "../terminals/terminal-command-result-label";
import { StartupTerminalOutput } from "./startup-terminal-output";
import { StepStatusIcon } from "./step-status";

const STEP_LABELS = {
  pending: "Pending",
  waiting: "Waiting",
  running: "Running",
  completed: "Completed",
  warning: "Warning",
  failed: "Failed",
  not_run: "Did not run",
} satisfies Record<StartupStepDisplayState, string>;
export function StepOutcomeNote({ step }: { step: StartupStep }): ReactElement | null {
  if (step.failure) {
    return (
      <Text variant="footnote" selectable style={toastStyles.errorText}>
        {step.failure.message}
        {step.failure.nextAction ? ` ${step.failure.nextAction}` : ""}
      </Text>
    );
  }
  if (step.warning) {
    return (
      <Text variant="footnote" selectable style={toastStyles.warningText}>
        {step.warning}
      </Text>
    );
  }
  return null;
}

export function StartupStepRow({
  attemptId,
  step,
  last,
  expanded,
  toggle,
}: {
  attemptId: string;
  step: StartupStep;
  last: boolean;
  expanded: boolean;
  toggle: () => void;
}): ReactElement {
  const hasDetails = startupStepHasDetails(step);
  const displayState = startupStepDisplayState(step);
  // A step that has not run takes the muted color. Only the running step is medium, as on desktop.
  const quiet = displayState === "pending" || displayState === "not_run";
  return (
    <View style={styles.step}>
      {last ? null : <View pointerEvents="none" style={styles.line} />}
      <Touchable
        feedback="opacity"
        onPress={toggle}
        disabled={!hasDetails}
        dimWhenDisabled={false}
        accessibilityRole={hasDetails ? "button" : "text"}
        accessibilityState={hasDetails ? { expanded } : undefined}
        accessibilityLabel={`${step.label}. ${STEP_LABELS[displayState]}`}
        style={[styles.stepHeading, last && !expanded ? styles.lastHeading : null]}
      >
        <StepStatusIcon state={displayState} />
        <Text
          variant="subhead"
          weight={displayState === "running" ? "medium" : "regular"}
          tone={quiet ? "tertiary" : "label"}
          style={styles.stepName}
        >
          {step.label}
        </Text>
        {hasDetails ? (
          <View style={toastStyles.endControl}>
            <Icon name={expanded ? "chevron-up" : "chevron-down"} size={16} color="tertiaryLabel" />
          </View>
        ) : null}
      </Touchable>
      <View style={styles.stepBody}>
        <StepOutcomeNote step={step} />
        {expanded ? <StartupStepDetails attemptId={attemptId} step={step} /> : null}
      </View>
    </View>
  );
}

export function StartupStepDetails({
  attemptId,
  step,
}: {
  attemptId: string;
  step: StartupStep;
}): ReactElement {
  return (
    <View style={styles.details}>
      {step.details.map((detail) => (
        <Text key={detail} variant="footnote" tone="tertiary" selectable>
          {detail}
        </Text>
      ))}
      {step.resources?.map((resource) => (
        <Text
          key={`${resource.kind}:${resource.value}`}
          variant="monoSmall"
          tone="tertiary"
          selectable
        >
          {resource.kind}: {resource.value} · {resource.state}
          {resource.nextAction ? `\n${resource.nextAction}` : ""}
        </Text>
      ))}
      {step.action ? (
        <>
          <Text variant="monoSmall" tone="tertiary" selectable>
            {step.action.command}
          </Text>
          {step.action.terminal ? (
            <StartupTerminalOutput attemptId={attemptId} terminal={step.action.terminal} />
          ) : null}
          {step.action.result ? (
            <>
              <Text
                variant="footnote"
                tone="tertiary"
                style={terminalCommandSucceeded(step.action.result) ? null : toastStyles.errorText}
              >
                {terminalCommandResultLabel(step.action.result)}
              </Text>
              <Text variant="monoSmall" tone="tertiary" selectable>
                {step.action.result.outputTail.join("\n")}
              </Text>
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

/** A compact step row, as the desktop trace. The whole row width opens the details of a step. */
const STEP_ROW_HEIGHT = 36;

const styles = StyleSheet.create((theme) => ({
  step: { minWidth: 0 },
  line: {
    position: "absolute",
    left: TOAST_STATUS_COLUMN / 2 - 0.5,
    // The line leaves room around the 16-point icons, so it never touches a ring.
    top: STEP_ROW_HEIGHT / 2 + 10,
    bottom: -STEP_ROW_HEIGHT / 2 + 10,
    width: 1,
    backgroundColor: theme.desktop.border,
  },
  stepBody: { paddingLeft: TOAST_STATUS_COLUMN + theme.space.sm, gap: theme.space.xs },
  stepHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    minHeight: STEP_ROW_HEIGHT,
  },
  stepName: { flex: 1, minWidth: 0 },
  // The last row ends at its label, so the card padding under it matches the padding above.
  lastHeading: { marginBottom: -(STEP_ROW_HEIGHT - theme.type.subhead.lineHeight) / 2 },
  details: { gap: theme.space.xs, paddingBottom: theme.space.sm },
}));
