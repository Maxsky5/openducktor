import { VerifyingJournalEvidence } from "../../../ports/journal-store-port";
import { Effect } from "effect";
import type { SessionFactConsumerDependencies } from "../../../application/agent-sessions/session-fact-consumer";
import { HOST_ERRORS, type HostError, type HostOperationError } from "../../../effect/host-errors";
import type { AgentSessionTurnStorePort } from "../../../ports/agent-session-turn-store-port";
import type { RunnerPort } from "../../../ports/runner-port";
import { runnerCaller } from "../link-caller";

/** Completes when the server applied the journal facts of the runner up to a cursor. */
type AwaitJournalApplied = (cursor: number) => Effect.Effect<void, HostOperationError>;

/**
 * The runner parts of the session facts for the server: the fault reports of the fact consumer,
 * the turn reads that see every journaled turn, and the journal drain of the host shutdown.
 */
export const createRemoteSessionFacts = (
  runner: Pick<RunnerPort, "invoke">,
  awaitJournalApplied: AwaitJournalApplied,
) => {
  const invoke = runnerCaller(runner, HOST_ERRORS);
  /** Waits until the server applied every fact that the runner journaled before this call. */
  const awaitJournal = (): Effect.Effect<void, HostError> =>
    invoke("journal.readCursor", {}).pipe(
      Effect.flatMap(({ cursor }) => awaitJournalApplied(cursor)),
    );
  const consumer: Pick<SessionFactConsumerDependencies, "reportPersistenceFault"> = {
    reportPersistenceFault: (ref, message) =>
      invoke("sessionFacts.reportPersistenceFault", { ref, message }).pipe(Effect.asVoid),
  };
  return {
    consumer,
    awaitJournal,
    /** History reads see the turns that ended before the read. */
    withJournalTurnReads: <Store extends Pick<AgentSessionTurnStorePort, "listTurns">>(
      store: Store,
    ): Store => ({
      ...store,
      listTurns: (session) =>
        Effect.flatMap(VerifyingJournalEvidence, (checking) =>
          checking
            ? store.listTurns(session)
            : awaitJournal().pipe(Effect.andThen(store.listTurns(session))),
        ),
    }),
    /**
     * Seals the journal of the runner after its runtimes stopped, and waits until the server
     * applied the last fact. The in-memory link is FIFO, so every frame arrives before the result.
     */
    drainJournal: (): Effect.Effect<void, HostError> =>
      invoke("journal.seal", {}).pipe(
        Effect.flatMap(({ lastCursor }) => awaitJournalApplied(lastCursor)),
      ),
  };
};
