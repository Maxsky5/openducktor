import {
  type ResolvedTaskCard as TaskCard,
  type WorkflowRoleId as AgentRole,
} from "@openducktor/workflows";
import { AGENT_SESSION_BACKGROUND_DESCRIPTION } from "@openducktor/frontend-core/lib/agent-session-activity-state";
import { useRouter } from "expo-router";
import {
  type ComponentRef,
  Fragment,
  memo,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useFontScale } from "@/ui/window-metrics";
import { useTaskSessionGroups } from "@/features/tasks/details/use-task-session-groups";
import {
  workflowToneColors,
  workflowViewedPaint,
} from "@/features/tasks/presentation/workflow-tone-paint";
import {
  type TaskWorkflowStep,
  taskWorkflowSteps,
} from "@/features/tasks/details/task-workflow-model";
import { routes, SINGLE_SHEET, switchedSessionParams } from "@/navigation/routes";
import { useAppTheme } from "@/theme/app-theme-context";
import { type AppTheme, sansWeight } from "@/theme/tokens";
import { RoleIcon } from "@/ui/brand-icons";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { useRepoTask } from "@/features/work-owner/use-repo-task";
import { type WorkflowStepMark, workflowStepMarks } from "./workflow-step-marks";

/** One row under the navigation bar, or one column in the side panel of a low or wide window. */
export type WorkflowRailOrientation = "row" | "column";

const ROW_STEP_MIN_WIDTH = 72;

/**
 * The desktop workflow rail of a task session, in the compact `WorkflowRailPreview` form: Spec,
 * Planner, Builder, and QA, each in the color of its state. In a row, each step is a tile of
 * equal width with the role icon and state mark above the role name, so each role is an easy tap
 * target. In a column, each step is a row with the role name and its state. The step of this
 * session has the solid fill of its tone. A step with a session opens its newest session in place, and a step
 * without one opens the start sheet when the host allows that start.
 */
export function SessionWorkflowRail({
  workspaceId,
  repoPath,
  taskId,
  role,
  orientation,
}: {
  workspaceId: string;
  repoPath: string;
  taskId: string;
  role: AgentRole;
  orientation: WorkflowRailOrientation;
}): ReactElement | null {
  const { task } = useRepoTask({ workspaceId: workspaceId, repoPath }, taskId);
  if (!task) return null;
  return (
    <WorkflowRailSteps
      workspaceId={workspaceId}
      repoPath={repoPath}
      task={task}
      role={role}
      column={orientation === "column"}
    />
  );
}

/** What a press on a step does, and how a screen reader names it. */
type StepPress = { hint: string; run: () => void };

function WorkflowRailSteps({
  workspaceId,
  repoPath,
  task,
  role,
  column,
}: {
  workspaceId: string;
  repoPath: string;
  task: TaskCard;
  role: AgentRole;
  column: boolean;
}): ReactElement {
  const theme = useAppTheme();
  const router = useRouter();
  const { groups } = useTaskSessionGroups({ workspaceId, repoPath }, task);
  const steps = useMemo(() => taskWorkflowSteps(task, groups), [groups, task]);
  const fontScale = useFontScale();
  const enlarged = fontScale > 1;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const positions = useRef(new Map<AgentRole | null, number>());
  const scrollToSelected = useCallback(() => {
    const x = positions.current.get(role);
    if (!column && x !== undefined) scroll.current?.scrollTo({ x, animated: false });
  }, [column, role]);
  useEffect(scrollToSelected, [fontScale, scrollToSelected]);
  const content = steps.map((step, index) => {
    const next = steps[index + 1];
    const { session } = step;
    const selected = step.role === role;
    // As on desktop, a step opens its newest session. A step without a session starts one when
    // the host allows that action now.
    const startAction = step.launchActionId;
    let press: StepPress | null = null;
    if (session && !selected) {
      press = {
        hint: `Opens the newest ${step.label} session.`,
        run: () => router.setParams(switchedSessionParams(workspaceId, session)),
      };
    } else if (!session && startAction !== null) {
      press = {
        hint: `Starts a ${step.label} session.`,
        run: () =>
          router.push(
            task.taskWorkflow.launchAction(startAction).context === "human_feedback"
              ? routes.requestChanges(workspaceId, task.id, {
                  kind: "launch",
                  launchActionId: startAction,
                })
              : routes.quickAction(workspaceId, task.id, startAction),
            SINGLE_SHEET,
          ),
      };
    }
    return (
      <Fragment key={step.id}>
        <View
          style={[
            column ? styles.columnHolder : styles.holder,
            !column && enlarged
              ? [styles.enlargedHolder, { minWidth: ROW_STEP_MIN_WIDTH * fontScale }]
              : null,
          ]}
          onLayout={(event) => {
            positions.current.set(step.role, event.nativeEvent.layout.x);
            if (selected) scrollToSelected();
          }}
        >
          <WorkflowStep step={step} selected={selected} press={press} column={column} />
        </View>
        {next ? (
          <View
            style={[
              column ? styles.columnConnector : styles.connector,
              { backgroundColor: theme.desktop.mutedForeground },
            ]}
          />
        ) : null}
      </Fragment>
    );
  });
  if (column) {
    return (
      <View
        style={styles.columnBand}
        accessibilityRole="tablist"
        accessibilityLabel="Task workflow"
      >
        {content}
      </View>
    );
  }
  return (
    <ScrollView
      ref={scroll}
      horizontal
      style={styles.rowScroll}
      contentContainerStyle={styles.band}
      onContentSizeChange={scrollToSelected}
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      accessibilityLabel="Task workflow"
    >
      {content}
    </ScrollView>
  );
}

/** The color of a state mark: success for done, violet for background tasks, else the step text. */
const markColor = (theme: AppTheme, mark: IconName, text: string): string => {
  if (mark === "check") return theme.desktop.successAccent;
  if (mark === "hourglass") return theme.desktop.pendingMuted;
  return text;
};

/** The state marks of a step: a moving spinner or still icons. */
function StepMarks({
  marks,
  text,
  solid,
}: {
  marks: readonly WorkflowStepMark[];
  text: string;
  /** The marks sit on a solid fill, so they all take its foreground. */
  solid: boolean;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <>
      {marks.map((mark) =>
        mark === "spinner" ? (
          <LoaderSpinner key={mark} size={11} color={text} />
        ) : (
          <Icon
            key={mark}
            name={mark}
            size={11}
            colorValue={solid ? text : markColor(theme, mark, text)}
          />
        ),
      )}
    </>
  );
}

const WorkflowStep = memo(function WorkflowStep({
  step,
  selected,
  press,
  column,
}: {
  step: TaskWorkflowStep;
  selected: boolean;
  press: StepPress | null;
  column: boolean;
}): ReactElement {
  const theme = useAppTheme();
  const { tone } = step.state;
  const tint = workflowToneColors(theme, tone);
  // Only the viewed step has a solid fill, the color of its tone, as on desktop.
  const paint = selected ? workflowViewedPaint(theme, tone) : null;
  const colors = paint ? { text: paint.text, icon: paint.text } : tint;
  const viewed = paint ? { backgroundColor: paint.fill, borderColor: "transparent" } : null;
  styles.useVariants({ tone });
  const markView = (
    <StepMarks marks={workflowStepMarks(step.state)} text={colors.text} solid={selected} />
  );
  const content = column ? (
    <View style={[styles.step, styles.columnStep, tone === "optional" && styles.dashed, viewed]}>
      <RoleIcon hint={step.iconHint} size={16} color={colors.icon} />
      <View style={styles.columnText}>
        <Text style={[styles.label, { color: colors.text }]}>{step.label}</Text>
        <Text style={[styles.state, { color: colors.text }]}>{step.stateLabel}</Text>
      </View>
      {markView}
    </View>
  ) : (
    <View style={[styles.step, tone === "optional" && styles.dashed, viewed]}>
      <View style={styles.marks}>
        <RoleIcon hint={step.iconHint} size={14} color={colors.icon} />
        {markView}
      </View>
      <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
        {step.label}
      </Text>
    </View>
  );
  const label = step.state.waitingOnBackground
    ? `${step.label}, ${step.stateLabel}, ${AGENT_SESSION_BACKGROUND_DESCRIPTION}`
    : `${step.label}, ${step.stateLabel}`;
  if (!press) {
    return (
      <View
        accessible
        accessibilityRole="tab"
        accessibilityLabel={label}
        accessibilityState={{ selected }}
      >
        {content}
      </View>
    );
  }
  return (
    <Touchable
      feedback="scale"
      radius={theme.radius.md}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={press.run}
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityHint={press.hint}
      accessibilityState={{ selected }}
    >
      {content}
    </Touchable>
  );
});

const styles = StyleSheet.create((theme) => ({
  // `border-b border-border bg-card px-4 py-2`, as the desktop rail band.
  band: {
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.desktop.border,
    backgroundColor: theme.desktop.raised,
  },
  // The steps of a column fill the side panel, one under the other.
  columnBand: { alignItems: "stretch", gap: 3, padding: theme.space.md },
  rowScroll: { flexGrow: 0, flexShrink: 0 },
  // The steps share the width equally, so each role is a tap target of the same size.
  holder: { flex: 1, minWidth: 0 },
  enlargedHolder: { flexGrow: 1, flexShrink: 0, flexBasis: "auto" },
  columnHolder: { alignSelf: "stretch" },
  // The desktop connectors between the steps are neutral, so the steps carry the tone.
  connector: { width: 8, height: 2, borderRadius: 1 },
  // The connector of a column runs down the middle of the panel, between two steps.
  columnConnector: { alignSelf: "center", width: 2, height: 8, borderRadius: 1 },
  step: {
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: 4,
    paddingVertical: theme.space.xs,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    borderWidth: 1,
    variants: {
      tone: {
        in_progress: {
          borderColor: theme.desktop.infoBorder,
          backgroundColor: theme.desktop.infoTint,
        },
        done: {
          borderColor: theme.desktop.successBorder,
          backgroundColor: theme.desktop.successTint,
        },
        available: { borderColor: theme.desktop.input, backgroundColor: theme.desktop.raised },
        optional: { borderColor: theme.desktop.input, backgroundColor: theme.desktop.raised },
        rejected: {
          borderColor: theme.desktop.rejectedBorder,
          backgroundColor: theme.desktop.rejectedTint,
        },
        waiting_input: {
          borderColor: theme.desktop.warningBorder,
          backgroundColor: theme.desktop.warningTint,
        },
        failed: {
          borderColor: theme.desktop.destructiveBorder,
          backgroundColor: theme.desktop.destructiveTint,
        },
        blocked: { borderColor: theme.desktop.border, backgroundColor: theme.desktop.muted },
      },
    },
  },
  // A step of a column: the role icon, the role name over its state, and the state mark.
  columnStep: {
    minHeight: 46,
    flexDirection: "row",
    justifyContent: "flex-start",
    gap: theme.space.sm,
    paddingHorizontal: 10,
    paddingVertical: theme.space.sm,
  },
  columnText: { flex: 1, minWidth: 0 },
  dashed: { borderStyle: "dashed" },
  marks: { flexDirection: "row", alignItems: "center", gap: 4 },
  label: { ...sansWeight("medium"), maxWidth: "100%", fontSize: 11.5, lineHeight: 15 },
  state: { fontSize: 11, lineHeight: 14, opacity: 0.8 },
}));
