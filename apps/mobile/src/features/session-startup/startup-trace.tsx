import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  startupActiveStep,
  startupFailureRows,
  startupHasWarningOrFailure,
  startupIsCleanReady,
  startupStepDisplayState,
  startupTraceRows,
} from "@openducktor/frontend-core/sessions/startup/startup-trace";
import {
  useStartupAttempt,
  type StartupPresentation,
  type StartupAttempt,
} from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import {
  startupIsPending,
  startupPhaseEnded,
} from "@openducktor/frontend-core/sessions/startup/startup-navigation";
import { type ReactElement, useState } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { SwapTransition } from "@/ui/swap-transition";
import { useAnnounce } from "@/ui/use-announce";
import { ToastControls, ToastStatusIcon, type ToastTone } from "@/feedback/toast-parts";
import { toastStyles } from "@/feedback/toast-styles";
import { StartupStepDetails, StartupStepRow } from "./startup-step-row";
import { ActiveStepLine, ToastSubtitle } from "./step-status";
import { useStartupPresentation } from "./startup-presentation-context";
import { StartupSavedSession } from "./startup-saved-session";
import { StartupAttemptActions } from "./startup-attempt-actions";
import { StartupInstructionNotice } from "./startup-instruction-notice";

/**
 * The title of a start: what runs, or how the start ended, as the desktop startup toast. A task start
 * names its role.
 */
function startupTitle(attempt: StartupAttempt): string {
  const task = attempt.origin.scope.kind === "task";
  const subject = task ? `${attempt.roleLabel ?? "Task"} session` : "Session";
  if (attempt.status.confirmation === "unconfirmed") return `${subject} start not confirmed`;
  switch (attempt.status.phase) {
    case "waiting":
      return "Waiting to start";
    case "ready":
      return startupHasWarningOrFailure(attempt)
        ? `${subject} ready with a warning`
        : `${subject} ready`;
    case "failed":
      return task ? `Could not start ${subject}` : "Could not start session";
    case "canceled":
      return `${subject} start canceled`;
    default:
      return task ? `Starting ${subject}` : "Starting session";
  }
}

const PHASE_ICONS = {
  submitting: "loader-circle",
  waiting: "clock",
  running: "loader-circle",
  settling: "loader-circle",
  ready: "check",
  failed: "circle-alert",
  canceled: "x",
} satisfies Record<StartupAttempt["status"]["phase"], IconName>;
const PHASE_TONES = {
  submitting: "running",
  waiting: "running",
  running: "running",
  settling: "running",
  ready: "success",
  failed: "error",
  canceled: "muted",
} satisfies Record<StartupAttempt["status"]["phase"], ToastTone>;

type StartupTraceRow = ReturnType<typeof startupTraceRows>[number];

export function StartupTrace({
  attemptId,
  onContinueInBackground,
  onEditChoices,
  presentation: expectedPresentation = "dialog",
  detailsMaxHeight,
}: {
  attemptId: string;
  onContinueInBackground?: (() => void) | undefined;
  onEditChoices?: (() => void) | undefined;
  presentation?: StartupPresentation;
  detailsMaxHeight?: number;
}): ReactElement | null {
  const attempt = useStartupAttempt(attemptId);
  const traceState = useStartupPresentation();
  const compact = expectedPresentation !== "dialog";
  const inline = expectedPresentation === "inline";
  const rows = attempt ? startupTraceRows(attempt) : [];
  const traceAvailable = rows.length > 0;
  const isCleanReady = startupIsCleanReady(attempt);
  const inlineOverride = traceState.inlineProgressOverride[attemptId];
  const progressOpen =
    traceAvailable &&
    (!compact
      ? true
      : inline
        ? (inlineOverride ?? !isCleanReady)
        : traceState.expanded[attemptId]?.has("progress") === true);
  const [progressViewed, setProgressViewed] = useState(progressOpen);
  useAnnounce(startupAnnouncement(attempt, expectedPresentation));
  if (!attempt || attempt.presentation !== expectedPresentation) return null;
  const toggleProgress =
    compact && traceAvailable
      ? () => {
          setProgressViewed(true);
          if (inline) traceState.setInlineProgressOpen(attemptId, !progressOpen);
          else traceState.toggle(attemptId, "progress");
        }
      : undefined;
  return (
    <View
      style={[
        styles.root,
        compact ? styles.compact : styles.full,
        inline ? styles.inlineCard : null,
      ]}
    >
      <StartupTraceHeader
        attempt={attempt}
        compact={compact}
        progressExpanded={progressOpen}
        onToggleProgress={toggleProgress}
      />
      <StartupTraceSummary
        attempt={attempt}
        rows={rows}
        compact={compact}
        progressOpen={progressOpen}
      />
      {traceAvailable ? (
        <StartupTraceDetails
          key={attemptId}
          attempt={attempt}
          rows={rows}
          compact={compact}
          mounted={progressOpen || progressViewed}
          visible={progressOpen}
          maxHeight={detailsMaxHeight}
        />
      ) : (
        <StartupStatusDetails
          key={attemptId}
          attempt={attempt}
          compact={compact}
          maxHeight={detailsMaxHeight}
        />
      )}
      <StartupInstructionNotice instruction={attempt.instruction} style={toastStyles.textColumn} />
      <StartupAttemptActions
        attempt={attempt}
        onContinueInBackground={onContinueInBackground}
        onEditChoices={onEditChoices}
      />
    </View>
  );
}

function StartupTraceHeader({
  attempt,
  compact,
  progressExpanded,
  onToggleProgress,
}: {
  attempt: StartupAttempt;
  compact: boolean;
  progressExpanded: boolean;
  onToggleProgress: (() => void) | undefined;
}): ReactElement {
  const phase = attempt.status.phase;
  const hasWarningOrFailure = startupHasWarningOrFailure(attempt);
  const readyWithWarnings = phase === "ready" && hasWarningOrFailure;
  // An outcome that the host has not confirmed is a warning, not a failure.
  const unconfirmed = attempt.status.confirmation === "unconfirmed";
  const warns = readyWithWarnings || unconfirmed;
  const phaseIcon: IconName = warns ? "triangle-alert" : PHASE_ICONS[phase];
  const phaseTone: ToastTone = warns ? "warning" : PHASE_TONES[phase];
  const phaseLabel = startupTitle(attempt);
  const workspace = attempt.origin.workspaceId.split(/[\\/]/).filter(Boolean).at(-1);
  const scope = attempt.origin.scope.kind === "task" ? ` · ${attempt.origin.scope.taskId}` : "";
  return (
    <>
      <View style={toastStyles.header}>
        <SwapTransition swapKey={phaseIcon}>
          <ToastStatusIcon icon={phaseIcon} tone={phaseTone} />
        </SwapTransition>
        <View style={toastStyles.heading}>
          <SwapTransition swapKey={phaseLabel}>
            <Text
              variant="headline"
              accessibilityRole={compact ? "header" : "text"}
              numberOfLines={2}
              style={styles.title}
            >
              {phaseLabel}
            </Text>
          </SwapTransition>
        </View>
        <StartupHeaderControls
          attempt={attempt}
          progressExpanded={progressExpanded}
          onToggleProgress={onToggleProgress}
        />
      </View>
      <ToastSubtitle
        origin={`${workspace}${scope}`}
        accessibilityOrigin={`${attempt.origin.workspaceId}${scope}`}
      />
    </>
  );
}

function StartupHeaderControls({
  attempt,
  progressExpanded,
  onToggleProgress,
}: {
  attempt: StartupAttempt;
  progressExpanded: boolean;
  onToggleProgress: (() => void) | undefined;
}): ReactElement | null {
  const { startupAttempts } = useClientConnection();
  if (attempt.presentation === "dialog") return null;
  const settled = !startupIsPending(attempt);
  // A pending start keeps its inline card. Its toast hides until the start ends.
  const closes = settled || attempt.presentation === "notification";
  if (!onToggleProgress && !closes) return null;
  return (
    <ToastControls
      expanded={progressExpanded}
      onToggle={onToggleProgress}
      toggleLabels={{ expand: "Show startup progress", collapse: "Hide startup progress" }}
      onClose={closes ? () => startupAttempts.dismiss(attempt.id) : undefined}
      closeLabel={
        settled || startupPhaseEnded(attempt)
          ? "Dismiss startup progress"
          : "Hide until the session starts"
      }
    />
  );
}

/** The color of the reason line: a warning for an unknown outcome or a ready session. */
function startupErrorStyle(attempt: StartupAttempt) {
  if (attempt.status.confirmation === "unconfirmed" || attempt.status.phase === "ready")
    return toastStyles.warningText;
  return toastStyles.errorText;
}

/** The reason line. An unknown outcome adds what to do before a new send. */
function startupErrorText(attempt: StartupAttempt): string | undefined {
  if (attempt.status.confirmation !== "unconfirmed") return attempt.error;
  return [attempt.error, "Check the session before you send again."].filter(Boolean).join(" ");
}

function StartupTraceSummary({
  attempt,
  rows,
  compact,
  progressOpen,
}: {
  attempt: StartupAttempt;
  rows: readonly StartupTraceRow[];
  compact: boolean;
  progressOpen: boolean;
}): ReactElement | null {
  if (!compact || rows.length === 0 || progressOpen) return null;
  return (
    <>
      <ActiveStepLine rows={rows} />
      {startupErrorText(attempt) ? (
        <Text
          variant="footnote"
          numberOfLines={2}
          selectable
          style={[toastStyles.textColumn, startupErrorStyle(attempt)]}
        >
          {startupErrorText(attempt)}
        </Text>
      ) : null}
    </>
  );
}

function StartupTraceDetails({
  attempt,
  rows,
  compact,
  mounted,
  visible,
  maxHeight,
}: {
  attempt: StartupAttempt;
  rows: readonly StartupTraceRow[];
  compact: boolean;
  mounted: boolean;
  visible: boolean;
  maxHeight: number | undefined;
}): ReactElement | null {
  const traceState = useStartupPresentation();
  const { height } = useWindowDimensions();
  const [initialOffset] = useState(() => ({
    x: 0,
    y: traceState.scroll.get(attempt.id) ?? 0,
  }));
  if (!mounted) return null;
  const attemptId = attempt.id;
  return (
    <View
      style={visible ? styles.progress : styles.hiddenProgress}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
    >
      <ScrollView
        style={[
          styles.scroll,
          { maxHeight: maxHeight ?? (compact ? 240 : Math.min(360, height * 0.5)) },
        ]}
        contentContainerStyle={compact ? undefined : styles.steps}
        // Android flashes the indicator each time the toast opens its steps, also when they fit.
        showsVerticalScrollIndicator={!compact}
        nestedScrollEnabled
        bounces={false}
        alwaysBounceVertical={false}
        overScrollMode="never"
        keyboardShouldPersistTaps="handled"
        contentOffset={initialOffset}
        onScroll={(event) => traceState.scroll.set(attemptId, event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={100}
      >
        {/* Keep expanded read-only terminal pages attached while startup rows change height. */}
        {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
        {rows.map(({ id, step }, index) => (
          <StartupStepRow
            key={id}
            attemptId={attemptId}
            step={step}
            last={index === rows.length - 1}
            expanded={traceState.expanded[attemptId]?.has(id) === true}
            toggle={() => traceState.toggle(attemptId, id)}
          />
        ))}
        {startupErrorText(attempt) ? (
          <Text
            variant="footnote"
            selectable
            style={[toastStyles.textColumn, startupErrorStyle(attempt)]}
          >
            {startupErrorText(attempt)}
          </Text>
        ) : null}
        <StartupSavedSession attempt={attempt} />
      </ScrollView>
    </View>
  );
}

function StartupStatusDetails({
  attempt,
  compact,
  maxHeight,
}: {
  attempt: StartupAttempt;
  compact: boolean;
  maxHeight: number | undefined;
}): ReactElement | null {
  const { height } = useWindowDimensions();
  const traceState = useStartupPresentation();
  const [initialOffset] = useState(() => ({
    x: 0,
    y: traceState.scroll.get(attempt.id) ?? 0,
  }));
  const failures = startupFailureRows(attempt);
  if (!startupErrorText(attempt) && failures.length === 0 && attempt.ownership.state !== "saved")
    return null;
  return (
    <ScrollView
      style={[
        styles.scroll,
        { maxHeight: maxHeight ?? (compact ? 240 : Math.min(360, height * 0.5)) },
      ]}
      contentContainerStyle={[toastStyles.textColumn, styles.statusDetails]}
      nestedScrollEnabled
      bounces={false}
      alwaysBounceVertical={false}
      overScrollMode="never"
      keyboardShouldPersistTaps="handled"
      contentOffset={initialOffset}
      onScroll={(event) => traceState.scroll.set(attempt.id, event.nativeEvent.contentOffset.y)}
      scrollEventThrottle={100}
    >
      {startupErrorText(attempt) ? (
        <Text variant="footnote" selectable style={startupErrorStyle(attempt)}>
          {startupErrorText(attempt)}
        </Text>
      ) : null}
      {/* Failure output keeps its terminal page and selection while saved-session details change. */}
      {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
      {failures.map(({ id, step }) => (
        <View key={id} style={styles.failure}>
          {step.failure ? (
            <Text variant="footnote" selectable style={toastStyles.errorText}>
              {step.failure.message}
              {step.failure.nextAction ? ` ${step.failure.nextAction}` : ""}
            </Text>
          ) : null}
          <StartupStepDetails attemptId={attempt.id} step={step} />
        </View>
      ))}
      <StartupSavedSession attempt={attempt} />
    </ScrollView>
  );
}

function startupAnnouncement(
  attempt: StartupAttempt | null,
  expectedPresentation: StartupPresentation,
): string | null {
  if (!attempt || attempt.presentation !== expectedPresentation) return null;
  const current = attempt.status.confirmation === "current";
  const activeStep = startupActiveStep(startupTraceRows(attempt));
  const state = activeStep ? startupStepDisplayState(activeStep).replace("_", " ") : undefined;
  const stepAnnouncement = activeStep ? ` ${activeStep.label}. ${state}.` : "";
  const failure = attempt.error ? ` ${attempt.error}` : "";
  return `${startupTitle(attempt)}.${current ? stepAnnouncement : " Waiting for the host to confirm the result."}${failure}`;
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.sm, flexShrink: 1, minHeight: 0 },
  full: { maxHeight: "100%", padding: theme.layout.screenPadding },
  compact: { padding: theme.space.md },
  inlineCard: {
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.raised,
  },
  title: { minWidth: 0 },
  progress: { flexShrink: 1, minHeight: 0 },
  hiddenProgress: { display: "none" },
  scroll: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  steps: { paddingBottom: theme.space.xs },
  statusDetails: { gap: theme.space.sm },
  failure: { gap: theme.space.xs },
}));
