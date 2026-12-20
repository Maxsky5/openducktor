import type { StartupStep } from "@openducktor/contracts";
import {
  startupActiveStep,
  type StartupStepDisplayState,
  startupStepDisplayState,
} from "@openducktor/frontend-core/sessions/startup/startup-trace";
import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ToastStatusIcon, type ToastTone } from "@/feedback/toast-parts";
import { toastStyles } from "@/feedback/toast-styles";
import type { IconName } from "@/ui/icon";
import { SwapTransition } from "@/ui/swap-transition";
import { Text } from "@/ui/text";

const STEP_ICONS = {
  pending: ["circle", "muted"],
  waiting: ["clock", "running"],
  running: ["loader-circle", "running"],
  completed: ["check", "success"],
  warning: ["triangle-alert", "warning"],
  failed: ["circle-alert", "error"],
  not_run: ["x", "muted"],
} satisfies Record<StartupStepDisplayState, [IconName, ToastTone]>;

/** The icon of a step state in the status column of the startup and operation toasts. */
export function StepStatusIcon({ state }: { state: StartupStepDisplayState }): ReactElement {
  const [icon, tone] = STEP_ICONS[state];
  return (
    <SwapTransition swapKey={state}>
      <ToastStatusIcon icon={icon} tone={tone} />
    </SwapTransition>
  );
}

/**
 * The line of a folded startup or operation toast: the position and name of the step that runs,
 * waits, failed, or warned, or of the next pending step. A warning step adds its reason. The caller
 * shows the reason of a failure.
 */
export function ActiveStepLine({
  rows,
}: {
  rows: readonly { step: StartupStep }[];
}): ReactElement | null {
  const step = startupActiveStep(rows);
  if (!step) return null;
  const state = startupStepDisplayState(step);
  const position = rows.findIndex((row) => row.step === step) + 1;
  return (
    <SwapTransition swapKey={`${step.id}:${state}`} style={toastStyles.textColumn}>
      <View style={styles.lines}>
        <Text variant="footnote" tone="tertiary" numberOfLines={1}>
          Step {position} of {rows.length} · {step.label}
        </Text>
        {state === "warning" && step.warning ? (
          <Text variant="footnote" numberOfLines={2} style={toastStyles.warningText}>
            {step.warning}
          </Text>
        ) : null}
      </View>
    </SwapTransition>
  );
}

/** The line under the title of a startup or operation toast: where the work runs. */
export function ToastSubtitle({
  origin,
  accessibilityOrigin = origin,
}: {
  origin: string;
  /** The full origin for assistive technology, when `origin` shortens it. */
  accessibilityOrigin?: string;
}): ReactElement {
  return (
    <Text
      variant="caption1"
      tone="tertiary"
      numberOfLines={1}
      accessibilityLabel={accessibilityOrigin}
      style={[toastStyles.textColumn, styles.subtitle]}
    >
      {origin}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  lines: { gap: theme.space.sm },
  // The subtitle sits 2 points under the title line.
  subtitle: { marginTop: -(theme.space.sm - theme.space.xxs) },
}));
