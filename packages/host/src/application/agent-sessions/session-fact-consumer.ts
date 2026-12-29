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
import {
  VerifyingJournalEvidence,
  type SessionFactCommitPort,
} from "../../ports/journal-store-port";
import { withRunner, type RunnerConnection } from "../../ports/runner-registry-port";
import type { ServerInstancePort } from "../../ports/server-instance-port";
import type { AgentSessionRepository } from "../../ports/task-repository-ports";
import { syncsTitleAfterTurn } from "../workspaces/workspace-session-runtime-title-sync";
import type { AgentMessageDeliveryService } from "./agent-message-delivery-service";
import { afterFactCommit } from "./session-fact-commit";
import type { SideChatCommands } from "./side-chat-commands";

type RunnerFactServices = {
  connection: RunnerConnection;
  authorize(ref: AgentSessionLiveRef): Effect.Effect<void, HostError>;
  journal: Pick<SessionFactCommitPort, "commit"> | undefined;
  delivery: Pick<AgentMessageDeliveryService, "commitFact">;
  sideChats: Pick<SideChatCommands, "prepareAcceptance"> | undefined;
  peers: Pick<ServerInstancePort, "notify">;
  /** Reads each saved fact of the link, for the services that missed its live event. */
  committed?: ((fact: SessionFact) => void) | undefined;
};

const sessionOf = (fact: SessionFact) =>
  fact.kind === "session_activity" ? fact.rootRef : fact.ref;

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
 * session. The caller must stop recovery before acknowledging the fact.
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
        yield* afterFactCommit(
          publishActivityRecords(
            { runnerId: rootRef.runnerId, workspaceId: scope.workspaceId },
            { taskId: saved.taskId, agentSessions: saved.agentSessions },
          ),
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
          runnerId: ref.runnerId,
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
            runnerId: ref.runnerId,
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
      if (syncsTitleAfterTurn(ref.runtimeKind))
        yield* afterFactCommit(workspace.syncTitleAfterTurn(ref));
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

  const write = (fact: SessionFact): Effect.Effect<void, HostError> => {
    switch (fact.kind) {
      case "session_activity":
        return recordActivity(fact.rootRef, fact.atMs);
      case "user_message_accepted":
        return recordAccepted(fact);
      case "turn_ended":
        return recordTurnEnd(fact);
    }
  };
  const apply = (fact: SessionFact) => write(fact).pipe(Effect.tapError(faultOf(sessionOf(fact))));

  const forRunner =
    ({
      connection,
      authorize,
      journal,
      delivery,
      sideChats,
      peers,
      committed,
    }: RunnerFactServices) =>
    (fact: SessionFact, cursor: number) =>
      withRunner(
        connection,
        Effect.gen(function* () {
          const ref = sessionOf(fact);
          yield* authorize(ref);
          if (!journal) return yield* apply(fact);

          const runnerId = connection.authority.runnerId;
          const fault = faultOf(ref);
          // Read runtime evidence before taking the writer. Recheck ownership inside the transaction.
          const acceptance =
            fact.kind === "user_message_accepted" && sideChats
              ? yield* sideChats
                  .prepareAcceptance(fact)
                  .pipe(
                    Effect.provideService(VerifyingJournalEvidence, true),
                    Effect.tapError(fault),
                  )
              : Effect.void;
          const changes = authorize(ref).pipe(
            Effect.andThen(acceptance),
            Effect.andThen(write(fact)),
          );
          const publications = yield* delivery
            .commitFact(fact, changes, (transaction) =>
              journal.commit(runnerId, cursor, transaction),
            )
            .pipe(Effect.tapError(fault));
          committed?.(fact);

          yield* peers.notify({ type: "cursor", runnerId });
          for (const publish of publications) yield* publish.pipe(Effect.catch(fault));
        }),
      );

  return { apply, forRunner };
};
export type SessionFactConsumer = ReturnType<typeof createSessionFactConsumer>;
