import type {
  AgentSessionLiveRef,
  RunnerWorkspaceRef,
  TaskAgentSessions,
  WorkspaceRef,
} from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { AcceptedUserInput } from "../../domain/workspace-sessions/workspace-session-title";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import type { AgentSessionTurnStorePort } from "../../ports/agent-session-turn-store-port";
import type { AgentSessionRepository } from "../../ports/task-repository-ports";
import { syncsTitleAfterTurn } from "../workspaces/workspace-session-runtime-title-sync";

export type SessionFactConsumerDependencies = {
  /** The saved Workspace Sessions: their activity and their titles. */
  workspace: {
    recordActivity(ref: AgentSessionLiveRef, occurredAt: number): Effect.Effect<void, HostError>;
    recordObservedMessage(
      ref: AgentSessionLiveRef,
      accepted: AcceptedUserInput,
    ): Effect.Effect<void, HostError>;
    syncTitleAfterTurn(ref: AgentSessionLiveRef): Effect.Effect<void, HostError>;
  };
  /** The open workspace of a session. Saved sessions can get activity after their task closes. */
  readOpenWorkspace(ref: AgentSessionLiveRef): Effect.Effect<WorkspaceRef | null, HostError>;
  tasks: Pick<AgentSessionRepository, "recordAgentSessionActivity">;
  turns: Pick<AgentSessionTurnStorePort, "recordTurnStart" | "recordTurnEnd">;
  /** Publishes the saved session records of a task to the clients. */
  publishActivityRecords(
    scope: RunnerWorkspaceRef,
    records: TaskAgentSessions,
  ): Effect.Effect<void, HostError>;
  /** Shows a failed save as a fault of the session, through the runner. */
  reportPersistenceFault(ref: AgentSessionLiveRef, message: string): Effect.Effect<void, HostError>;
  log(message: string): Effect.Effect<void>;
};

/**
 * Saves the session facts of a runner journal. Each apply is idempotent or monotonic, so two
 * processes that observe the same session save the same rows. A failed save is a fault of its
 * session: the consumer logs it, shows it, and goes on with the next fact.
 */
export const createSessionFactConsumer = ({
  workspace,
  readOpenWorkspace,
  tasks,
  turns,
  publishActivityRecords,
  reportPersistenceFault,
  log,
}: SessionFactConsumerDependencies) => {
  const recordActivity = (rootRef: AgentSessionLiveRef, atMs: number) =>
    Effect.gen(function* () {
      yield* workspace.recordActivity(rootRef, atMs);
      const scope = yield* readOpenWorkspace(rootRef);
      if (!scope) return;
      const saved = yield* tasks
        .recordAgentSessionActivity({ ...scope, identity: rootRef, occurredAt: atMs })
        .pipe(
          Effect.mapError((cause) => toHostOperationError(cause, "agent-session.persist-activity")),
        );
      if (saved)
        yield* publishActivityRecords(
          { runnerId: rootRef.runnerId, workspaceId: scope.workspaceId },
          { taskId: saved.taskId, agentSessions: saved.agentSessions },
        );
    });

  const recordAccepted = (fact: Extract<SessionFact, { kind: "user_message_accepted" }>) =>
    Effect.gen(function* () {
      const { ref } = fact;
      yield* workspace.recordObservedMessage(ref, {
        text: fact.titleText,
        occurredAt: fact.startedAtMs,
      });
      const scope = yield* readOpenWorkspace(ref);
      // A session with no open workspace saves no turn.
      if (scope)
        yield* turns.recordTurnStart({
          runtimeKind: ref.runtimeKind,
          externalSessionId: ref.externalSessionId,
          workspaceId: scope.workspaceId,
          userMessageId: fact.userMessageId,
          userMessageHash: fact.userMessageHash,
          startedAt: new Date(fact.startedAtMs).toISOString(),
          model: fact.model ?? undefined,
        });
    });

  const recordTurnEnd = (fact: Extract<SessionFact, { kind: "turn_ended" }>) =>
    Effect.gen(function* () {
      const { ref, turn } = fact;
      if (turn)
        yield* turns.recordTurnEnd(
          {
            runtimeKind: ref.runtimeKind,
            externalSessionId: ref.externalSessionId,
            userMessageId: turn.userMessageId,
          },
          {
            completedAt: new Date(fact.completedAtMs).toISOString(),
            outcome: fact.outcome,
            durationMs: turn.durationMs,
            finalMessageId: turn.finalMessageId ?? undefined,
            interruption: turn.interruption ?? undefined,
          },
        );
      // A runtime that gets the title after a turn gets it after every turn end.
      if (syncsTitleAfterTurn(ref.runtimeKind)) yield* workspace.syncTitleAfterTurn(ref);
    });

  const faultOf =
    (ref: AgentSessionLiveRef) =>
    (failure: HostError): Effect.Effect<void> =>
      log(`agent-session.persist ${ref.externalSessionId}: ${failure.message}`).pipe(
        Effect.andThen(reportPersistenceFault(ref, failure.message)),
        Effect.catch((reported) =>
          log(`Failed to report a session save failure: ${reported.message}`),
        ),
      );

  return {
    /** Saves one fact. It never fails: a failed save becomes a fault of its session. */
    apply: (fact: SessionFact): Effect.Effect<void> => {
      switch (fact.kind) {
        case "session_activity":
          return recordActivity(fact.rootRef, fact.atMs).pipe(Effect.catch(faultOf(fact.rootRef)));
        case "user_message_accepted":
          return recordAccepted(fact).pipe(Effect.catch(faultOf(fact.ref)));
        case "turn_ended":
          return recordTurnEnd(fact).pipe(Effect.catch(faultOf(fact.ref)));
      }
    },
  };
};
export type SessionFactConsumer = ReturnType<typeof createSessionFactConsumer>;
