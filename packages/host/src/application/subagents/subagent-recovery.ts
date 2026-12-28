import type { AgentSessionLiveRef, RunnerWorkspaceRef } from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Effect } from "effect";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { type HostError, HostOperationError } from "../../effect/host-errors";
import type { AgentSessionTurnRecord } from "../../ports/agent-session-turn-store-port";
import { VerifyingJournalEvidence } from "../../ports/journal-store-port";
import type { SavedSubagent } from "../../ports/side-chat-store-port";
import { sessionLiveRef } from "../agent-sessions/agent-session-continuation-errors";
import type { ContinuedSession, ContinuedSessions } from "../runners/outage-recovery";
import { withHistoryTurnReads } from "../runtimes/session-history-turn-reads";
import type { SubagentEvents } from "./subagent-events";
import type { SubagentHistory } from "./subagent-history";
import { type Conversation, type Run, type SubagentRuns, runForInput } from "./subagent-runs";

/**
 * True when the result still waited for a busy parent as the server stopped. After a later turn or
 * a user stop of the parent, only the user can send that result again.
 */
const waitedForParent = (run: Run, lastTurn: AgentSessionTurnRecord | undefined): boolean =>
  run.historical === true &&
  run.view.delivery === "unknown" &&
  run.view.status !== "cancelled" &&
  lastTurn !== undefined &&
  lastTurn.end?.outcome !== "interrupted" &&
  Date.parse(lastTurn.startedAt) <= run.order!;

/** The end of the last turn, for a server that saved it but stopped before it read the result. */
const savedEnd = (
  { target }: Conversation,
  lastTurn: AgentSessionTurnRecord | undefined,
): ContinuedSession["savedEnd"] =>
  lastTurn?.end && {
    kind: "turn_ended",
    ref: sessionLiveRef(target),
    completedAtMs: Date.parse(lastTurn.end.completedAt),
    outcome: lastTurn.end.outcome,
    turn: {
      userMessageId: lastTurn.userMessageId,
      durationMs: lastTurn.end.durationMs ?? 0,
      finalMessageId: lastTurn.end.finalMessageId ?? null,
      interruption: null,
    },
  };

/**
 * Continues the runs that an earlier server left open. The agents of a remote runner work while no
 * server runs, and each parent must still get each result and question once.
 */
export function createSubagentRecovery(deps: {
  runs: SubagentRuns;
  events: SubagentEvents;
  history: SubagentHistory;
  awaitJournal: () => Effect.Effect<void, HostError>;
}) {
  const { runs, events, history } = deps;

  const continueChildren = (children: readonly SavedSubagent[], missed: ReadonlySet<string>) =>
    Effect.gen(function* () {
      const { parent, parentTurns } = yield* history.parentHistory(children[0]!.link.parent);
      const working: Run[] = [];
      const waiting: Run[] = [];
      const sessions: ContinuedSession[] = [];
      for (const saved of children) {
        const session = yield* history.restore(saved);
        const { child } = session;
        if (!child || session.stopping || session.stopped) continue;
        const open = runForInput(session);
        if (open?.historical) working.push(open);
        if (open)
          sessions.push({
            target: child.target,
            savedEnd: savedEnd(child, (yield* history.turnsFor(child.target)).at(-1)),
          });
        else if (missed.has(agentSessionRefKey(child.target)))
          sessions.push({ target: child.target });
        const ended = session.runs.filter((run) => waitedForParent(run, parentTurns.at(-1)));
        if (!ended.length) continue;
        yield* history.readReplies(session, saved.link);
        waiting.push(...ended.filter(({ outcome }) => outcome));
      }
      const continued = [...working, ...waiting.sort((a, b) => a.order! - b.order!)];
      if (continued.length) {
        const shown = yield* history.readHistory(parent.target);
        for (const run of continued) run.received = { result: false, questions: new Set() };
        events.readParent(parent.target, shown, parentTurns);
        for (const run of working) events.follow(run.session.child!.target, run);
        for (const run of waiting) if (!run.received!.result) runs.requeue(run);
      }
      return { continued, sessions };
    });

  const failed = (message: string, cause: Error) =>
    new HostOperationError({
      operation: "subagent.recover",
      message: `${message} ${cause.message}`,
      cause,
    });

  return {
    /**
     * Makes the open runs of a reconnected runner live. `missed` has the sessions with facts of the
     * outage. Returns the subagents whose missed changes the caller must read. The runs of a parent
     * whose saved data is not readable stay unconfirmed.
     */
    recover: (
      scope: RunnerWorkspaceRef,
      missed: readonly AgentSessionLiveRef[],
    ): Effect.Effect<ContinuedSessions> =>
      Effect.gen(function* () {
        // The snapshot can show the end of a turn before the server saved its fact.
        yield* deps.awaitJournal();
        const missedKeys = new Set(missed.map(agentSessionRefKey));
        const families = Map.groupBy(yield* history.unreported(scope, missed), ({ link }) =>
          handoffChatKey(link.parent),
        );
        const failures: HostOperationError[] = [];
        const results = yield* Effect.forEach(
          families.values(),
          (children) =>
            continueChildren(children, missedKeys).pipe(
              Effect.catch((cause) => {
                const titles = children.map(({ link }) => `'${link.title}'`).join(", ");
                failures.push(
                  failed(
                    `The server could not continue ${titles} after its restart. Open the subagent to check its result.`,
                    cause,
                  ),
                );
                return Effect.succeed({ continued: [], sessions: [] });
              }),
            ),
          { concurrency: "unbounded" },
        );
        // A subagent can be the parent of another one, so each run is live before one waits.
        for (const { continued } of results) for (const run of continued) runs.join(run);
        return { sessions: results.flatMap(({ sessions }) => sessions), failures };
      }).pipe(
        withHistoryTurnReads,
        Effect.provideService(VerifyingJournalEvidence, true),
        Effect.catch((cause) =>
          Effect.succeed({
            sessions: [],
            failures: [failed("The server could not read the subagents after its restart.", cause)],
          }),
        ),
      ),
  };
}
