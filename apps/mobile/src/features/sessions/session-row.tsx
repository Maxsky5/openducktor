import type { WorkflowIcon } from "@openducktor/contracts";
import { workflowRoleIcon } from "@openducktor/workflows";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import { useSessionUnread } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { isSessionEntryWaitingOnBackground } from "@openducktor/frontend-core/sessions/navigation/session-entry-presentation";
import {
  sessionEntryShortTime,
  ATTENTION_REASON_LABELS,
  visibleAttentionReasons,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-entry-labels";
import type { SessionNavigationEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { statusTone } from "@openducktor/frontend-core/tasks/presentation/task-status-presentation";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { memo, type ReactElement, useCallback, useMemo } from "react";
import {
  ActivityIndicator,
  type AccessibilityActionEvent,
  type DimensionValue,
  Platform,
  View,
  type ViewStyle,
} from "react-native";
import Animated, { type CSSStyle, cubicBezier } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import type { CommandFailure } from "@/host-session/command-outcome";
import { useAppTheme } from "@/theme/app-theme-context";
import { withAlpha } from "@/theme/color-alpha";
import { themeStyleCache } from "@/theme/theme-style-cache";
import { Badge, BadgePlaceholder } from "@/ui/badge";
import { ActionMenu } from "@/ui/action-menu";
import { RoleIcon, RuntimeIcon } from "@/ui/brand-icons";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { TextPlaceholder } from "@/ui/placeholders";
import { Callout } from "@/ui/callout";
import { Text } from "@/ui/text";
import { radius, sansWeight } from "@/theme/tokens";
import { useEndlessAnimation } from "@/ui/use-endless-animation";
import {
  type DesktopColorName,
  parseSessionMenuAction,
  sessionEntryDestination,
  sessionEntryDotColor,
  sessionEntryIconColor,
  sessionEntryTitleColor,
  sessionMenuItems,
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
  dot: { backgroundColor: theme.desktop[color] },
}));
/** The glow and the ring of a running dot. Only the opaque running colors get them. */
const pulseStyles = themeStyleCache((theme, color: DesktopColorName) => ({
  glow: { backgroundColor: withAlpha(theme.desktop[color], 0.28) },
  ring: { borderColor: withAlpha(theme.desktop[color], 0.48) },
}));

/** The read state and live state of a row in one fixed spot, as the desktop status dot. */
function StatusDot({
  entry,
  unread,
}: {
  entry: SessionNavigationEntry;
  unread: boolean;
}): ReactElement {
  const theme = useAppTheme();
  const color = sessionEntryDotColor(entry, unread);
  const running =
    entry.status.kind === "running" &&
    !isSessionEntryWaitingOnBackground(entry) &&
    entry.attention.length === 0;
  return (
    <View style={styles.dotFrame}>
      {running &&
        (Platform.OS === "android" ? (
          <View style={[styles.dotGlow, pulseStyles(theme, color).glow]} />
        ) : (
          <RunningPulse color={color} />
        ))}
      <View style={[styles.dot, colorStyles(theme, color).dot]} />
    </View>
  );
}

/** The desktop `running-status-dot`: a glow and a ring that pulse around the dot. */
function RunningPulse({ color }: { color: DesktopColorName }): ReactElement {
  const theme = useAppTheme();
  const glow = useEndlessAnimation(RUNNING_GLOW);
  const ring = useEndlessAnimation(RUNNING_RING);
  const pulses = pulseStyles(theme, color);
  return (
    <>
      <Animated.View style={[styles.dotGlow, pulses.glow, glow]} />
      {/* The ring exists only to animate, so reduced motion removes it. */}
      {ring ? <Animated.View style={[styles.dotRing, pulses.ring, ring]} /> : null}
    </>
  );
}

/** The desktop `odt-task-tab-status-glow` keyframes. */
const RUNNING_GLOW: CSSStyle<ViewStyle> = {
  animationName: {
    "0%": { opacity: 0.08, transform: [{ scale: 0.94 }] },
    "45%": { opacity: 0.58, transform: [{ scale: 1.12 }] },
    "72%": { opacity: 0.18, transform: [{ scale: 1.18 }] },
    "100%": { opacity: 0.08, transform: [{ scale: 0.94 }] },
  },
  animationDuration: 1350,
  animationIterationCount: "infinite",
  animationTimingFunction: "ease-in-out",
};

/** The desktop `odt-task-tab-status-ring` keyframes. */
const RUNNING_RING: CSSStyle<ViewStyle> = {
  animationName: {
    "0%": { opacity: 0.56, transform: [{ scale: 0.92 }] },
    "72%": { opacity: 0, transform: [{ scale: 1.28 }] },
    "100%": { opacity: 0, transform: [{ scale: 1.28 }] },
  },
  animationDuration: 1350,
  animationIterationCount: "infinite",
  animationTimingFunction: cubicBezier(0.16, 1, 0.3, 1),
};

/** The right side of the first line: what the session asks, or a problem and the time. */
function RowMetadata({
  entry,
  starting,
}: {
  entry: SessionNavigationEntry;
  starting: boolean;
}): ReactElement | null {
  const elapsed = useMinuteClockLabel((now) => sessionEntryShortTime(entry, now));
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
  const mark = rowStatusMark(entry);
  const time = entry.status.kind === "running" ? null : elapsed;
  if (!mark && !time) return null;
  return (
    <View style={styles.meta}>
      {mark}
      {time ? (
        // A start time, not a last activity, shows in italic, as on desktop.
        <Text tabular style={[styles.time, entry.time.kind === "started" ? styles.started : null]}>
          {time}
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

/** The role icon of a task session. A theme change renders only this icon again. */
function EntryRoleIcon({
  hint,
  color,
}: {
  hint?: WorkflowIcon | undefined;
  color: DesktopColorName;
}): ReactElement {
  const theme = useAppTheme();
  return <RoleIcon hint={hint} size={17} color={theme.desktop[color]} />;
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
      <EntryRoleIcon
        hint={
          entry.context.kind === "task"
            ? workflowRoleIcon(entry.context.task.taskWorkflow, entry.target.role)
            : undefined
        }
        color={color}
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

/**
 * One session as the desktop sidebar row: the read dot, the workspace, the task status, and what
 * the session asks or when it last worked on the first line; the role or chat icon, the title, and
 * the runtime mark on the second. The row takes the warning color when the session needs you and
 * the running color while it works. A long press opens the session menu. A swipe to the left
 * archives a chat.
 */
function SessionContextBadge({ entry }: { entry: SessionNavigationEntry }): ReactElement | null {
  if (entry.context.kind === "task") {
    // The desktop row uses the short state label; its attention says the rest.
    return (
      <Badge
        label={entry.context.task.sharedState.shortLabel}
        tone={statusTone(entry.context.task.sharedState)}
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

function resolveSwipeAction(
  entry: SessionNavigationEntry,
  starting: boolean,
  onArchive: () => void,
  onDiscardDraft: () => void,
) {
  if (entry.context.kind === "workspace_draft") {
    return {
      label: "Discard",
      icon: "trash-2" as const,
      onAction: onDiscardDraft,
      enabled: !entry.context.isStarting,
    };
  }
  return {
    label: "Archive",
    icon: "archive" as const,
    onAction: onArchive,
    enabled: entry.context.kind === "workspace" && !starting,
  };
}

export const SessionRow = memo(function SessionRow({
  entry,
  starting,
  failure,
  swipeGroup,
  onOpen,
  onAction,
  onDismissFailure,
}: {
  entry: SessionNavigationEntry;
  /** True while a chat starts its runtime session before it opens. */
  starting: boolean;
  /** Why the last open of this chat failed. */
  failure: CommandFailure | null;
  swipeGroup: SwipeRowGroup;
  onOpen: (entry: SessionNavigationEntry) => void;
  onAction: RunSessionAction;
  onDismissFailure: () => void;
}): ReactElement {
  const theme = useAppTheme();
  const profiles = useHostRuntimeProfiles();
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
  const items = useMemo(() => sessionMenuItems(entry, unread), [entry, unread]);
  const accessibilityActions = useMemo(
    () =>
      items.filter((item) => !item.disabled).map((item) => ({ name: item.id, label: item.title })),
    [items],
  );
  const select = useCallback(
    (id: string) => {
      const action = parseSessionMenuAction(id);
      if (action) onAction(entry, action, unread);
    },
    [entry, onAction, unread],
  );
  const runAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => select(event.nativeEvent.actionName),
    [select],
  );
  const archive = useCallback(() => onAction(entry, "archive", unread), [entry, onAction, unread]);
  const discardDraft = useCallback(
    () => onAction(entry, "discard_draft", unread),
    [entry, onAction, unread],
  );
  const open = useCallback(() => {
    swipeGroup.closeOpenRow();
    onOpen(entry);
  }, [entry, onOpen, swipeGroup]);
  const isDraftStarting = entry.context.kind === "workspace_draft" && entry.context.isStarting;
  const rowStarting = starting || isDraftStarting;
  const swipe = resolveSwipeAction(entry, starting, archive, discardDraft);
  const notStarted = sessionEntryDestination(entry).kind === "not_started";
  const commandCount = useSessionCommandCount(entry);
  const label = sessionRowAccessibleLabel(entry, { commandCount, unread, starting: rowStarting });
  const surface = styles[SURFACE_STYLES[sessionRowSurface(entry)]];

  return (
    <View style={styles.cell}>
      <SwipeRow
        resetKey={entry.key}
        label={swipe.label}
        icon={swipe.icon}
        onAction={swipe.onAction}
        enabled={swipe.enabled}
        group={swipeGroup}
      >
        {/* A tap opens the session; only a long press opens the session menu. */}
        <ActionMenu title={entry.title} items={items} onSelect={select} openOnLongPress>
          <SessionListPress
            onPress={open}
            disabled={starting}
            dimWhenDisabled={false}
            radius={radius.lg}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={notStarted ? "Starts the session, then opens it." : undefined}
            accessibilityState={{ busy: rowStarting }}
            accessibilityActions={accessibilityActions}
            onAccessibilityAction={runAccessibilityAction}
            style={[styles.row, surface]}
          >
            <View style={styles.line}>
              <StatusDot entry={entry} unread={unread} />
              <Text numberOfLines={1} style={styles.workspace}>
                {entry.workspace.workspaceName}
              </Text>
              <SessionContextBadge entry={entry} />
              <RowMetadata entry={entry} starting={rowStarting} />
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
          </SessionListPress>
        </ActionMenu>
      </SwipeRow>
      {failure ? <RowFailure failure={failure} onDismiss={onDismissFailure} /> : null}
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
  dotGlow: { position: "absolute", width: 15, height: 15, borderRadius: 8 },
  dotRing: { position: "absolute", width: 13, height: 13, borderRadius: 7, borderWidth: 1 },
  warningIssue: { color: theme.desktop.warningAccent },
  failedIssue: { color: theme.desktop.destructive },
  unavailableIssue: { color: theme.desktop.sidebarMutedForeground },
  backgroundMark: { color: theme.desktop.pendingMuted },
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
