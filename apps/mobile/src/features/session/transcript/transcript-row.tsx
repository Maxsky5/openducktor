import { buildToolSummary } from "@openducktor/frontend-core/sessions/messages/tool-summary";
import { formatTurnDurationLabel } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
import { getSubagentMessageSessionKey } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useFlashListContext, useRecyclingState } from "@shopify/flash-list";
import { memo, type PropsWithChildren, type ReactElement, use, useCallback } from "react";
import { View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { RISE_IN } from "@/theme/tokens";
import { AnswerPartRow, AssistantMessageRow } from "./rows/assistant-message-row";
import { CompactionRow } from "./rows/compaction-row";
import { ComputerUseRow } from "./rows/computer-use-row";
import { HtmlPreviewRow } from "./rows/html-preview-row";
import { ImageGenerationRow } from "./rows/image-generation-row";
import { NoticeRow } from "./rows/notice-row";
import { ReasoningPartRow, ReasoningRow } from "./rows/reasoning-row";
import { RowLayoutProvider } from "./rows/disclosure";
import { RoutineToolRow } from "./rows/routine-tool-row";
import { SeparatorRow } from "./rows/separator-row";
import { AgentExchangeRow, SessionExchangeRow } from "./rows/session-exchange-row";
import { SubagentRow } from "./rows/subagent-row";
import { SystemRow } from "./rows/system-row";
import { TaskToolRow } from "./rows/task-tool-row";
import { ToolCallRow } from "./rows/tool-call-row";
import { ToolRunListRow } from "./rows/tool-run-rows";
import { arrivalKey, hasJustArrived } from "./transcript-arrivals";
import { TranscriptArrivalsContext } from "./transcript-arrivals-context";
import type { TranscriptRowItem } from "./transcript-list-items";
import { UserMessageRow } from "./rows/user-message-row";
import { ArtifactToolRow, WorkflowToolRow } from "./rows/workflow-tool-row";
import { useMessageStreaming, useSubagentPendingCount } from "./transcript-row-state";
import { type MessageRowKind, messageRowKind } from "./transcript-row-type";
import { useTranscriptRows } from "./transcript-rows-context";
import { messageTimeLabel } from "./transcript-text";
import { RuntimeHandoffIndicator } from "../runtime-handoff-indicator";

/**
 * One transcript row, as the desktop `AgentChatThreadRow`. The list keeps the object of an
 * unchanged row, so a streamed change renders only the row that changed. The row reads its
 * streaming state and its Subagent pending input from the row state store, so a change of either
 * renders only the rows that it changes. A part that opens or closes asks the list to measure the
 * row again in the same frame.
 */
export const TranscriptRow = memo(function TranscriptRow({
  item,
}: {
  item: TranscriptRowItem;
}): ReactElement {
  const { rowState, parentSession } = useTranscriptRows();
  const list = useFlashListContext();
  const layoutRow = useCallback(() => list?.layout(), [list]);
  const message = item.kind === "message" ? item.message : null;
  const messageId = item.kind === "message_part" ? item.messageId : message?.id;
  const isStreaming = useMessageStreaming(rowState, messageId ?? "");
  const subagentSessionKey =
    message?.meta?.kind === "subagent"
      ? getSubagentMessageSessionKey({ message, parentSession })
      : null;
  const subagentPendingCount = useSubagentPendingCount(rowState, subagentSessionKey);
  return (
    <RowLayoutProvider value={layoutRow}>
      <ArrivalView rowKey={arrivalKey(item)}>
        {renderItem(item, isStreaming, subagentPendingCount)}
      </ArrivalView>
    </RowLayoutProvider>
  );
});

/**
 * The frame of a row. A row that comes live fades and rises in once. The others, such as the rows
 * that a session opens with, are plain views. A row keeps its frame until the list gives the cell
 * to another row.
 */
function ArrivalView({ rowKey, children }: PropsWithChildren<{ rowKey: string }>): ReactElement {
  const arrivals = use(TranscriptArrivalsContext);
  const reducedMotion = useReducedMotion();
  const [enters] = useRecyclingState(
    () => !reducedMotion && hasJustArrived(arrivals, rowKey),
    [rowKey],
  );
  return enters ? (
    <Animated.View key={rowKey} style={[styles.row, RISE_IN]}>
      {children}
    </Animated.View>
  ) : (
    <View style={styles.row}>{children}</View>
  );
}

function renderItem(
  item: TranscriptRowItem,
  isStreaming: boolean,
  subagentPendingCount: number,
): ReactElement {
  switch (item.kind) {
    case "tool_run":
      return <ToolRunListRow item={item} />;
    case "agent_exchange":
      return <AgentExchangeRow item={item} />;
    case "message_part":
      return item.look === "reasoning" ? (
        <ReasoningPartRow part={item} />
      ) : (
        <AnswerPartRow part={item} isStreaming={isStreaming} />
      );
    case "turn_duration":
      return <SeparatorRow label={formatTurnDurationLabel(item.durationMs)} />;
    case "fork_boundary":
      return <SeparatorRow label={item.label} accessibilityLabel={`Fork: ${item.label}`} />;
    case "compaction":
      return <CompactionRow row={item} />;
    case "message":
      return (
        <MessageRow
          message={item.message}
          rowKey={item.key}
          isStreaming={isStreaming}
          subagentPendingCount={subagentPendingCount}
        />
      );
  }
}

type ToolRowKind = Extract<
  MessageRowKind,
  {
    kind:
      | "computer_use"
      | "task_tool"
      | "routine_tool"
      | "workflow_tool"
      | "artifact_tool"
      | "tool"
      | "session_exchange";
  }
>;

/** The row of a tool call: its own row for each kind of tool. */
function ToolRow({
  row,
  message,
  rowKey,
  timeLabel,
}: {
  row: ToolRowKind;
  message: AgentChatMessage;
  rowKey: string;
  timeLabel: string;
}): ReactElement {
  switch (row.kind) {
    case "computer_use":
      return (
        <ComputerUseRow
          meta={row.meta}
          messageTimestamp={message.timestamp}
          timeLabel={timeLabel}
          rowKey={rowKey}
        />
      );
    case "task_tool":
      return (
        <TaskToolRow
          meta={row.meta}
          messageId={message.id}
          tool={row.taskTool}
          messageContent={message.content}
          messageTimestamp={message.timestamp}
          timeLabel={timeLabel}
          rowKey={rowKey}
        />
      );
    case "routine_tool":
      return (
        <RoutineToolRow
          meta={row.meta}
          messageId={message.id}
          displayName={row.displayName}
          messageContent={message.content}
          messageTimestamp={message.timestamp}
          timeLabel={timeLabel}
          rowKey={rowKey}
        />
      );
    case "workflow_tool":
      return (
        <WorkflowToolRow
          meta={row.meta}
          messageId={message.id}
          odtTool={row.odtTool}
          messageTimestamp={message.timestamp}
          timeLabel={timeLabel}
          displayName={row.displayName}
          summary={buildToolSummary(row.meta, message.content)}
          document={null}
        />
      );
    case "artifact_tool":
      return (
        <ArtifactToolRow
          meta={row.meta}
          messageId={message.id}
          operation={row.operation}
          messageTimestamp={message.timestamp}
          timeLabel={timeLabel}
          displayName={row.displayName}
        />
      );
    case "tool":
      return (
        <ToolCallRow
          meta={row.meta}
          messageId={message.id}
          messageContent={message.content}
          messageTimestamp={message.timestamp}
          timeLabel={timeLabel}
          displayName={row.displayName}
          rowKey={rowKey}
        />
      );
    case "session_exchange":
      return <SessionExchangeRow row={row} message={message} />;
  }
}

/** The desktop `MessageBody`: the row of each message kind. */
function MessageRow({
  message,
  rowKey,
  isStreaming,
  subagentPendingCount,
}: {
  message: AgentChatMessage;
  rowKey: string;
  isStreaming: boolean;
  subagentPendingCount: number;
}): ReactElement {
  const { presentToolCall } = useTranscriptRows();
  const row = messageRowKind(message, presentToolCall);
  const timeLabel = messageTimeLabel(message);
  switch (row.kind) {
    case "image":
      return <ImageGenerationRow part={row.meta} rowKey={rowKey} />;
    case "reasoning":
      return <ReasoningRow message={message} rowKey={rowKey} />;
    case "html_preview":
      return <HtmlPreviewRow meta={row.meta} preview={row.preview} rowKey={rowKey} />;
    case "subagent":
      return (
        <SubagentRow
          meta={row.meta}
          pendingCount={subagentPendingCount}
          timeLabel={timeLabel}
          rowKey={rowKey}
        />
      );
    case "notice":
      return row.meta.reason === "runtime_handoff" ? (
        <RuntimeHandoffIndicator
          direction={row.meta.direction}
          title={row.meta.title}
          detail={row.meta.contextNote}
        />
      ) : (
        <NoticeRow message={message} meta={row.meta} timeLabel={timeLabel} />
      );
    case "user":
      return <UserMessageRow message={message} rowKey={rowKey} timeLabel={timeLabel} />;
    case "assistant":
      return <AssistantMessageRow message={message} rowKey={rowKey} isStreaming={isStreaming} />;
    case "system":
      return <SystemRow message={message} rowKey={rowKey} timeLabel={timeLabel} />;
    default:
      return <ToolRow row={row} message={message} rowKey={rowKey} timeLabel={timeLabel} />;
  }
}

const styles = StyleSheet.create((theme) => ({
  // The desktop transcript `px-4`. Wide screens keep a readable line length.
  row: {
    width: "100%",
    maxWidth: theme.layout.readableWidth + 2 * theme.layout.screenPadding,
    alignSelf: "center",
    paddingHorizontal: theme.layout.screenPadding,
  },
}));
