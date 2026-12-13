import type { AgentSessionHistoryMessage, HandoffNativeSession } from "@openducktor/contracts";
import type { AgentSessionTurnRecord } from "../../ports/agent-session-turn-store-port";
import type { SideChatCopy } from "../../ports/side-chat-store-port";
import {
  eligibleItems,
  type HandoffPrefixDigest,
  type InheritedHistory,
} from "./runtime-handoff-history";

type Cutoff = Extract<SideChatCopy["context"], { source: HandoffNativeSession }>;
type Segment = { member: HandoffNativeSession; messages: AgentSessionHistoryMessage[] };
const encoder = new TextEncoder();

/** A steer alone does not prove that the preceding turn ended. */
export function sideChatTurnBoundary(
  history: AgentSessionHistoryMessage[],
  turns: AgentSessionTurnRecord[],
  active: boolean,
  hasPriorSegment = false,
) {
  const accepted = history.findLast(
    (message) => message.role === "user" && message.state === "read",
  );
  const endedInput = turns.findLast((turn) => turn.end);
  const ended = endedInput?.end;
  const finalId = ended?.finalMessageId ?? ended?.interruption?.messageId;
  let marker = history.findLastIndex(
    (message) =>
      message.messageId === finalId ||
      (message.role === "assistant" &&
        (!!message.forkPoint ||
          message.error !== undefined ||
          message.parts.some(
            (part) => part.kind === "step" && part.phase === "finish" && part.reason === "stop",
          ))) ||
      (message.role === "system" && message.notice?.reason === "session_interrupted"),
  );
  if (ended && !finalId) {
    const start = history.findIndex((message) => message.messageId === endedInput?.userMessageId);
    marker = Math.max(marker, start);
  }
  // A completed turn can include tool results after its final text reply.
  const reply = history[marker];
  let end = marker;
  while (end >= 0 && end + 1 < history.length && history[end + 1]?.role !== "user") end++;
  return {
    acceptedMessageId: accepted?.messageId,
    lastCompleted: reply?.role === "assistant" ? reply.forkPoint : undefined,
    completedTurnEndId: history[end]?.messageId,
    messages: active && (end >= 0 || hasPriorSegment) ? history.slice(0, end + 1) : history,
  };
}

/** Freeze the visible range, including the last partial text item, without saving any raw content. */
export function sideChatRange(
  segments: Segment[],
  digest: HandoffPrefixDigest,
  cutoff?: Cutoff,
): { context: Cutoff; history: InheritedHistory } | null {
  const items = [];
  let context: Cutoff | undefined;
  let partialHistory = false;
  let matched = false;
  outer: for (const { member, messages } of segments) {
    const seen = new Set<string>();
    for (const message of messages) {
      if (seen.has(message.messageId)) continue;
      seen.add(message.messageId);
      partialHistory ||= message.parts.some(
        (part) => part.kind === "tool" && !!part.detailsOmitted,
      );
      for (const item of eligibleItems(message, true)) {
        if (!item.text.trim()) continue;
        const final =
          cutoff &&
          member.runtimeKind === cutoff.source.runtimeKind &&
          member.externalSessionId === cutoff.source.externalSessionId &&
          member.workingDirectory === cutoff.source.workingDirectory &&
          message.messageId === cutoff.throughMessageId &&
          item.partId === cutoff.throughPartId;
        const bytes = encoder.encode(item.text);
        if (final) {
          if (bytes.length < cutoff.visibleBytes) return null;
          item.text = new TextDecoder("utf8", { ignoreBOM: true }).decode(
            bytes.subarray(0, cutoff.visibleBytes),
          );
        }
        items.push(item);
        context = {
          source: member,
          throughMessageId: message.messageId,
          ...(item.partId && { throughPartId: item.partId }),
          visibleBytes: final ? cutoff.visibleBytes : bytes.length,
          digest: "",
        };
        if (final) {
          matched = true;
          break outer;
        }
      }
    }
  }
  if (!context || (cutoff && !matched)) return null;
  context.digest = digest(encoder.encode(JSON.stringify(items)));
  if (cutoff && context.digest !== cutoff.digest) return null;
  return { context, history: { items, partialHistory } };
}
