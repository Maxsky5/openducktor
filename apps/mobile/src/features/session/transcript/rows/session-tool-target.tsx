import type { SessionKey } from "@openducktor/contracts";
import {
  type SessionToolLine,
  type SessionToolStatus,
  type SessionToolStatusCode,
  type SessionToolStatusTone,
  type SessionToolTarget,
  sessionToolTargetKey,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import type { ComponentProps, ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ReferenceChip } from "@/features/session/reference-chip";
import { SessionMentionChip } from "@/features/session/session-mention-chip";
import { withAlpha } from "@/theme/color-alpha";
import { monoWeight, sansWeight } from "@/theme/tokens";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { useOpenSession } from "../../session-mention-chip";
import { useTranscriptRows } from "../transcript-rows-context";
import { ToolLine } from "./row-parts";

/**
 * The key of the session that a session tool call names, in the workspace of the transcript, or
 * null for a value that names no session.
 */
const useSessionToolTargetKey = (target: SessionToolTarget | null): SessionKey | null => {
  const { workspaceId } = useTranscriptRows();
  return target === null ? null : sessionToolTargetKey(target, workspaceId);
};

/**
 * The desktop `SessionToolTargetChip`: the session that a session tool call names, as a compact
 * chip that opens it. A session ID of the input resolves in the workspace of the transcript, as the
 * host resolves it in the workspace of the session. A value that names no session shows as a muted
 * chip that opens nothing. A long name shortens to the room of its line.
 */
export function SessionToolTargetChip({ target }: { target: SessionToolTarget }): ReactElement {
  const key = useSessionToolTargetKey(target);
  return (
    <View style={styles.chip}>
      {key === null ? (
        <ReferenceChip kind="session_chat" label={target.label} size="compact" unavailable />
      ) : (
        <SessionMentionChip session={key} title={target.title} size="compact" />
      )}
    </View>
  );
}

/** The desktop `SessionToolStatusIcon` glyphs: one icon for each status. */
const STATUS_ICONS = {
  started: "check-check",
  steered: "zap",
  queued: "clock",
  uncertain: "circle-help",
  failed: "x-circle",
  stopped: "circle-stop",
  waiting_for_input: "message-circle-question-mark",
  queue_paused: "circle-pause",
  removed: "circle-minus",
  still_working: "hourglass",
} as const satisfies Record<SessionToolStatusCode, IconName>;

const STATUS_STYLES = {
  success: "statusSuccess",
  info: "statusInfo",
  muted: "statusMuted",
  pending: "statusPending",
  warning: "statusWarning",
  cancelled: "statusCancelled",
  destructive: "statusDestructive",
} as const satisfies Record<SessionToolStatusTone, string>;

/**
 * The desktop `SessionToolStatusIcon`: what happened to a sent message, or why a wait ended
 * without a reply, as one icon in the color of its family. The line or the header says its label
 * and meaning to a screen reader, so the icon is decorative.
 */
export function SessionToolStatusIcon({ status }: { status: SessionToolStatus }): ReactElement {
  return (
    <Icon
      name={STATUS_ICONS[status.code]}
      size={14}
      colorStyle={styles[STATUS_STYLES[status.tone]]}
    />
  );
}

/**
 * The desktop `SessionToolSummary`: the session of a session tool call as a chip, its search text
 * and task in the font of code, what it found, and the status of a send or a wait as a colored
 * icon. The line says the status and its meaning to a screen reader.
 */
function SessionToolSummary({ line }: { line: SessionToolLine }): ReactElement {
  return (
    <>
      {line.target ? <SessionToolTargetChip target={line.target} /> : null}
      {line.query ? (
        <Text numberOfLines={1} style={styles.code}>
          {line.query}
        </Text>
      ) : null}
      {line.taskId ? (
        <Text numberOfLines={1} style={styles.code}>
          {line.taskId}
        </Text>
      ) : null}
      {line.count ? <Text style={[styles.plain, styles.statusMuted]}>{line.count}</Text> : null}
      {line.status ? <SessionToolStatusIcon status={line.status} /> : null}
    </>
  );
}

const OPEN_SESSION_ACTION = { name: "openSession", label: "Open session" } as const;
const OPEN_SESSION_ACTIONS = [OPEN_SESSION_ACTION];

/**
 * The tool line of a session tool call: the chip of its session, what it looks for and found, and
 * its status. The chip opens the session. The line is one control for a screen reader, so it opens
 * the session with an action, and it says the meaning of the status as its hint.
 */
export function SessionToolCallLine({
  line,
  ...props
}: Omit<
  ComponentProps<typeof ToolLine>,
  "summaryContent" | "accessibilityHint" | "accessibilityActions" | "onAccessibilityAction"
> & { line: SessionToolLine }): ReactElement {
  const openSession = useOpenSession();
  const sessionKey = useSessionToolTargetKey(line.target);
  return (
    <ToolLine
      {...props}
      summaryContent={<SessionToolSummary line={line} />}
      accessibilityHint={line.status?.description}
      accessibilityActions={sessionKey ? OPEN_SESSION_ACTIONS : undefined}
      onAccessibilityAction={
        sessionKey
          ? (event) => {
              if (event.nativeEvent.actionName === OPEN_SESSION_ACTION.name) {
                openSession(sessionKey);
              }
            }
          : undefined
      }
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  chip: { flexShrink: 1, minWidth: 0, maxWidth: "100%" },
  // The desktop `font-mono text-foreground/75`.
  code: {
    ...monoWeight("regular"),
    fontSize: 12.5,
    lineHeight: 18,
    flexShrink: 1,
    minWidth: 0,
    color: withAlpha(theme.desktop.foreground, 0.75),
  },
  plain: { ...sansWeight("regular"), fontSize: 13, lineHeight: 18, flexShrink: 0 },
  // The desktop `text-muted-foreground` and the `*-muted` color of each status family.
  statusSuccess: { color: theme.desktop.successMuted },
  statusInfo: { color: theme.desktop.infoMuted },
  statusMuted: { color: theme.desktop.mutedForeground },
  statusPending: { color: theme.desktop.pendingMuted },
  statusWarning: { color: theme.desktop.warningMuted },
  statusCancelled: { color: theme.desktop.cancelledMuted },
  statusDestructive: { color: theme.desktop.destructiveMuted },
}));
