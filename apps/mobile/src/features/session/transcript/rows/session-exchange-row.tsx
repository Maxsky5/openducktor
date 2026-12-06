import { getToolDuration } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model";
import {
  type SessionToolTarget,
  sessionToolTargetKey,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { memo, type ReactElement, type ReactNode } from "react";
import type { AccessibilityActionEvent } from "react-native";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { withAlpha } from "@/theme/color-alpha";
import { sansWeight } from "@/theme/tokens";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable, type TouchableProps } from "@/ui/touchable";
import type { AgentExchangeListItem } from "../transcript-list-items";
import { type MessageRowKind, messageRowKind } from "../transcript-row-type";
import { useTranscriptRows } from "../transcript-rows-context";
import { messageTimeLabel } from "../transcript-text";
import { useAgentParty } from "./agent-message";
import {
  type ExchangeReply,
  noReplySummary,
  previewLine,
  readExchangeReply,
  replyLineLabel,
  sentLineLabel,
} from "./agent-message-label";
import { SessionToolStatusIcon, SessionToolTargetChip } from "./session-tool-target";
import { ToolRunningBars } from "./tool-status";

type ExchangeRowKind = Extract<MessageRowKind, { kind: "session_exchange" }>;

/** One session tool call of an exchange: its message and its row kind. */
type ExchangeCall = { message: AgentChatMessage; row: ExchangeRowKind };

const OPEN_SESSION_ACTION = { name: "openSession", label: "Open session" } as const;
const OPEN_SESSION_ACTIONS = [OPEN_SESSION_ACTION];

type LineActions = Pick<TouchableProps, "accessibilityActions" | "onAccessibilityAction">;

/** The other session of an exchange as its lines need it. */
type ExchangeSession = { title: string; actions: LineActions };

/**
 * The other session of an exchange: its title for a screen reader, and the screen reader action
 * that opens it, as the chip in a line that a screen reader cannot reach.
 */
const useExchangeSession = (target: SessionToolTarget | null): ExchangeSession => {
  const { workspaceId } = useTranscriptRows();
  const { title, openSession } = useAgentParty(
    target
      ? {
          kind: "session",
          session: sessionToolTargetKey(target, workspaceId),
          label: target.label,
          title: target.title,
        }
      : { kind: "session", session: null, label: "another session", title: null },
  );
  if (!openSession) return { title, actions: {} };
  return {
    title,
    actions: {
      accessibilityActions: OPEN_SESSION_ACTIONS,
      onAccessibilityAction: (event: AccessibilityActionEvent) => {
        if (event.nativeEvent.actionName === OPEN_SESSION_ACTION.name) openSession();
      },
    },
  };
};

/** The other session, as the chip that the other session tool lines show. A press opens it. */
const SessionName = ({ target }: { target: SessionToolTarget | null }): ReactElement =>
  target ? (
    <SessionToolTargetChip target={target} />
  ) : (
    <Text numberOfLines={1} style={styles.sentence}>
      another session
    </Text>
  );

const LineIcon = ({ name }: { name: IconName }): ReactElement => (
  <Icon name={name} size={14} colorStyle={styles.muted} />
);

const Words = ({ children }: { children: string }): ReactElement => (
  <Text style={styles.sentence}>{children}</Text>
);

/**
 * The desktop `SessionExchange`: a message that this agent sends to the agent of another session
 * and the wait for its reply. Each call is one sentence on one line, as the other tool lines:
 * "Message to <session>" with the start of the message, then "Waiting for <session> to reply" or
 * "<session> replied" with the start of the reply. As on the other tool lines, a press shows the
 * call in the tool details. The chip of the session opens it.
 */
function SessionExchange({
  send,
  wait,
}: {
  send: ExchangeCall | null;
  wait: ExchangeCall | null;
}): ReactElement {
  const target = (send ?? wait)?.row.line.target ?? null;
  const session = useExchangeSession(target);
  const sentText = send?.row.line.message?.text;
  const sendStatus = send?.row.line.status ?? null;
  const sendTime = send ? messageTimeLabel(send.message) : "";
  return (
    <View style={styles.exchange}>
      {send && sentText ? (
        <ExchangeLine
          call={send}
          icon={<LineIcon name="send" />}
          sentence={
            <>
              <Words>Message to</Words>
              <SessionName target={target} />
            </>
          }
          preview={previewLine(sentText)}
          muted
          label={sentLineLabel({
            title: session.title,
            text: sentText,
            status: sendStatus,
            time: sendTime,
          })}
          hint={sendStatus?.description}
          actions={session.actions}
          end={
            <>
              {sendStatus ? <SessionToolStatusIcon status={sendStatus} /> : null}
              {sendTime.length > 0 ? <Text style={styles.meta}>{sendTime}</Text> : null}
            </>
          }
        />
      ) : null}
      {wait ? (
        <WaitLine call={wait} target={target} title={session.title} actions={session.actions} />
      ) : null}
    </View>
  );
}

/** The line of the wait: running, the reply, or why no reply came. */
function WaitLine({
  call,
  target,
  title,
  actions,
}: {
  call: ExchangeCall;
  target: SessionToolTarget | null;
  title: string;
  actions: LineActions;
}): ReactElement {
  const { desktop } = useAppTheme();
  const { line, meta } = call.row;
  const time = messageTimeLabel(call.message);
  const reply: ExchangeReply = readExchangeReply(
    line,
    getToolDuration(meta, call.message.timestamp),
  );
  const shared = { call, label: replyLineLabel({ title, reply, time }), actions };
  const timeText = time.length > 0 ? <Text style={styles.meta}>{time}</Text> : null;
  if (reply.kind === "waiting") {
    return (
      <ExchangeLine
        {...shared}
        icon={<ToolRunningBars color={desktop.mutedForeground} />}
        sentence={
          <>
            <Words>Waiting for</Words>
            <SessionName target={target} />
            <Words>to reply</Words>
          </>
        }
        preview=""
        busy
        end={timeText}
      />
    );
  }
  if (reply.kind === "none") {
    return (
      <ExchangeLine
        {...shared}
        icon={reply.status ? <SessionToolStatusIcon status={reply.status} /> : null}
        sentence={
          <>
            <SessionName target={target} />
            <Words>did not reply</Words>
          </>
        }
        preview={noReplySummary(reply)}
        muted
        hint={reply.status?.description}
        end={timeText}
      />
    );
  }
  return (
    <ExchangeLine
      {...shared}
      icon={<LineIcon name="reply" />}
      sentence={
        <>
          <SessionName target={target} />
          <Words>replied</Words>
        </>
      }
      preview={previewLine(reply.text)}
      end={
        <>
          {reply.durationMs === null ? null : (
            <Text style={styles.meta}>{formatAgentDuration(reply.durationMs)}</Text>
          )}
          {timeText}
        </>
      }
    />
  );
}

/**
 * The desktop `ExchangeLine`, in the style of the tool lines: an icon, a sentence with the chip of
 * the session, the start of the text, and the state and the time at the end. A press shows its call
 * in the tool details sheet.
 */
function ExchangeLine({
  call,
  icon,
  sentence,
  preview,
  muted = false,
  busy = false,
  label,
  hint,
  actions,
  end,
}: {
  /** The call that a press shows in the tool details. */
  call: ExchangeCall;
  icon: ReactNode;
  sentence: ReactNode;
  preview: string;
  /** The sent message and a missing reply show in muted color, a reply in the text color. */
  muted?: boolean;
  busy?: boolean;
  label: string;
  hint?: string | undefined;
  actions: LineActions;
  end: ReactNode;
}): ReactElement {
  const { desktop } = useAppTheme();
  const { openFullView } = useTranscriptRows();
  return (
    <Touchable
      feedback="highlight"
      onPress={() =>
        openFullView({ kind: "tool", messageId: call.message.id, title: call.row.displayName })
      }
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint ? `${hint} Shows the details.` : "Shows the details."}
      accessibilityState={{ busy }}
      {...actions}
      style={styles.line}
    >
      <View style={styles.icon}>{icon}</View>
      <View style={styles.sentenceRow}>{sentence}</View>
      {preview.length > 0 ? (
        <Text
          numberOfLines={1}
          style={[
            styles.preview,
            {
              color: muted ? desktop.mutedForeground : withAlpha(desktop.foreground, 0.8),
            },
          ]}
        >
          {preview}
        </Text>
      ) : (
        <View style={styles.spacer} />
      )}
      <View style={styles.end}>{end}</View>
    </Touchable>
  );
}

/** A send, a wait, or a reply that the transcript does not pair, as an exchange of its own. */
export const SessionExchangeRow = memo(function SessionExchangeRow({
  row,
  message,
}: {
  row: ExchangeRowKind;
  message: AgentChatMessage;
}): ReactElement {
  const call = { message, row };
  return row.line.kind === "send" ? (
    <SessionExchange send={call} wait={null} />
  ) : (
    <SessionExchange send={null} wait={call} />
  );
});

/** The call of a message of an exchange item, or null for a message that shows otherwise. */
const useExchangeCall = (message: AgentChatMessage): ExchangeCall | null => {
  const { presentToolCall } = useTranscriptRows();
  const row = messageRowKind(message, presentToolCall);
  return row.kind === "session_exchange" ? { message, row } : null;
};

/** A message that this agent sent to another agent and the wait for its reply, in one item. */
export const AgentExchangeRow = memo(function AgentExchangeRow({
  item,
}: {
  item: AgentExchangeListItem;
}): ReactElement {
  const send = useExchangeCall(item.send.message);
  const wait = useExchangeCall(item.wait.message);
  return <SessionExchange send={send} wait={wait} />;
});

/** The 14-point icon column of a tool line and its 8-point gap. */
const ICON = 14;
const GAP = 8;

const styles = StyleSheet.create((theme) => ({
  // The desktop `my-0.5 flex flex-col`.
  exchange: { marginVertical: 2 },
  // The `ToolLine` row: the desktop `flex min-h-6 items-center gap-2 text-xs`.
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: GAP,
    minHeight: 32,
    paddingHorizontal: theme.space.xs,
  },
  icon: { width: ICON, alignItems: "center", justifyContent: "center" },
  // The desktop `flex min-w-0 shrink items-center gap-1.5 font-medium text-foreground`.
  sentenceRow: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 },
  sentence: {
    ...sansWeight("medium"),
    fontSize: 13,
    lineHeight: 18,
    flexShrink: 0,
    color: theme.desktop.foreground,
  },
  // The desktop `min-w-0 flex-1 truncate`.
  preview: {
    ...sansWeight("regular"),
    fontSize: 13,
    lineHeight: 18,
    flex: 1,
    minWidth: 0,
  },
  spacer: { flex: 1 },
  muted: { color: theme.desktop.mutedForeground },
  // The desktop `flex shrink-0 items-center gap-2 pl-2 text-[11px] text-muted-foreground`.
  end: {
    flexDirection: "row",
    alignItems: "center",
    gap: GAP,
    flexShrink: 0,
    paddingLeft: theme.space.sm,
  },
  meta: {
    ...sansWeight("regular"),
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
    color: theme.desktop.mutedForeground,
  },
}));
