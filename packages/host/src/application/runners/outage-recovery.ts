import type {
  AgentMessageTarget,
  AgentSessionHistoryMessage,
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentSessionLiveSnapshot,
  AgentSessionTranscriptEvent,
  AgentTurnOutcome,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { agentSessionRefKey, runnerWorkspaceKey } from "@openducktor/core";
import { Clock, Effect } from "effect";
import type { HostOperationError } from "../../effect/host-errors";
import { sessionLiveRef } from "../agent-sessions/agent-session-continuation-errors";
import { isReadyForTurn } from "../agent-sessions/session-foreground-readiness";

type TurnFact = Exclude<SessionFact, { kind: "session_activity" }>;

/** A session of an earlier server that a server service follows again. */
export type ContinuedSession = {
  readonly target: AgentMessageTarget;
  /** The saved end of its last turn, when no fact of this outage tells it. */
  readonly savedEnd?: Extract<TurnFact, { kind: "turn_ended" }> | undefined;
};

export type ContinuedSessions = {
  readonly sessions: readonly ContinuedSession[];
  /** Why some work of the earlier server cannot continue. */
  readonly failures: readonly HostOperationError[];
};

/** What the server did not see while the link of a runner was down, for one workspace. */
export type OutageRecovery = {
  readonly snapshot: Extract<AgentSessionLiveEnvelope, { type: "snapshot" }>;
  /** How the last turn that ended during the outage ended, by session. */
  readonly turnEnds: ReadonlyMap<string, AgentTurnOutcome>;
  /** The ID of the final message of each of these turns that has one. */
  readonly replyIds: ReadonlyMap<string, string>;
  /** The missed live changes in their order, with the messages of the awaited sessions only. */
  readonly changes: readonly AgentSessionLiveEnvelope[];
};

const READ_SESSION = "Read the session to see what it did before you send more work.";

/**
 * Rebuilds the live changes that a link outage hid from the server. A runner sends no live event
 * of an outage again. The replayed facts tell which messages the runtimes accepted and which turns
 * ended, the native history has their texts, and the recovery snapshot has the state of each
 * session. The services that follow live sessions read these changes as they read a live change.
 */
export const createOutageRecovery = (deps: {
  /** The sessions whose turn or message a server service waits for. Only these read history. */
  awaitedTargets(scope: RunnerWorkspaceRef): readonly AgentMessageTarget[];
  /**
   * Follows the open work of an earlier server again. `missed` has the sessions with facts of the
   * outage. It waits until each fact before the call is committed.
   */
  continueSessions(
    scope: RunnerWorkspaceRef,
    missed: readonly AgentSessionLiveRef[],
  ): Effect.Effect<ContinuedSessions>;
  readHistory(target: AgentMessageTarget): Effect.Effect<AgentSessionHistoryMessage[], Error>;
}) => {
  // A link can fail again after the commit of a fact and before the snapshot of its workspace, so
  // the facts outlive their link.
  const missed = new Map<string, TurnFact[]>();
  /** The workspaces whose earlier work this server continues. Later work is in its memory. */
  const continued = new Set<string>();

  const missedEvents = (
    target: AgentMessageTarget,
    facts: readonly TurnFact[],
    session: AgentSessionLiveSnapshot | undefined,
  ) =>
    Effect.gen(function* () {
      const ref = sessionLiveRef(target);
      const changes: AgentSessionLiveEnvelope[] = [];
      const add = (event: AgentSessionTranscriptEvent) =>
        changes.push({ type: "transcript_event", event });
      const eventAt = (at: number) => ({
        sessionRef: ref,
        externalSessionId: ref.externalSessionId,
        timestamp: new Date(at).toISOString(),
      });
      const endUnconfirmed = (at: number, reason: string) => {
        add({ ...eventAt(at), type: "session_error", message: `${reason} ${READ_SESSION}` });
        add({ ...eventAt(at), type: "session_idle", turnOutcome: "failed" });
      };
      const history = facts.length ? yield* Effect.result(deps.readHistory(target)) : null;
      const messages = new Map(
        history?._tag === "Success"
          ? history.success.map((message) => [message.messageId, message])
          : [],
      );
      for (const fact of facts) {
        if (fact.kind === "user_message_accepted") {
          const message = messages.get(fact.userMessageId);
          if (message?.role !== "user" || message.state === "pending") continue;
          add({
            ...eventAt(fact.startedAtMs),
            type: "user_message",
            messageId: message.messageId,
            message: message.text,
            parts: message.displayParts,
            state: message.state,
            ...(fact.model && { model: fact.model }),
            ...(fact.submissionId && { submissionId: fact.submissionId }),
          });
          continue;
        }
        const replyId = fact.turn?.finalMessageId;
        const reply = replyId ? messages.get(replyId) : undefined;
        if (replyId && reply?.role !== "assistant") {
          const cause = history?._tag === "Failure" ? ` ${history.failure.message}` : "";
          endUnconfirmed(
            fact.completedAtMs,
            `The turn ended while its runner was disconnected, but its reply is not readable.${cause}`,
          );
          continue;
        }
        if (reply?.role === "assistant")
          add({
            ...eventAt(Date.parse(reply.timestamp)),
            type: "assistant_message",
            messageId: reply.messageId,
            message: reply.text,
            ...(reply.reportedModelId && { reportedModelId: reply.reportedModelId }),
            ...(reply.questionRequest && { questionRequest: reply.questionRequest }),
          });
        add({
          ...eventAt(fact.completedAtMs),
          type: "session_idle",
          turnOutcome: fact.outcome,
        });
      }
      // A runtime that stopped with its runner saves no turn end.
      if (session && isReadyForTurn(session) && !facts.some((fact) => fact.kind === "turn_ended"))
        endUnconfirmed(
          yield* Clock.currentTimeMillis,
          "The turn ended while its runner was disconnected, and no saved turn confirms its result.",
        );
      if (!session) changes.push({ type: "session_removed", ref });
      return changes;
    });

  /** The recovery of one link. Each workspace recovers once, from its first snapshot. */
  const forLink = (
    isCurrent: () => boolean,
    reportFailure: (failure: HostOperationError) => Effect.Effect<void>,
  ) => {
    const recovered = new Set<string>();
    return {
      /** Keeps a committed fact until its workspace recovers. Later facts also have live events. */
      committed: (fact: SessionFact) => {
        if (fact.kind === "session_activity") return;
        const key = runnerWorkspaceKey(fact.ref);
        if (recovered.has(key)) return;
        const facts = missed.get(key);
        if (facts) facts.push(fact);
        else missed.set(key, [fact]);
      },
      /** The missed changes of a workspace, or null for a snapshot of a link that has none. */
      recover: (snapshot: OutageRecovery["snapshot"]): Effect.Effect<OutageRecovery | null> =>
        Effect.gen(function* () {
          const key = runnerWorkspaceKey(snapshot);
          if (recovered.has(key)) return null;
          const earlier = continued.has(key)
            ? null
            : yield* deps.continueSessions(
                snapshot,
                (missed.get(key) ?? []).map(({ ref }) => ref),
              );
          const savedEnds = new Map(
            earlier?.sessions.map(({ target, savedEnd }) => [agentSessionRefKey(target), savedEnd]),
          );
          const facts = Map.groupBy(missed.get(key) ?? [], ({ ref }) => agentSessionRefKey(ref));
          const sessions = new Map(
            snapshot.sessions.map((session) => [agentSessionRefKey(session.ref), session]),
          );
          const awaited = new Map(
            [
              ...deps.awaitedTargets(snapshot),
              ...(earlier?.sessions.map(({ target }) => target) ?? []),
            ].map((target) => [agentSessionRefKey(target), target]),
          );
          const changes = yield* Effect.forEach(
            awaited,
            ([session, target]) => {
              const savedEnd = savedEnds.get(session);
              return missedEvents(
                target,
                facts.get(session) ?? (savedEnd ? [savedEnd] : []),
                sessions.get(session),
              );
            },
            { concurrency: "unbounded" },
          );
          // The history of a lost link is no evidence. The next link recovers this workspace.
          if (!isCurrent()) return null;
          recovered.add(key);
          continued.add(key);
          missed.delete(key);
          for (const failure of earlier?.failures ?? []) yield* reportFailure(failure);
          const turnEnds = new Map<string, AgentTurnOutcome>();
          const replyIds = new Map<string, string>();
          for (const [session, items] of facts) {
            const end = items.findLast((fact) => fact.kind === "turn_ended");
            if (!end) continue;
            turnEnds.set(session, end.outcome);
            if (end.turn?.finalMessageId) replyIds.set(session, end.turn.finalMessageId);
          }
          return {
            snapshot,
            turnEnds,
            replyIds,
            changes: [
              ...changes.flat(),
              ...snapshot.sessions.map((session) => ({ type: "session_upsert" as const, session })),
            ],
          };
        }),
    };
  };
  return { forLink };
};
