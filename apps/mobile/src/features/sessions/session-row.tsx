import {
  entryOwner,
  transferLabel,
  useTransferProgress,
  phaseLabel,
} from "@openducktor/frontend-core/queries/runner-transfer";
import {
  sessionEntryRunnerId,
  type SessionNavigationEntry,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { RunnerName } from "@/features/runners/runner-field";
import { useRunnerIdentity } from "@openducktor/frontend-core/queries/runners";
import { workflowRoleIcon } from "@openducktor/workflows";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import { useSessionUnread } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { isSessionEntryWaitingOnBackground } from "@openducktor/frontend-core/sessions/navigation/session-entry-presentation";
import {
  isSessionEntryStartTime,
  sessionEntryShortTime,
  ATTENTION_REASON_LABELS,
  visibleAttentionReasons,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-entry-labels";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { memo, type ReactElement, useCallback, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  type AccessibilityActionEvent,
  type DimensionValue,
  View,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useCommandGate } from "@/host-session/active-session-context";
import type { CommandFailure } from "@/host-session/command-outcome";
import { useAppTheme } from "@/theme/app-theme-context";
import { themeStyleCache } from "@/theme/theme-style-cache";
import { Badge, BadgePlaceholder } from "@/ui/badge";
import { ActionMenu, type ActionMenuHandle } from "@/ui/action-menu";
import type { PopoverTrigger } from "@/ui/anchored-popover";
import { RoleIcon, RuntimeIcon } from "@/ui/brand-icons";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { TextPlaceholder } from "@/ui/placeholders";
import { Callout } from "@/ui/callout";
import { Text } from "@/ui/text";
import { radius, sansWeight } from "@/theme/tokens";
import { StatusDot } from "@/ui/status-dot";
import {
  type DesktopColorName,
  parseSessionMenuAction,
  sessionEntryDestination,
  sessionEntryDotColor,
  sessionEntryIconColor,
  sessionEntryTitleColor,
  sessionMenuItems,
  sessionSwipeActions,
  sessionRowAccessibleLabel,
  type SessionRowSurface,
  sessionRowSurface,
} from "./session-list-model";
import { useSessionCommandCount } from "./session-commands";
import { SessionListPress } from "./session-list-press";
import { SwipeRow, type SwipeRowGroup } from "./swipe-row";
import type { RunSessionAction } from "./use-session-actions";

/** The plain styles of a row color. A session list renders many rows, so a row calls no style function. */
const colorStyles = themeStyleCache((theme, color: DesktopColorName) => ({
  text: { color: theme.desktop[color] },
}));

/** The read state and live state of a row in one fixed spot, as the desktop status dot. */
function SessionStatusDot({
  entry,
  unread,
}: {
  entry: SessionNavigationEntry;
  unread: boolean;
}): ReactElement {
  const color = sessionEntryDotColor(entry, unread);
  const running =
    entry.status.kind === "running" &&
    !isSessionEntryWaitingOnBackground(entry) &&
    entry.attention.length === 0;
  return (
    <View style={styles.dotFrame}>
      <StatusDot color={color} running={running} />
    </View>
  );
}

/**
 * The right side of the first line: what the session asks, or a problem and the time. A snoozed
 * session shows the snooze mark and the time left until it wakes, also while it runs.
 */
function RowMetadata({
  entry,
  starting,
  runnerProblem,
}: {
  entry: SessionNavigationEntry;
  starting: boolean;
  /** The runner line of the row already tells why the status is unavailable. */
  runnerProblem: boolean;
}): ReactElement | null {
  const { snooze } = entry;
  const label = useMinuteClockLabel((now) => sessionEntryShortTime(entry, now));
  if (starting) return <StartingSpinner />;
  const reasons = visibleAttentionReasons(entry);
  if (reasons.length > 0) {
    return (
      <View style={styles.meta}>
        {reasons.map((reason) => (
          <View key={reason} style={styles.attention}>
            <Text style={styles.attentionText}>{ATTENTION_REASON_LABELS[reason]}</Text>
          </View>
        ))}
      </View>
    );
  }
  const mark = runnerProblem && entry.status.kind === "unavailable" ? null : rowStatusMark(entry);
  if (!mark && !snooze && !label) return null;
  return (
    <View style={styles.meta}>
      {mark}
      {snooze ? <Icon name="alarm-clock" size={13} colorStyle={styles.snoozeMark} /> : null}
      {label ? (
        // A start time, not a last activity, shows in italic, as on desktop.
        <Text tabular style={[styles.time, isSessionEntryStartTime(entry) ? styles.started : null]}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

/** A still mark: the agent writes no reply, so nothing moves. The row label names the state. */
function BackgroundMark(): ReactElement {
  return <Icon name="hourglass" size={13} colorStyle={styles.backgroundMark} />;
}

/** The problem or Background mark of a row without attention. */
const rowStatusMark = (entry: SessionNavigationEntry): ReactElement | null => {
  if (entry.fault) {
    return <Icon name="triangle-alert" size={13} colorStyle={styles.warningIssue} />;
  }
  if (entry.status.kind === "settled" && entry.status.failed) {
    return <Icon name="circle-alert" size={13} colorStyle={styles.failedIssue} />;
  }
  if (entry.status.kind === "unavailable") {
    return <Icon name="circle-alert" size={13} colorStyle={styles.unavailableIssue} />;
  }
  return isSessionEntryWaitingOnBackground(entry) ? <BackgroundMark /> : null;
};

/** The spinner of a chat that starts. A theme change renders only this spinner again. */
function StartingSpinner(): ReactElement {
  const theme = useAppTheme();
  return <ActivityIndicator size="small" color={theme.desktop.infoAccent} />;
}

/** The role icon of a task session, a chat icon, or a task icon for a blocked task. */
function EntryIcon({
  entry,
  unread,
}: {
  entry: SessionNavigationEntry;
  unread: boolean;
}): ReactElement {
  const theme = useAppTheme();
  const color = sessionEntryIconColor(entry, unread);
  if (entry.target.kind === "task_session") {
    return (
      <RoleIcon
        hint={
          entry.context.kind === "task"
            ? workflowRoleIcon(entry.context.task.taskWorkflow, entry.target.role)
            : undefined
        }
        size={17}
        color={theme.desktop[color]}
      />
    );
  }
  if (entry.target.kind === "workspace_session_draft") {
    return (
      <Icon name="message-circle-plus" size={17} colorStyle={colorStyles(theme, color).text} />
    );
  }
  return (
    <Icon
      name={entry.target.kind === "workspace_session" ? "messages-square" : "clipboard-list"}
      size={17}
      colorStyle={colorStyles(theme, color).text}
    />
  );
}

function SessionContextBadge({ entry }: { entry: SessionNavigationEntry }): ReactElement | null {
  if (entry.context.kind === "task") {
    // The desktop row uses the short state label; its attention says the rest.
    return (
      <Badge
        label={entry.context.task.sharedState.shortLabel}
        tone={entry.context.task.sharedState.tone}
      />
    );
  }
  if (entry.context.kind === "workspace_draft") {
    const isStarting = entry.context.isStarting;
    return (
      <Badge label={isStarting ? "Starting" : "Draft"} tone={isStarting ? "info" : "neutral"} />
    );
  }
  return null;
}

type SessionRowContentProps = {
  entry: SessionNavigationEntry;
  /** True while a chat starts its runtime session before it opens. */
  starting: boolean;
  /** Why the last open of this chat failed. */
  failure: CommandFailure | null;
  onDismissFailure: () => void;
};

function useSessionRowContent({
  entry,
  starting,
  failure,
  onDismissFailure,
}: SessionRowContentProps) {
  const theme = useAppTheme();
  const runnerId = sessionEntryRunnerId(entry);
  const runner = useRunnerIdentity(runnerId);
  const profiles = useHostRuntimeProfiles(runnerId);
  const unread = useSessionUnread(entry);
  const profileBadge = useMemo(
    () =>
      entry.runtimeKind
        ? resolveSessionProfileBadge({
            runtimeKind: entry.runtimeKind,
            runtimeProfileId: entry.runtimeProfileId,
            profiles,
          })
        : null,
    [entry.runtimeKind, entry.runtimeProfileId, profiles],
  );
  const isDraftStarting = entry.context.kind === "workspace_draft" && entry.context.isStarting;
  const rowStarting = starting || isDraftStarting;
  const commandCount = useSessionCommandCount(entry);
  const surface = styles[SURFACE_STYLES[sessionRowSurface(entry)]];

  const content = (
    <>
      <View style={styles.line}>
        <SessionStatusDot entry={entry} unread={unread} />
        <Text numberOfLines={1} style={styles.workspace}>
          {entry.workspace.workspaceName}
        </Text>
        <SessionContextBadge entry={entry} />
        <RowMetadata entry={entry} starting={rowStarting} runnerProblem={!!runner?.problem} />
      </View>
      <View style={styles.line}>
        <View style={styles.iconFrame}>
          <EntryIcon entry={entry} unread={unread} />
        </View>
        <Text
          numberOfLines={2}
          style={[
            styles.title,
            // A session that you did not read has a bold title, as on desktop.
            unread ? styles.titleUnread : styles.titleRead,
            colorStyles(theme, sessionEntryTitleColor(entry, unread)).text,
          ]}
        >
          {entry.title}
        </Text>
        {commandCount > 0 ? (
          // The desktop active command mark: a terminal in the running foreground.
          <Icon name="square-terminal" size={14} colorStyle={styles.commandMark} />
        ) : null}
        {entry.runtimeKind ? (
          <View style={styles.runtimeMark}>
            {profileBadge?.kind === "removed" ? (
              <Badge label={profileBadge.text} tone="warning" />
            ) : profileBadge?.kind === "profile" ? (
              <Text numberOfLines={1} style={styles.profileName}>
                {profileBadge.text}
              </Text>
            ) : null}
            <RuntimeIcon runtimeKind={entry.runtimeKind} size={15} />
          </View>
        ) : null}
      </View>
      {runner ? <RunnerName identity={runner} iconStyle={styles.iconFrame} /> : null}
    </>
  );
  const error = failure ? <RowFailure failure={failure} onDismiss={onDismissFailure} /> : null;
  return { content, error, surface, unread, rowStarting, runner, commandCount };
}

/** A fading copy has the same layout without swipe, menu, or press handlers. */
export function SessionRowCopy(props: SessionRowContentProps): ReactElement {
  const { content, surface, error } = useSessionRowContent(props);
  return (
    <View style={styles.cell}>
      <View style={[styles.row, surface]}>{content}</View>
      {error}
    </View>
  );
}

/**
 * One session as the desktop sidebar row: the read dot, the workspace, the task status, and what
 * the session asks or when it last worked on the first line; the role or chat icon, the title, and
 * the runtime mark on the second. The row takes the warning color when the session needs you and
 * the running color while it works. A long press opens the session menu. A swipe to the left
 * shows Archive or Discard. A swipe to the right shows Snooze.
 */
export const SessionRow = memo(function SessionRow(
  props: SessionRowContentProps & {
    /** False when the host has no session snoozes: the menu then offers no snooze action. */
    snoozeSupported: boolean;
    swipeGroup: SwipeRowGroup;
    onOpen: (entry: SessionNavigationEntry) => void;
    /** The finger touches the row, before a tap opens it. */
    onPressIn: (entry: SessionNavigationEntry) => void;
    onPressCancel: () => void;
    onAction: RunSessionAction;
  },
): ReactElement {
  const {
    entry,
    starting,
    snoozeSupported,
    swipeGroup,
    onOpen,
    onPressIn,
    onPressCancel,
    onAction,
  } = props;
  const { content, error, surface, unread, rowStarting, runner, commandCount } =
    useSessionRowContent(props);
  const items = useSessionMenuItems(entry, unread, snoozeSupported);
  const menu = useRef<ActionMenuHandle>(null);
  const { open: connected } = useCommandGate();
  const accessibilityActions = useMemo(
    () =>
      items
        .filter((item) => !item.disabled && !item.submenu)
        .map((item) => ({ name: item.id, label: item.title })),
    [items],
  );
  const select = useCallback(
    (id: string, anchor?: PopoverTrigger) => {
      if (id === "snooze") return menu.current?.show(id, anchor);
      const action = parseSessionMenuAction(id);
      if (action) onAction(entry, action, unread);
    },
    [entry, onAction, unread],
  );
  const runAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => select(event.nativeEvent.actionName),
    [select],
  );
  const open = useCallback(() => {
    swipeGroup.closeOpenRow();
    onOpen(entry);
  }, [entry, onOpen, swipeGroup]);
  const swipes = sessionSwipeActions(items, { starting: rowStarting, connected });
  const notStarted = sessionEntryDestination(entry).kind === "not_started";
  const label =
    useMinuteClockLabel((now) =>
      sessionRowAccessibleLabel(entry, { commandCount, unread, starting: rowStarting, now }),
    ) ?? undefined;
  return (
    <View style={styles.cell}>
      <SwipeRow resetKey={entry.key} group={swipeGroup} onAction={select} {...swipes}>
        <ActionMenu
          ownerKey={entry.key}
          menuRef={menu}
          title={entry.title}
          items={items}
          onSelect={select}
          openOnLongPress
        >
          <SessionListPress
            onPress={open}
            onPressIn={() => onPressIn(entry)}
            onPressCancel={onPressCancel}
            disabled={starting}
            dimWhenDisabled={false}
            radius={radius.lg}
            accessibilityRole="button"
            accessibilityLabel={runner ? `${label}, ${runner.label}` : label}
            accessibilityHint={notStarted ? "Starts the session, then opens it." : undefined}
            accessibilityState={{ busy: rowStarting }}
            accessibilityActions={accessibilityActions}
            onAccessibilityAction={runAccessibilityAction}
            style={[styles.row, surface]}
          >
            {content}
          </SessionListPress>
        </ActionMenu>
      </SwipeRow>
      {error}
    </View>
  );
});

/**
 * A row for the first load: the card, the status dot, the badge of a task, and the icon of a row
 * whose title fits on one line, with bars in place of the text. It uses the row styles, and its lines are as tall as
 * the text of a row at the system text size, so the loaded list takes its exact place.
 */
export function SessionRowPlaceholder({
  task,
  workspaceWidth,
  titleWidth,
}: {
  /** True for the row of a task, which shows the task status badge. */
  task: boolean;
  workspaceWidth: DimensionValue;
  titleWidth: DimensionValue;
}): ReactElement {
  return (
    <View style={styles.cell}>
      <View style={[styles.row, styles.plainSurface]}>
        <View style={styles.line}>
          <View style={styles.dotFrame}>
            <View style={[styles.dot, styles.placeholderFill]} />
          </View>
          <TextPlaceholder variant="caption1" width={workspaceWidth} style={styles.fill} />
          {task ? <BadgePlaceholder width={64} /> : null}
          <TextPlaceholder variant="caption2" width={34} />
        </View>
        <View style={styles.line}>
          <View style={styles.iconFrame}>
            <View style={styles.placeholderIcon} />
          </View>
          <TextPlaceholder width={titleWidth} style={styles.fill} />
        </View>
      </View>
    </View>
  );
}

/** Why the last open of a chat failed, under its row. */
function RowFailure({
  failure,
  onDismiss,
}: {
  failure: CommandFailure;
  onDismiss: () => void;
}): ReactElement {
  return (
    <View style={styles.failure}>
      <Callout
        tone={failure.kind === "unknown" ? "warning" : "destructive"}
        title={failure.title}
        message={failure.message}
        action={<Button label="Dismiss" size="sm" variant="outline" onPress={onDismiss} />}
      />
    </View>
  );
}

// A list renders many rows, so each picks a plain style entry instead of a stylesheet variant,
// which runs native code on each render.
const SURFACE_STYLES = {
  attention: "attentionSurface",
  running: "runningSurface",
  background: "backgroundSurface",
  plain: "plainSurface",
} as const satisfies Record<SessionRowSurface, string>;

const styles = StyleSheet.create((theme) => ({
  cell: { paddingHorizontal: theme.layout.screenPadding, paddingVertical: 3 },
  row: {
    gap: 4,
    paddingHorizontal: theme.space.md,
    paddingVertical: 10,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    boxShadow: theme.shadows.card,
  },
  attentionSurface: {
    backgroundColor: theme.desktop.warningSurface,
    borderColor: theme.desktop.warningBorder,
  },
  runningSurface: {
    backgroundColor: theme.desktop.infoSurface,
    borderColor: theme.desktop.infoBorder,
  },
  backgroundSurface: {
    backgroundColor: theme.desktop.pendingSurface,
    borderColor: theme.desktop.pendingBorder,
  },
  plainSurface: {
    backgroundColor: theme.desktop.sidebar,
    borderColor: theme.desktop.sidebarBorder,
  },
  line: { flexDirection: "row", alignItems: "center", gap: theme.space.sm, minWidth: 0 },
  dotFrame: { width: 18, alignItems: "center", justifyContent: "center" },
  dot: { width: 9, height: 9, borderRadius: 5 },
  warningIssue: { color: theme.desktop.warningAccent },
  failedIssue: { color: theme.desktop.destructive },
  unavailableIssue: { color: theme.desktop.sidebarMutedForeground },
  backgroundMark: { color: theme.desktop.pendingMuted },
  snoozeMark: { color: theme.desktop.sidebarMutedForeground },
  commandMark: { color: theme.desktop.statusRunningForeground },
  workspace: {
    ...theme.type.caption1,
    ...sansWeight("medium"),
    flex: 1,
    color: theme.desktop.sidebarForeground,
  },
  meta: { flexDirection: "row", alignItems: "center", gap: 4 },
  attention: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: theme.radius.xs,
    borderWidth: 1,
    borderColor: theme.desktop.warningBorder,
    backgroundColor: theme.desktop.warningSurface,
  },
  attentionText: {
    ...theme.type.caption2,
    ...sansWeight("medium"),
    color: theme.desktop.warningMuted,
  },
  time: {
    ...theme.type.caption2,
    ...sansWeight("medium"),
    color: theme.desktop.sidebarForeground,
  },
  // Android draws a slanted font past its measured width, so the last letter needs room.
  started: { fontStyle: "italic", paddingRight: 2 },
  iconFrame: { width: 18, alignItems: "center", justifyContent: "center" },
  title: {
    ...theme.type.body,
    flex: 1,
  },
  titleUnread: sansWeight("bold"),
  titleRead: sansWeight("medium"),
  runtimeMark: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  profileName: {
    ...theme.type.caption2,
    ...sansWeight("medium"),
    maxWidth: 80,
    color: theme.desktop.sidebarMutedForeground,
  },
  failure: { paddingTop: theme.space.sm },
  fill: { flex: 1 },
  placeholderFill: { backgroundColor: theme.colors.fill },
  placeholderIcon: { width: 14, height: 14, borderRadius: 4, backgroundColor: theme.colors.fill },
}));

function useSessionMenuItems(
  entry: SessionNavigationEntry,
  unread: boolean,
  snoozeSupported: boolean,
) {
  const owner = entryOwner(entry);
  const { move, progress } = useTransferProgress(owner);
  const canMove = !!move && !!owner;
  return useMemo(
    () => [
      ...(canMove
        ? [
            {
              id: "move" as const,
              title: progress ? phaseLabel(progress) : transferLabel,
              icon: "arrow-right-left" as const,
              disabled: false,
              submenu: undefined,
            },
          ]
        : []),
      ...sessionMenuItems(entry, unread, { snoozeSupported }),
    ],
    [canMove, progress, entry, snoozeSupported, unread],
  );
}
