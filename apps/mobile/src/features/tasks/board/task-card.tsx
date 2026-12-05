import { taskIssueType } from "@openducktor/workflows";
import type { AgentSessionRecord, WorkspaceRef } from "@openducktor/contracts";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { agentSessionListQueryOptions } from "@openducktor/frontend-core/queries/agent-sessions";
import type {
  KanbanTaskActivityState,
  KanbanTaskSession,
} from "@openducktor/frontend-core/tasks/board/kanban-task-activity";
import {
  type ResolvedTaskCard as TaskCardData,
  type WorkflowRoleId as AgentRole,
} from "@openducktor/workflows";
import type { SessionTargetOptions } from "@openducktor/frontend-core/tasks/board/session-target-resolution";
import { useQuery } from "@tanstack/react-query";
import { memo, type ReactElement, type RefObject, use, useCallback, useMemo, useRef } from "react";
import { type DimensionValue, Platform, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { useFontScale } from "@/ui/window-metrics";
import { withAlpha } from "@/theme/color-alpha";
import { ActionMenu, type ActionMenuHandle, type ActionMenuItem } from "@/ui/action-menu";
import { AndroidTapButton } from "@/ui/android-tap-button";
import { BadgePlaceholder } from "@/ui/badge";
import { BorderRay } from "@/ui/border-ray";
import { haptics } from "@/ui/haptics";
import { TextPlaceholder } from "@/ui/placeholders";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { issueTypePaint } from "../presentation/task-badge-paint";
import {
  PriorityBadge,
  TaskLabelChip,
  TaskLabelCountChip,
  TaskStatusChips,
} from "../presentation/task-badges";
import { IssueTypeMark } from "../presentation/task-chip";
import { useCopyTaskId } from "../presentation/use-copy-task-id";
import {
  CardActionsPlaceholder,
  CardMenuButton,
  CardPrimaryAction,
  CONTROL_GAP,
  LiveSessionChip,
} from "./task-card-actions";
import { LaneShownContext } from "./lane-shown-context";
import {
  buildTaskCardModel,
  type TaskCardAction,
  type TaskCardModel,
  type TaskCardSessionState,
} from "./task-card-model";

export type TaskCardHandlers = {
  onOpenDetails: (task: TaskCardData) => void;
  onAction: (
    task: TaskCardData,
    action: TaskCardAction,
    sessionOptionsByRole: TaskCardModel["sessionOptionsByRole"],
  ) => void;
  onOpenSession: (task: TaskCardData, role: AgentRole, options: SessionTargetOptions) => void;
};

export type TaskCardProps = TaskCardHandlers & {
  task: TaskCardData;
  workspace: WorkspaceRef;
  taskSessions: KanbanTaskSession[];
  activeSessionRole: AgentRole | undefined;
  taskActivityState: KanbanTaskActivityState;
  /** The target that the task branch is merged into. The card then proposes Close Task. */
  mergedTarget: string | undefined;
  /** Why the pull request sync could not close the task. The card shows it and proposes Close Task. */
  autoCloseFailure: string | undefined;
  /** True when the card shows in the detail area next to the board. */
  selected: boolean;
};

const SHORTCUT_PREFIX = "session:";
const COPY_ID = "copy_id";
const NO_HISTORY: readonly AgentSessionRecord[] = [];

/**
 * Every action of a card for its menu, as the desktop card menu: the other workflow actions,
 * the sessions to open, and Copy Task ID, which the desktop card shows next to the ID.
 */
const menuItems = (model: TaskCardModel): ActionMenuItem[] => [
  ...model.menu.map((item) => ({
    id: item.id,
    title: item.title,
    icon: item.icon,

    destructive: item.destructive,
    disabled: item.disabled,
    command: item.command,
  })),
  ...model.shortcuts.map((shortcut): ActionMenuItem => ({
    id: `${SHORTCUT_PREFIX}${shortcut.role}`,
    title: `Open ${shortcut.label}`,
    icon: "square-arrow-out-up-right",
  })),
  { id: COPY_ID, title: "Copy Task ID", icon: "copy" },
];

/**
 * The frame style of a card: the detail selection, a live session, or the plain outline. A board
 * renders many cards, so each picks a plain style entry instead of a stylesheet variant, which
 * runs native code on each render.
 */
const cardFrame = (
  selected: boolean,
  model: TaskCardModel,
): "selectedFrame" | "runningFrame" | "waitingFrame" | "backgroundFrame" | "idleFrame" => {
  if (selected) return "selectedFrame";
  return model.frame ? LIVE_FRAMES[model.frame] : "idleFrame";
};

const LIVE_FRAMES = {
  running: "runningFrame",
  waiting_input: "waitingFrame",
  background: "backgroundFrame",
} as const satisfies Record<TaskCardSessionState, string>;

/**
 * A dense board card after the desktop card: the title on up to two lines, the status badges,
 * then a footer with the issue type, the priority, the ID, and the next workflow action as a
 * compact control. The chevron and a long press open the other actions. A live session colors
 * the frame sky, amber while it waits for input, or violet while it waits on background tasks,
 * and takes the place of the next action.
 */
export const TaskCard = memo(function TaskCard({
  task,
  workspace,
  taskSessions,
  activeSessionRole,
  taskActivityState,
  mergedTarget,
  autoCloseFailure,
  selected,
  onOpenDetails,
  onAction,
  onOpenSession,
}: TaskCardProps): ReactElement {
  const { data: historicalSessions = NO_HISTORY } = useQuery(
    agentSessionListQueryOptions(workspace, task.id),
  );
  const model = useMemo(
    () =>
      buildTaskCardModel({
        task,
        taskSessions,
        historicalSessions,
        activeSessionRole,
        taskActivityState,
        mergedTarget,
        autoCloseFailure,
      }),
    [
      activeSessionRole,
      autoCloseFailure,
      historicalSessions,
      mergedTarget,
      task,
      taskActivityState,
      taskSessions,
    ],
  );
  const items = useMemo(() => menuItems(model), [model]);
  const menuRef = useRef<ActionMenuHandle>(null);
  const copyTaskId = useCopyTaskId();
  // As on desktop, a light runs around the card while a session of the task works on a reply.
  const running = model.frame === "running";
  const frame = styles[cardFrame(selected, model)];

  const selectMenu = useCallback(
    (id: string) => {
      if (id === COPY_ID) {
        copyTaskId(task.id);
        return;
      }
      if (id.startsWith(SHORTCUT_PREFIX)) {
        const shortcut = model.shortcuts.find((entry) => `${SHORTCUT_PREFIX}${entry.role}` === id);
        if (shortcut) onOpenSession(task, shortcut.role, shortcut.options);
        return;
      }
      const item = model.menu.find((entry) => entry.id === id);
      if (item) onAction(task, { kind: "workflow", action: item.id }, model.sessionOptionsByRole);
    },
    [copyTaskId, model, onAction, onOpenSession, task],
  );

  const { primary, liveSession } = model;
  const primaryShowsSession = primary !== null && primary.activeSession !== null;
  const openDetails = () => onOpenDetails(task);
  const openMenu = () => menuRef.current?.show();
  const pressAccessibility = {
    accessibilityRole: "button",
    accessibilityLabel: model.accessibilityLabel,
    accessibilityHint: "Opens the task details. Long press for more actions.",
    accessibilityState: { selected },
  } as const;
  return (
    <View style={[styles.card, isAndroid && styles.pressBackdrop, frame]}>
      {/* The press layer fills the card under its content, so the action controls stay apart. */}
      {isAndroid ? (
        <AndroidTapButton
          {...pressAccessibility}
          feedback="opacity"
          onPress={openDetails}
          onLongPress={() => {
            haptics.light();
            openMenu();
          }}
          style={[styles.pressLayer, styles.androidPressLayer]}
        >
          {null}
        </AndroidTapButton>
      ) : (
        <Touchable
          {...pressAccessibility}
          feedback="highlight"
          onPress={openDetails}
          onLongPress={openMenu}
          radius={CARD_RADIUS - 1}
          style={styles.pressLayer}
        >
          {null}
        </Touchable>
      )}
      <View pointerEvents="box-none" style={styles.content}>
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Text variant="headline" numberOfLines={2} style={styles.title}>
            {model.title}
          </Text>
        </View>
        <TaskStatusChips
          task={task}
          reviewRejected={model.reviewRejected}
          mergedTarget={mergedTarget}
          size="sm"
        />
        {model.visibleLabels.length > 0 ? (
          // The desktop label row: the first labels, then a "+N" count of the others. The card
          // label names every label for screen readers.
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.labels}
          >
            {model.visibleLabels.map((label) => (
              <TaskLabelChip key={label} label={label} size="sm" />
            ))}
            {model.hiddenLabels.length > 0 ? (
              <TaskLabelCountChip count={model.hiddenLabels.length} size="sm" />
            ) : null}
          </View>
        ) : null}
        {liveSession && !primaryShowsSession ? <LiveSessionChip session={liveSession} /> : null}
        {autoCloseFailure ? (
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Text variant="footnote" style={styles.autoCloseFailure}>
              {autoCloseFailure}
            </Text>
          </View>
        ) : null}
        <TaskCardFooter
          task={task}
          model={model}
          items={items}
          menuRef={menuRef}
          onSelectMenu={selectMenu}
          onAction={onAction}
        />
      </View>
      {running ? <RunningRay /> : null}
    </View>
  );
}, sameCardProps);

/** The task metadata and workflow actions share a row until enlarged text needs two rows. */
function TaskCardFooter({
  task,
  model,
  items,
  menuRef,
  onSelectMenu,
  onAction,
}: {
  task: TaskCardData;
  model: TaskCardModel;
  items: ActionMenuItem[];
  menuRef: RefObject<ActionMenuHandle | null>;
  onSelectMenu: (id: string) => void;
  onAction: TaskCardHandlers["onAction"];
}): ReactElement {
  const fontScale = useFontScale();
  const enlarged = fontScale > 1;
  const { primary } = model;
  const hasWorkflowMenu = model.menu.length > 0 || model.shortcuts.length > 0;
  const paint = issueTypePaint(taskIssueType(task));
  return (
    <View pointerEvents="box-none" style={[styles.footer, enlarged && styles.enlargedFooter]}>
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.meta, enlarged && styles.enlargedMeta]}
      >
        <IssueTypeMark hint={taskIssueType(task).icon} icon={paint.icon} />
        {/* The ID gives way first, so the priority always reads. */}
        <View style={styles.fixed}>
          <PriorityBadge priority={task.priority} size="sm" />
        </View>
        <Text variant="monoSmall" numberOfLines={1} style={styles.id}>
          {model.taskId}
        </Text>
      </View>
      <View
        pointerEvents="box-none"
        style={[styles.actions, !primary && !hasWorkflowMenu && styles.anchorSlot]}
      >
        {primary ? (
          <CardPrimaryAction
            primary={primary}
            taskTitle={task.title}
            expanded={enlarged}
            onPress={() => onAction(task, primary.action, model.sessionOptionsByRole)}
          />
        ) : null}
        {/* Without workflow actions the menu has only Copy Task ID, so a long press opens it from
            an anchor outside the row flow and the card shows no control. */}
        <View pointerEvents="box-none" style={hasWorkflowMenu ? null : styles.anchorSlot}>
          <ActionMenu title={task.title} items={items} onSelect={onSelectMenu} menuRef={menuRef}>
            {hasWorkflowMenu ? (
              <CardMenuButton accessibilityLabel={`More actions for ${task.title}`} />
            ) : (
              <View style={styles.anchor} />
            )}
          </ActionMenu>
        </View>
      </View>
    </View>
  );
}

/**
 * The light around a working card, while its screen has focus. A theme change or a focus change
 * renders only this light again, so the board does not render its lanes on a tab change.
 */
function RunningRay(): ReactElement | null {
  const theme = useAppTheme();
  const laneShown = use(LaneShownContext);
  if (!laneShown) return null;
  return (
    <BorderRay
      color={theme.desktop.statusRunning}
      radius={CARD_RADIUS}
      turnMs={2000}
      strokeWidth={4}
    />
  );
}

const sameSessions = (left: KanbanTaskSession[], right: KanbanTaskSession[]): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every((session, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        agentSessionIdentityKey(session) === agentSessionIdentityKey(other) &&
        session.role === other.role &&
        session.activityState === other.activityState &&
        session.startedAt === other.startedAt
      );
    }));

function sameCardProps(previous: TaskCardProps, next: TaskCardProps): boolean {
  return (
    previous.task === next.task &&
    previous.workspace === next.workspace &&
    previous.activeSessionRole === next.activeSessionRole &&
    previous.taskActivityState === next.taskActivityState &&
    previous.mergedTarget === next.mergedTarget &&
    previous.autoCloseFailure === next.autoCloseFailure &&
    previous.selected === next.selected &&
    previous.onOpenDetails === next.onOpenDetails &&
    previous.onAction === next.onAction &&
    previous.onOpenSession === next.onOpenSession &&
    sameSessions(previous.taskSessions, next.taskSessions)
  );
}

/** The desktop card radius, `rounded-xl`. */
const CARD_RADIUS = 12;

/**
 * A card for a first load: a one-line title, the type mark, the priority badge, the ID, and the
 * card controls, with bars in place of the text. It uses the card styles, so the loaded lane takes
 * its exact place.
 */
export function TaskCardPlaceholder({ titleWidth }: { titleWidth: DimensionValue }): ReactElement {
  const fontScale = useFontScale();
  const enlarged = fontScale > 1;
  return (
    <View style={[styles.card, styles.idleFrame]}>
      <View style={styles.content}>
        <TextPlaceholder variant="headline" width={titleWidth} />
        <View style={[styles.footer, enlarged && styles.enlargedFooter]}>
          <View style={[styles.meta, enlarged && styles.enlargedMeta]}>
            <View style={styles.placeholderMark} />
            <BadgePlaceholder width={44} />
            <TextPlaceholder variant="monoSmall" width={72} />
          </View>
          <View style={styles.actions}>
            <CardActionsPlaceholder />
          </View>
        </View>
      </View>
    </View>
  );
}

const isAndroid = Platform.OS === "android";

const baseCardStyle = {
  borderRadius: CARD_RADIUS,
  borderCurve: "continuous",
  borderWidth: 1,
} as const;

const styles = StyleSheet.create((theme) => ({
  card: isAndroid
    ? { ...baseCardStyle, backgroundColor: theme.desktop.card }
    : { ...baseCardStyle, backgroundColor: theme.desktop.card, boxShadow: theme.shadows.card },
  idleFrame: { borderColor: theme.desktop.border },
  autoCloseFailure: { color: theme.desktop.warningMuted },
  // `.kanban-active-session-card`: a sky border and glow under the running ray.
  runningFrame: {
    borderColor: withAlpha(theme.palette.sky500, 0.58),
    boxShadow: `0 0 9px ${withAlpha(theme.palette.sky500, 0.22)}`,
  },
  // `.kanban-background-card`: the pending ring and its glow, with no ray.
  backgroundFrame: {
    borderColor: theme.desktop.pendingBorder,
    boxShadow: `0 0 0 1px ${withAlpha(theme.desktop.pendingBorder, 0.72)}, 0 0 18px ${withAlpha(theme.desktop.pendingRing, 0.3)}`,
  },
  // `.kanban-waiting-input-card`: the warning ring and its glow.
  waitingFrame: {
    borderColor: theme.desktop.warningBorder,
    boxShadow: `0 0 0 1px ${withAlpha(theme.desktop.warningBorder, 0.72)}, 0 0 18px ${withAlpha(theme.desktop.warningRing, 0.3)}`,
  },
  selectedFrame: {
    borderColor: theme.colors.tint,
    outlineWidth: 1,
    outlineColor: theme.colors.tint,
  },
  // Changing the surface opacity reveals this color without repainting a clipped highlight.
  pressBackdrop: { backgroundColor: theme.colors.fillStrong },
  pressLayer: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: isAndroid ? theme.desktop.card : undefined,
  },
  androidPressLayer: { borderRadius: CARD_RADIUS - 1 },
  content: {
    gap: theme.space.sm,
    paddingHorizontal: theme.space.md,
    paddingTop: 10,
    paddingBottom: theme.space.sm,
  },
  title: { color: theme.desktop.foreground },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: CONTROL_GAP,
    minHeight: 32,
  },
  enlargedFooter: { flexDirection: "column", alignItems: "stretch" },
  meta: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  enlargedMeta: { flex: 0 },
  actions: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: CONTROL_GAP,
  },
  fixed: { flexShrink: 0 },
  labels: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  id: { flexShrink: 1, color: theme.desktop.mutedForeground },
  anchorSlot: { position: "absolute", top: 0, right: 0 },
  anchor: { width: 1, height: 32 },
  // The issue type icon (`IssueTypeMark`).
  placeholderMark: { width: 15, height: 15, borderRadius: 4, backgroundColor: theme.colors.fill },
}));
