import {
  type AgentSessionHistoryMessage,
  type AgentSessionLiveRef,
  readSubagentDelivery,
} from "@openducktor/contracts";
import { agentSessionRefsEqual } from "@openducktor/core";
import type { AgentSessionTurnRecord } from "../../ports/agent-session-turn-store-port";
import { inlineReceipts } from "./subagent-results";
import type { Run, SubagentRuns } from "./subagent-runs";

/**
 * Finds what the parents already read of the runs of an earlier server, which can stop before it
 * saves a receipt. The text of each notice names its runs, so this server sends nothing twice.
 */
export function createEarlierReceipts(deps: {
  runs: SubagentRuns;
  /** Saves that the turn of `messageId` read the result. */
  received: (parent: AgentSessionLiveRef, messageId: string, run: Run) => void;
}) {
  const { runs } = deps;
  const readResult = (ref: AgentSessionLiveRef, messageId: string | undefined, run: Run) => {
    if (!run.received || run.received.result) return;
    if (!agentSessionRefsEqual(run.session.parent.target, ref)) return;
    run.received.result = true;
    if (run.outcome) runs.markDelivery(run, "delivered");
    if (messageId) deps.received(ref, messageId, run);
  };
  const readNotice = (ref: AgentSessionLiveRef, messageId: string, text: string) => {
    for (const notice of readSubagentDelivery(text) ?? []) {
      const run = runs.lookup(notice);
      if (!run?.received) continue;
      if ("outcome" in notice) {
        readResult(ref, messageId, run);
        continue;
      }
      run.received.questions.add(notice.requestId);
      for (const question of run.questions.values())
        if (question.id === notice.requestId) question.notified = true;
    }
  };
  return {
    readNotice,
    readResult,
    /** Reads the notices and the wait results in the runtime history of a parent. */
    readParent: (
      ref: AgentSessionLiveRef,
      history: readonly AgentSessionHistoryMessage[],
      turns: readonly AgentSessionTurnRecord[],
    ) => {
      const turnIds = new Set(turns.map(({ userMessageId }) => userMessageId));
      let messageId: string | undefined;
      for (const entry of history) {
        if (entry.role === "user" && entry.state === "read" && turnIds.has(entry.messageId)) {
          messageId = entry.messageId;
          readNotice(ref, messageId, entry.text);
        }
        if (entry.role !== "assistant") continue;
        for (const part of entry.parts) {
          if (part.kind !== "tool") continue;
          for (const run of inlineReceipts(ref.runtimeKind, part, runs.lookup))
            readResult(ref, messageId, run);
        }
      }
    },
  };
}
