import type { WorkflowIcon } from "@openducktor/contracts";
import { AGENT_SESSION_BACKGROUND_DESCRIPTION } from "@openducktor/frontend-core/lib/agent-session-activity-state";
import type { ReactElement } from "react";
import { ActivityIndicator, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useCommandBlocked } from "@/host-session/active-session-context";
import { useAppTheme } from "@/theme/app-theme-context";
import { themeStyleCache } from "@/theme/theme-style-cache";
import { type AppTheme, radius, touchSlop, verticalTouchSlop } from "@/theme/tokens";
import { RoleIcon } from "@/ui/brand-icons";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import type { TaskCardLiveSession, TaskCardPrimary, TaskCardSessionState } from "./task-card-model";

/** The desktop card control height: `h-8`, between the compact `h-7` and the normal `h-9`. */
const CONTROL_HEIGHT = 32;
/** The gap between the card controls. The side slops of two neighbors fill it, with no overlap. */
export const CONTROL_GAP = 6;
const PRIMARY_SIDE_SLOP = 2;
/** Grows a card control to the platform touch target. */
const PRIMARY_SLOP = {
  ...verticalTouchSlop(CONTROL_HEIGHT),
  left: PRIMARY_SIDE_SLOP,
  right: PRIMARY_SIDE_SLOP,
};

type Appearance = TaskCardPrimary["appearance"];

/** The text and icon color of each card action style. */
// The cards of a board render many actions, so each picks a plain style entry instead of a
// stylesheet variant, which runs native code on each render.
const CONTROL_STYLES = {
  filled: "filledControl",
  outline: "outlineControl",
  destructive: "destructiveControl",
  running: "runningControl",
  waiting: "waitingControl",
  background: "backgroundControl",
} as const satisfies Record<Appearance, string>;

const foregroundColor = (theme: AppTheme, appearance: Appearance): string =>
  ({
    // The theme sets the colors of a board card action, as on the desktop board.
    filled: theme.desktop.boardActionForeground,
    outline: theme.desktop.boardActionSecondaryForeground,
    destructive: theme.desktop.destructiveForeground,
    running: theme.desktop.runningChipForeground,
    waiting: theme.desktop.attentionForeground,
    background: theme.desktop.pendingMuted,
  })[appearance];

/**
 * The chip of a live session, in the colors of the same state in the workflow rail: the sky tint
 * of a running session, the attention colors of a session that waits for input, or the violet tint
 * of a session that waits on background tasks.
 */
const liveColors = (theme: AppTheme, state: TaskCardSessionState) => {
  const d = theme.desktop;
  switch (state) {
    case "waiting_input":
      return { surface: d.attention, border: d.attentionBorder, text: d.attentionForeground };
    case "background":
      return { surface: d.pendingTint, border: d.pendingBorder, text: d.pendingMuted };
    case "running":
      return { surface: d.runningChip, border: d.runningChipBorder, text: d.runningChipForeground };
  }
};

/** The plain text styles of an action and of a live chip. Boards render many cards. */
const foregroundStyles = themeStyleCache((theme, appearance: Appearance) => ({
  color: foregroundColor(theme, appearance),
}));
const liveStyles = themeStyleCache((theme, state: TaskCardSessionState) => {
  const colors = liveColors(theme, state);
  return {
    chip: { backgroundColor: colors.surface, borderColor: colors.border },
    text: { color: colors.text },
  };
});

/**
 * The next workflow action of a card as a compact desktop button: violet for the next step,
 * outlined for other starts, rose for a reset. The control of a live session is the desktop
 * session chip: sky while it runs, amber while it waits for input, violet while it waits on
 * background tasks.
 */
export function CardPrimaryAction({
  primary,
  taskTitle,
  expanded,
  onPress,
}: {
  primary: TaskCardPrimary;
  taskTitle: string;
  expanded: boolean;
  onPress: () => void;
}): ReactElement {
  const { appearance } = primary;
  const control = [
    styles.control,
    expanded ? styles.expandedControl : styles.compactControl,
    styles[CONTROL_STYLES[appearance]],
  ];
  const container = [styles.primary, expanded && styles.expandedPrimary];
  const foreground = foregroundStyles(useAppTheme(), appearance);
  // A start, an approval, or a change needs the live host. Opening a session does not.
  const blockedByConnection = useCommandBlocked(primary.command, primary.label);
  const disabled = primary.disabled || blockedByConnection;
  const session = primary.activeSession;
  if (session) {
    return (
      <Touchable
        feedback="scale"
        onPress={onPress}
        disabled={disabled}
        radius={radius.sm}
        hitSlop={PRIMARY_SLOP}
        accessibilityRole="button"
        accessibilityLabel={`${primary.label}, ${session.roleLabel} ${
          session.state === "background"
            ? AGENT_SESSION_BACKGROUND_DESCRIPTION.toLowerCase()
            : session.statusLabel
        }`}
        accessibilityState={{ disabled }}
        containerStyle={container}
        style={control}
      >
        {/* The desktop chip: its mark in the chip text color. */}
        <Icon name={session.mark} size={14} colorStyle={foreground} />
        <Text variant="subhead" weight="semibold" style={[styles.label, foreground]}>
          {session.roleLabel}
        </Text>
        <Text
          variant="caption2"
          weight="medium"
          style={[styles.status, styles[STATUS_STYLES[session.state]]]}
        >
          {session.statusLabel}
        </Text>
      </Touchable>
    );
  }
  const role = primary.roleIconHint;
  return (
    <Touchable
      feedback="scale"
      onPress={onPress}
      disabled={disabled}
      radius={radius.sm}
      hitSlop={PRIMARY_SLOP}
      accessibilityRole="button"
      accessibilityLabel={`${primary.label} for ${taskTitle}`}
      accessibilityHint={primaryHint(primary.disabled, blockedByConnection)}
      accessibilityState={{ disabled }}
      containerStyle={container}
      style={control}
    >
      {role ? (
        <ActionRoleIcon role={role} appearance={appearance} />
      ) : (
        <Icon name={primary.icon} size={14} colorStyle={foreground} />
      )}
      <Text variant="subhead" weight="semibold" style={[styles.label, foreground]}>
        {primary.label}
      </Text>
    </Touchable>
  );
}

const STATUS_STYLES = {
  running: "runningStatus",
  waiting_input: "waitingStatus",
  background: "backgroundStatus",
} as const satisfies Record<TaskCardSessionState, string>;

/** Why the next action of a card is off, for screen readers. */
const primaryHint = (sessionMissing: boolean, blockedByConnection: boolean): string | undefined => {
  if (blockedByConnection) return "Available when the host connection is live.";
  if (sessionMissing) return "The session of this action is not found yet.";
  return undefined;
};

/** The desktop chevron that opens the other actions of a card. */
export function CardMenuButton({
  accessibilityLabel,
}: {
  accessibilityLabel: string;
}): ReactElement {
  // The chevron is at the card edge, so the slop after it adds the width that the gap cannot.
  const slop = touchSlop(CONTROL_HEIGHT);
  const left = CONTROL_GAP - PRIMARY_SIDE_SLOP;
  return (
    <Touchable
      feedback="scale"
      radius={radius.sm}
      hitSlop={{ top: slop, bottom: slop, left, right: slop * 2 - left }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={styles.menuButton}
    >
      <Icon name="chevron-down" size={15} colorStyle={styles.menuIcon} />
    </Touchable>
  );
}

/**
 * The live session of a card without a session control, such as a task without a next action:
 * a sky chip while it runs, an amber chip while it waits for input, and a violet chip with a
 * still hourglass while it waits on background tasks.
 */
export function LiveSessionChip({ session }: { session: TaskCardLiveSession }): ReactElement {
  const { state } = session;
  const live = liveStyles(useAppTheme(), state);
  return (
    <View
      accessible
      accessibilityLabel={session.label}
      pointerEvents="none"
      style={[styles.live, live.chip]}
    >
      <LiveRoleIcon role={session.iconHint} state={state} />
      <Text variant="caption2" style={[styles.shrink, live.text]}>
        {session.label}
      </Text>
      <LiveStateMark state={state} />
    </View>
  );
}

/** The role icon of a card action. A theme change renders only this icon again. */
function ActionRoleIcon({
  role,
  appearance,
}: {
  role: WorkflowIcon | undefined;
  appearance: Appearance;
}): ReactElement {
  const theme = useAppTheme();
  return <RoleIcon hint={role} size={14} color={foregroundColor(theme, appearance)} />;
}

/** The role icon of a live session chip. A theme change renders only this icon again. */
function LiveRoleIcon({
  role,
  state,
}: {
  role?: WorkflowIcon | undefined;
  state: TaskCardSessionState;
}): ReactElement {
  const theme = useAppTheme();
  return <RoleIcon hint={role} size={12} color={liveColors(theme, state).text} />;
}

/** The end mark of a live session chip: an alert, a still hourglass, or a spinner. */
function LiveStateMark({ state }: { state: TaskCardSessionState }): ReactElement {
  switch (state) {
    case "waiting_input":
      return <Icon name="circle-alert" size={12} colorStyle={styles.liveAlert} />;
    case "background":
      return <Icon name="hourglass" size={12} colorStyle={styles.liveBackground} />;
    case "running":
      return <LiveSpinner />;
  }
}

/** The spinner of a running session. A theme change renders only this spinner again. */
function LiveSpinner(): ReactElement {
  const theme = useAppTheme();
  return (
    <ActivityIndicator size="small" color={theme.desktop.infoAccent} style={styles.liveSpinner} />
  );
}

/** The workflow action and the menu button of a card for a first load, in their sizes. */
export function CardActionsPlaceholder(): ReactElement {
  return (
    <>
      <View style={[styles.control, styles.outlineControl, styles.placeholderAction]} />
      <View style={[styles.menuButton, styles.placeholderMenu]} />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  shrink: { flexShrink: 1 },
  primary: { flexShrink: 1 },
  expandedPrimary: { flex: 1, minWidth: 0 },
  // The control is as wide as its content, so a rounded width would wrap the icon above the label.
  compactControl: { maxWidth: 210 },
  expandedControl: { flexWrap: "wrap" },
  control: {
    minHeight: CONTROL_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    alignContent: "center",
    gap: 6,
    paddingHorizontal: 10,
    borderWidth: 1,
  },
  filledControl: {
    backgroundColor: theme.desktop.boardAction,
    borderColor: theme.desktop.boardAction,
    boxShadow: theme.shadows.card,
  },
  // A secondary board action and the menu take the theme colors of the desktop board.
  outlineControl: {
    backgroundColor: theme.desktop.boardActionSecondary,
    borderColor: theme.desktop.boardActionSecondaryBorder,
    boxShadow: theme.shadows.card,
  },
  destructiveControl: {
    backgroundColor: theme.desktop.destructiveFill,
    borderColor: theme.desktop.destructiveFill,
  },
  runningControl: {
    backgroundColor: theme.desktop.runningChip,
    borderColor: theme.desktop.runningChipBorder,
  },
  waitingControl: {
    backgroundColor: theme.desktop.attention,
    borderColor: theme.desktop.attentionBorder,
  },
  backgroundControl: {
    backgroundColor: theme.desktop.pendingTint,
    borderColor: theme.desktop.pendingBorder,
  },
  label: { flexShrink: 1 },
  status: { flexShrink: 1 },
  runningStatus: { color: theme.desktop.runningChipStatus },
  waitingStatus: { color: theme.desktop.attentionForeground },
  backgroundStatus: { color: theme.desktop.pendingSurfaceForeground },
  menuIcon: { color: theme.desktop.boardActionSecondaryForeground },
  // About the width of "Start Builder", the most common action of a card.
  placeholderAction: {
    width: 118,
    borderRadius: theme.radius.sm,
    borderColor: theme.colors.fill,
    backgroundColor: theme.colors.fill,
    boxShadow: "none",
  },
  placeholderMenu: {
    borderRadius: theme.radius.sm,
    borderColor: theme.colors.fill,
    backgroundColor: theme.colors.fill,
    boxShadow: "none",
  },
  menuButton: {
    width: CONTROL_HEIGHT,
    height: CONTROL_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: theme.desktop.boardActionSecondaryBorder,
    backgroundColor: theme.desktop.boardActionSecondary,
    boxShadow: theme.shadows.card,
  },
  live: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    gap: 5,
    minHeight: 22,
    paddingHorizontal: 8,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
  },
  liveSpinner: { width: 12, height: 12, transform: [{ scale: 0.6 }] },
  liveAlert: { color: theme.desktop.warningAccent },
  liveBackground: { color: theme.desktop.pendingAccent },
}));
