import type { AgentMessageTarget, AgentSessionHistoryMessage } from "@openducktor/contracts";
import { agentSessionRefsEqual } from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { AgentSessionTurnStorePort } from "../../ports/agent-session-turn-store-port";
import type { QueuePersistenceDependencies } from "./agent-message-queue-persistence";
import type { AgentSessionLiveControlPort } from "./agent-session-live-state-service";
import { isGoalDrivingWork, isReadyForTurn } from "./session-foreground-readiness";

/**
 * Proves the end of a turn that this host did not see end. The newest saved turn must be complete,
 * and its message must be the last user message of the native history. A turn with no user message
 * of its own has no such proof.
 */
export const createQueueReleaseCheck =
  ({
    live,
    turns,
    history,
  }: {
    live: Pick<AgentSessionLiveControlPort, "read">;
    /** Its reads include the turns that the runner journaled before the read. */
    turns: Pick<AgentSessionTurnStorePort, "listTurns">;
    history: (
      target: AgentMessageTarget,
      profileId?: string,
    ) => Effect.Effect<AgentSessionHistoryMessage[], HostError>;
  }): QueuePersistenceDependencies["checkRelease"] =>
  (target) =>
    Effect.gen(function* () {
      const state = yield* live.read(target);
      if (
        state.type !== "live" ||
        !agentSessionRefsEqual(target, state.session.ref) ||
        !isReadyForTurn(state.session) ||
        isGoalDrivingWork(state.session)
      )
        return "not_ready";
      const latest = (yield* turns.listTurns(target)).at(-1);
      if (latest?.end?.outcome !== "completed") return "unfinished";
      const native = yield* history(target, state.session.runtimeProfileId);
      const preceding = native.findLast((message) => message.role === "user");
      return preceding?.state === "read" && preceding.messageId === latest.userMessageId
        ? "completed"
        : "unfinished";
    });
