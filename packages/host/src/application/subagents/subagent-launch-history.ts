import {
  type AgentSessionHistoryMessage,
  type ModelTarget,
  historicalSubagentStartSchema,
  readSubagentDelivery,
  type SubagentRun,
  type SubagentStartInput,
} from "@openducktor/contracts";
import { readSubagentStartReply, subagentModelSelection } from "@openducktor/core";
import { Effect } from "effect";
import { turnMatchesMessage } from "../../domain/agent-session-message-fingerprint";
import type { AgentSessionTurnStorePort } from "../../ports/agent-session-turn-store-port";
import { promptPreview } from "./subagent-results";

type Launch = { index: number; subagentId: string; input: SubagentStartInput; startedAt: string };
type Card = { index: number; run: SubagentRun };

/** A launch can fail before the host creates a session. Its parent owns the only transcript. */
export function unlinkedLaunchCards(
  history: AgentSessionHistoryMessage[],
  linked: ReadonlySet<string>,
  parent: Pick<ModelTarget, "runtimeKind" | "runtimeProfileId">,
  turns: ReturnType<AgentSessionTurnStorePort["listTurns"]>,
) {
  return Effect.gen(function* () {
    const launches = new Map<string, Launch>();
    const cards = new Map<string, Card>();
    history.forEach((entry, index) => {
      if (entry.role !== "assistant") return;
      for (const part of entry.parts) {
        if (part.kind !== "tool") continue;
        const reply = readSubagentStartReply(part);
        if (!reply) continue;
        const { runId, subagentId } = reply.returned === "started" ? reply : reply.run;
        if (linked.has(subagentId) || cards.has(runId)) continue;
        if (reply.returned === "completed" && !reply.run.session) {
          cards.set(runId, {
            index,
            run: {
              ...reply.run,
              model: subagentModelSelection(parent, reply.run.model),
              delivery: "delivered",
            },
          });
          continue;
        }
        if (launches.has(runId)) continue;
        const input = historicalSubagentStartSchema.safeParse(part.input);
        if (input.success)
          launches.set(runId, { index, subagentId, input: input.data, startedAt: entry.timestamp });
      }
    });
    if (!launches.size) return cards.values();

    const saved = new Map((yield* turns).map((turn) => [turn.userMessageId, turn]));
    for (const entry of history) {
      if (entry.role !== "user" || entry.state !== "read") continue;
      const turn = saved.get(entry.messageId);
      const keys = turn?.delegation?.resultOf;
      if (!turn || !keys || !turnMatchesMessage(turn, entry.text)) continue;
      for (const result of readSubagentDelivery(entry.text) ?? []) {
        if (!("outcome" in result) || result.outcome === "succeeded" || result.session) continue;
        const { runId, subagentId, title } = result;
        const launch = launches.get(runId);
        if (
          !launch ||
          launch.subagentId !== subagentId ||
          launch.input.title !== title ||
          !keys.some((key) => key.runId === runId && key.subagentId === subagentId)
        )
          continue;
        cards.set(runId, {
          index: launch.index,
          run: {
            runId,
            subagentId,
            title,
            startedAt: launch.startedAt,
            promptPreview: promptPreview(launch.input.prompt),
            model: subagentModelSelection(parent, launch.input.model),
            pendingInput: [],
            waitingFor: [],
            status: result.outcome,
            delivery: "delivered",
            ...(result.outcome === "failed" && { problem: result.problem }),
          },
        });
      }
    }
    return cards.values();
  });
}
