import {
  type AgentMessageTarget,
  type AgentSessionLiveRef,
  RUNTIME_HOST_TRAITS_BY_KIND,
} from "@openducktor/contracts";
import { Cause, Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { AgentMessageDeliveryDependencies } from "../agent-sessions/agent-message-delivery-service";
import type { AgentSessionLiveFaultLogger } from "../agent-sessions/agent-session-live-envelope";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service";
import { hasSessionWork } from "../agent-sessions/session-foreground-readiness";
import {
  type Delegation,
  type Run,
  type SubagentRuns,
  isTerminal,
  latestRun,
} from "./subagent-runs";

/**
 * Ends the process of a subagent after its parent read the result. The next message, or a client
 * that opens the session, reattaches it. A change of one of the facts starts the check. A run
 * releases its session once, so a session that the user opens again stays attached.
 */
export function createSubagentRelease(deps: {
  runs: SubagentRuns;
  live: Pick<AgentSessionLiveControlPort, "read" | "hasScheduledAutoResume">;
  hasWork: (ref: AgentSessionLiveRef) => boolean;
  hasQueuedMessages: (ref: AgentSessionLiveRef) => boolean;
  /** Runs between the messages, reattaches and stops of the session. */
  runSessionOperation: (
    target: AgentMessageTarget,
    work: Effect.Effect<void, HostError>,
  ) => Effect.Effect<void, HostError>;
  releaseSession: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
  reattachSession: (target: AgentMessageTarget) => Effect.Effect<unknown, HostError>;
  runBackground: AgentMessageDeliveryDependencies["runInBackground"];
  log: AgentSessionLiveFaultLogger;
}) {
  const released = new WeakSet<Run>();
  const checking = new Set<Delegation>();
  const changed = new Set<Delegation>();
  const isFinished = (session: Delegation) =>
    !!session.child &&
    !session.usedByUser &&
    !session.stopping &&
    !session.stopUnowned &&
    session.runs.every(
      ({ historical, view }) =>
        historical ||
        (isTerminal(view) && (view.delivery === "delivered" || view.delivery === "suppressed")),
    ) &&
    !deps.hasWork(session.child.target) &&
    !deps.hasQueuedMessages(session.child.target);

  const check = (session: Delegation | undefined): void => {
    if (!session?.child) return;
    const { target } = session.child;
    if (!RUNTIME_HOST_TRAITS_BY_KIND[target.runtimeKind].sessionOwnsProcess) return;
    const run = latestRun(session);
    // After a host restart, only the user attaches the session of an earlier run.
    if (run.historical || released.has(run) || !isFinished(session)) return;
    if (checking.has(session)) {
      changed.add(session);
      return;
    }
    checking.add(session);
    const releaseIfIdle = Effect.gen(function* () {
      if (yield* deps.live.hasScheduledAutoResume(target)) return;
      const state = yield* deps.live.read(target);
      if (
        state.type !== "live" ||
        state.session.statusUnavailableReason ||
        hasSessionWork(state.session) ||
        !isFinished(session) ||
        latestRun(session) !== run
      )
        return;
      released.add(run);
      yield* deps.releaseSession(target);
    });
    deps.runBackground(
      // An archive or a Stop can already have closed the session.
      deps.live.read(target).pipe(
        Effect.flatMap(({ type }) =>
          type === "live" ? deps.runSessionOperation(target, releaseIfIdle) : Effect.void,
        ),
        // The session keeps its result. A process that did not end reports its own fault.
        Effect.catch((failure) =>
          deps.log(`Cannot release the finished subagent ${session.id}: ${failure.message}`),
        ),
        // The host stop interrupts a waiting release and then stops the runtime itself.
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.failCause(cause),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            checking.delete(session);
            if (changed.delete(session)) check(session);
          }),
        ),
      ),
    );
  };
  return {
    check,
    /** A message or a result can arrive during or after the release. */
    reopen: (ref: AgentSessionLiveRef): Effect.Effect<void, HostError> =>
      Effect.gen(function* () {
        const session = deps.runs.byRef(ref);
        if (!session?.child || !released.has(latestRun(session))) return;
        if ((yield* deps.live.read(ref)).type === "missing")
          yield* deps.reattachSession(session.child.target);
      }),
  };
}
