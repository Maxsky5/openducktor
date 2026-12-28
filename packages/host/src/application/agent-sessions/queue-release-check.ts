import type { AgentMessageTarget, AgentSessionHistoryMessage } from "@openducktor/contracts";
import { agentSessionRefsEqual } from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { AgentSessionLiveControlPort } from "./agent-session-live-state-service";
import type { QueuePersistenceDependencies } from "./agent-message-queue-persistence";
import { isReadyForTurn, isGoalDrivingWork } from "./session-foreground-readiness";

/** The runner identifies the predecessor. The store verifies its completion when it claims the head. */
export const createQueueReleaseCheck =
  ({
    awaitJournal,
    live,
    history,
  }: {
    awaitJournal: () => Effect.Effect<void, HostError>;
    live: Pick<AgentSessionLiveControlPort, "read">;
    history: (
      target: AgentMessageTarget,
      profileId?: string,
    ) => Effect.Effect<AgentSessionHistoryMessage[], HostError>;
  }): QueuePersistenceDependencies["checkRelease"] =>
  (target, explicit) =>
    Effect.gen(function* () {
      const state = yield* live.read(target);
      if (
        state.type !== "live" ||
        !agentSessionRefsEqual(target, state.session.ref) ||
        !isReadyForTurn(state.session) ||
        isGoalDrivingWork(state.session)
      )
        return null;
      if (explicit) return { kind: "explicit" } as const;
      const native = yield* history(target, state.session.runtimeProfileId);
      const preceding = native.findLast((message) => message.role === "user");
      if (!preceding || preceding.state !== "read") return null;
      yield* awaitJournal();
      return { kind: "completed", userMessageId: preceding.messageId } as const;
    });
