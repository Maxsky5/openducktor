import {
  REMOTE_ROUTINES_CAPABILITY,
  type Routine,
  type RunnerSummary,
  runtimeKindSchema,
} from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import { routinesQueryOptions } from "@openducktor/frontend-core/queries/routines";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { noNextRunText, routineMoment } from "@openducktor/frontend-core/routines/routine-labels";
import { useRoutineActivation } from "@openducktor/frontend-core/routines/use-routine-activation";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  currentRoutineCard,
  INVALID_ROUTINE_TOOL_RESULT_MESSAGE,
  isInvalidRoutineToolResult,
  readRoutineToolResult,
  type RoutineCardView,
  savedRoutineCard,
  type TranscriptRoutine,
} from "@openducktor/frontend-core/sessions/messages/routine-tool-call";
import { useQuery } from "@tanstack/react-query";
import { type ComponentProps, memo, type ReactElement, type ReactNode, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RunnerIcon } from "@/features/runners/runner-field";
import { useAppTheme } from "@/theme/app-theme-context";
import { monoWeight, sansWeight } from "@/theme/tokens";
import { RuntimeIcon } from "@/ui/brand-icons";
import { ToggleSwitch } from "@/ui/fields";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { RoutinePromptPreview } from "../../routine-prompt-text";
import { ToolCallRow } from "./tool-call-row";

/**
 * The desktop `AgentChatRoutineTool`: the tool line, then the card of the Routine that the call
 * saved.
 */
export const RoutineToolRow = memo(function RoutineToolRow({
  meta,
  displayName,
  ...row
}: ComponentProps<typeof ToolCallRow> & { meta: ToolMeta }): ReactElement {
  const routine = useMemo(() => readRoutineToolResult(meta), [meta]);
  return (
    <View style={styles.section} accessibilityLabel={displayName}>
      <ToolCallRow meta={meta} displayName={displayName} {...row} />
      {routine ? <RoutineCard saved={routine} /> : null}
      {isInvalidRoutineToolResult(meta, routine) ? (
        <Text accessibilityRole="alert" style={styles.invalid}>
          {INVALID_ROUTINE_TOOL_RESULT_MESSAGE}
        </Text>
      ) : null}
    </View>
  );
});

/**
 * The desktop `RoutineCard`: the current Routine, or what the call saved when the Routine is
 * deleted or cannot load. The app has no Routines page, so the card has the switch and no Open.
 */
function RoutineCard({ saved }: { saved: TranscriptRoutine }): ReactElement {
  const { data } = useQuery({
    ...routinesQueryOptions(),
    enabled: useHostCapability(REMOTE_ROUTINES_CAPABILITY),
  });
  const runners = useRunners().data?.runners;
  const current = data?.find(({ id }) => id === saved.routineId);
  const runner = runners?.find((row) =>
    current ? row.runnerId === current.settings.runnerId : row.displayName === saved.runner,
  );
  const view = current ? currentRoutineCard(current, runner?.displayName) : savedRoutineCard(saved);
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.tile}>
          <Icon name="calendar-clock" size={18} colorStyle={styles.muted} />
        </View>
        <View style={styles.heading}>
          <Text style={styles.title}>{view.name}</Text>
          <RoutineTiming view={view} note={data && !current ? "Deleted" : null} />
        </View>
        {current && current.state !== "completed" ? <ActiveSwitch routine={current} /> : null}
      </View>
      <View style={styles.prompt}>
        <RoutinePromptPreview prompt={view.promptStart} />
      </View>
      <RoutineFacts view={view} runnerStatus={runner?.status} />
    </View>
  );
}

function ActiveSwitch({ routine }: { routine: Routine }): ReactElement {
  const { isActive, setActive } = useRoutineActivation(routine);
  return (
    <ToggleSwitch
      accessibilityLabel={`${routine.settings.name} is active`}
      value={isActive}
      onValueChange={setActive}
    />
  );
}

/** The schedule, then the next run or what stops it. */
function RoutineTiming({
  view,
  note,
}: {
  view: RoutineCardView;
  note: string | null;
}): ReactElement {
  const { nextRunAt, problem, scheduleKind, scheduleText } = view;
  const nextRun = useMinuteClockLabel((now) =>
    nextRunAt === null ? noNextRunText(view) : `Next run: ${routineMoment(nextRunAt, now)}`,
  );
  const status =
    note ?? problem ?? (scheduleKind === "once" && nextRunAt !== null ? null : nextRun);
  return (
    <>
      <Text style={[styles.schedule, scheduleKind === "cron" ? styles.cron : null]}>
        {scheduleText}
      </Text>
      {status ? (
        <Text style={[styles.status, problem && !note ? styles.problem : null]}>{status}</Text>
      ) : null}
    </>
  );
}

function Fact({ icon, children }: { icon: ReactNode; children: string }): ReactElement {
  return (
    <View style={styles.fact}>
      {icon}
      <Text numberOfLines={1} style={styles.factText}>
        {children}
      </Text>
    </View>
  );
}

function RoutineFacts({
  view,
  runnerStatus,
}: {
  view: RoutineCardView;
  runnerStatus: RunnerSummary["status"] | undefined;
}): ReactElement {
  const theme = useAppTheme();
  const runtime = runtimeKindSchema.safeParse(view.runtimeKind);
  return (
    <View style={styles.facts}>
      <Fact icon={runtime.success ? <RuntimeIcon runtimeKind={runtime.data} size={14} /> : null}>
        {view.model}
      </Fact>
      <Fact icon={<RunnerIcon status={runnerStatus} size={14} />}>
        {view.runner ?? "No runner"}
      </Fact>
      <Fact icon={<Icon name="git-branch" size={14} colorValue={theme.desktop.mutedForeground} />}>
        {view.place}
      </Fact>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.space.sm },
  invalid: {
    ...sansWeight("regular"),
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.destructive,
    paddingHorizontal: theme.space.xs,
  },
  // The card of `TaskToolRow`.
  card: {
    marginBottom: theme.space.md,
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.raised,
    boxShadow: theme.shadows.card,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.md,
    paddingHorizontal: theme.space.lg,
    paddingVertical: 14,
  },
  tile: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.muted,
  },
  heading: { flex: 1, minWidth: 0 },
  muted: { color: theme.desktop.mutedForeground },
  title: {
    ...sansWeight("semibold"),
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.2,
    color: theme.desktop.cardForeground,
  },
  schedule: {
    ...sansWeight("regular"),
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.cardForeground,
  },
  cron: { ...monoWeight("regular"), fontSize: 13 },
  status: {
    ...sansWeight("regular"),
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.mutedForeground,
  },
  problem: { color: theme.desktop.warningMuted },
  prompt: {
    paddingHorizontal: theme.space.lg,
    paddingVertical: theme.space.md,
    borderTopWidth: 1,
    borderColor: theme.desktop.border,
  },
  facts: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: theme.space.lg,
    rowGap: 6,
    paddingHorizontal: theme.space.lg,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.muted,
  },
  fact: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  factText: {
    ...sansWeight("regular"),
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 16,
    color: theme.desktop.mutedForeground,
  },
}));
