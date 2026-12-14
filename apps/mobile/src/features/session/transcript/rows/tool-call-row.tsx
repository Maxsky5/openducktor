import {
  getToolLifecyclePhase,
  type ToolLifecyclePhase,
} from "@openducktor/frontend-core/sessions/messages/tool-lifecycle";
import {
  hasExpandableToolDetails,
  isRegularToolPreparing,
  readRegularToolTiming,
  readToolDetailAvailability,
  regularToolLineName,
  resolveRegularToolSummary,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-tool-presentation";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { readSessionToolLine } from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { extractToolCallImages } from "@openducktor/frontend-core/sessions/messages/tool-images";
import { memo, type ReactElement, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranscriptRows } from "../transcript-rows-context";
import { ToolErrorPreview, ToolLine } from "./row-parts";
import { QuestionAnswers, ToolFileEdits } from "./tool-details";
import { sessionToolSummaryText } from "./session-tool-line";
import { SessionToolCallLine } from "./session-tool-target";
import { ToolDenialNotice } from "./tool-denial";
import { ToolImageStrip } from "./tool-image-strip";

const PATH_TOOL_TYPES: ReadonlySet<ToolMeta["toolType"]> = new Set(["read", "list", "file_edit"]);

/** The state that a screen reader hears after the tool name and summary. */
const toolStateLabel = (phase: ToolLifecyclePhase, running: boolean): string => {
  if (phase === "failed") return ", failed";
  if (phase === "cancelled") return ", cancelled";
  if (phase === "blocked") return ", blocked";
  return running ? ", running" : "";
};

/**
 * The desktop `RegularToolMessage`: one compact line with the tool name, its summary, and its
 * timing, and the error preview of a failed call under it. A press opens the input, output, and
 * error of the call in the tool details sheet. Question answers, file edit cards, and why a policy
 * blocked the call show under the line. A session tool call shows the chip of its session, what it
 * looks for and found, and its status. A send, a wait, or a reply that did not fail shows as an
 * exchange row with the other agent in `SessionExchangeRow` instead.
 */
export const ToolCallRow = memo(function ToolCallRow({
  meta,
  messageId,
  messageContent,
  messageTimestamp,
  timeLabel,
  displayName,
  rowKey,
}: {
  meta: ToolMeta;
  messageId: string;
  messageContent: string;
  messageTimestamp: string;
  timeLabel: string;
  displayName: string;
  rowKey: string;
}): ReactElement {
  const { workingDirectory, openFullView } = useTranscriptRows();
  const phase = getToolLifecyclePhase(meta);
  const expandable = hasExpandableToolDetails(readToolDetailAvailability(meta));
  const summary = resolveRegularToolSummary(meta, messageContent, workingDirectory);
  const sessionLine = readSessionToolLine(meta);
  const timing = readRegularToolTiming(meta, messageTimestamp);
  const preparing = isRegularToolPreparing(meta);
  const name = sessionLine?.name ?? regularToolLineName(meta, displayName);
  const summaryText = sessionLine ? sessionToolSummaryText(sessionLine) : summary.text;
  const stateLabel = toolStateLabel(phase, timing.isActive && !preparing);
  const errorLabel = summary.errorPreview === null ? "" : `: ${summary.errorPreview}`;
  const toolImages = useMemo(
    () => extractToolCallImages(meta, workingDirectory),
    [meta, workingDirectory],
  );
  const lineProps = {
    meta,
    phase,
    name,
    summary: summary.text,
    summaryEllipsis: PATH_TOOL_TYPES.has(meta.toolType) ? "middle" : "tail",
    preparing,
    durationMs: timing.durationMs,
    timeLabel,
    onPress: expandable
      ? () => openFullView({ kind: "tool", messageId, title: displayName })
      : null,
    accessibilityLabel: `${name}${summaryText.length > 0 ? `: ${summaryText}` : ""}${stateLabel}${errorLabel}`,
  } as const;
  return (
    <View style={styles.row}>
      {sessionLine ? (
        <SessionToolCallLine line={sessionLine} {...lineProps} />
      ) : (
        <ToolLine {...lineProps} />
      )}
      {summary.errorPreview === null ? null : <ToolErrorPreview text={summary.errorPreview} />}
      {meta.denial ? <ToolDenialNotice callId={meta.callId} denial={meta.denial} /> : null}
      <QuestionAnswers meta={meta} />
      <ToolFileEdits meta={meta} resetKey={rowKey} />
      {toolImages.length > 0 ? <ToolImageStrip images={toolImages} rowKey={rowKey} /> : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  // The desktop `space-y-1 py-0.5` around a tool line and its parts.
  row: { gap: theme.space.xs, paddingVertical: 2 },
}));
