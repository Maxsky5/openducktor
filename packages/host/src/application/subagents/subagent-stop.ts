import type {
  AgentSessionLiveRef,
  SubagentStop,
  SessionLaunchResult,
} from "@openducktor/contracts";
import { agentSessionRefKey, hasActiveSubagentDelivery } from "@openducktor/core";
import { Effect } from "effect";
import { createHostOperationWorkers } from "../../effect/host-operation-workers";
import {
  type HostError,
  HostOperationError,
  causeMessage,
  toHostOperationError,
} from "../../effect/host-errors";
import type { SubagentMessageDelivery } from "../agent-sessions/subagent-message-delivery";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service";
import { hasSessionWork } from "../agent-sessions/session-foreground-readiness";
import type { SubagentHistory } from "./subagent-history";
import {
  type Delegation,
  type SubagentRuns,
  invalidSubagent,
  isTerminal,
  latestRun,
} from "./subagent-runs";

export type StopWithValidation = (
  onValidated: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>,
) => Effect.Effect<void, HostError>;

export function createSubagentStop(deps: {
  runs: SubagentRuns;
  history: Pick<SubagentHistory, "get" | "hydrate">;
  messages: Pick<SubagentMessageDelivery, "cancelQueue">;
  live: Pick<AgentSessionLiveControlPort, "read" | "hasScheduledAutoResume">;
  stopNative: AgentSessionLiveControlPort["stopSession"];
  revokeStaleWorkStarts: () => Effect.Effect<void, HostError>;
  cancelled: (ref: AgentSessionLiveRef, messageId: string, runId: string) => void;
  /** A Stop can settle a finished subagent without a new run state. */
  settled: (session: Delegation) => void;
}) {
  const workers = createHostOperationWorkers();
  const stoppedParents = new Set<string>();
  const stoppingParents = new Set<string>();
  const { runs } = deps;
  const stopped = (ref: AgentSessionLiveRef) => stoppedParents.has(agentSessionRefKey(ref));
  const resumed = (ref: AgentSessionLiveRef) => {
    const key = agentSessionRefKey(ref);
    if (stoppingParents.has(key)) return;
    stoppedParents.delete(key);
    const session = runs.byRef(ref);
    if (session && !session.stopping) session.stopped = false;
  };
  const block = (ref: AgentSessionLiveRef) => {
    const key = agentSessionRefKey(ref);
    stoppingParents.add(key);
    stoppedParents.add(key);
  };
  const mark = (session: Delegation, suppress: boolean) => {
    session.stopping = true;
    if (session.child) block(session.child.target);
    if (suppress) {
      for (const run of session.runs) {
        if (hasActiveSubagentDelivery(run.view)) runs.markDelivery(run, "suppressed");
      }
    }
    const run = latestRun(session);
    if (!isTerminal(run.view)) {
      run.view = { ...run.view, status: "stopping" };
      runs.changed(run);
    }
  };
  const finish = (session: Delegation, failure?: string) => {
    const run = latestRun(session);
    const target = session.child?.target;
    session.stopping = false;
    session.stopped = true;
    if (target) stoppingParents.delete(agentSessionRefKey(target));
    if (isTerminal(run.view)) return deps.settled(session);
    if (failure) {
      run.view = {
        ...run.view,
        status: "unconfirmed",
        problem: {
          reason: failure,
          correction: "Open this session, check the runtime and stop it again.",
        },
      };
      runs.changed(run);
      runs.interruptWait(run);
      return;
    }
    if (target && run.lastMessageId) deps.cancelled(target, run.lastMessageId, run.view.runId);
    runs.finish(run, { status: "cancelled" });
  };
  const remainingWork = (target: AgentSessionLiveRef) =>
    Effect.gen(function* () {
      if (yield* deps.live.hasScheduledAutoResume(target))
        return "The runtime still has a scheduled resume.";
      const state = yield* deps.live.read(target);
      if (state.type !== "live") return;
      const live = state.session;
      if (live.statusUnavailableReason) return live.statusUnavailableReason;
      if (hasSessionWork(live)) return "The runtime still reports active work or pending input.";
    });
  const confirmStop = (target: AgentSessionLiveRef) =>
    Effect.match(remainingWork(target), {
      onFailure: (failure) => failure.message,
      onSuccess: (reason) => reason,
    });
  const stopFailure = (session: Delegation, reason: string) =>
    `${latestRun(session).view.title} (${session.id}): ${reason}`;
  const stopOne = (
    session: Delegation,
    settlement: Effect.Effect<SessionLaunchResult> | undefined,
    ownerCleanup: boolean,
  ) =>
    Effect.gen(function* () {
      const errors: string[] = [];
      let stoppedByLaunch = false;
      if (settlement) {
        const result = yield* settlement;
        stoppedByLaunch = result.status === "canceled";
        if (result.failure) errors.push(...result.failure.cleanupErrors);
      }
      if (session.stopUnowned && !errors.length) {
        const stopped = yield* Effect.result(session.stopUnowned());
        if (stopped._tag === "Failure") errors.push(stopped.failure.message);
        else delete session.stopUnowned;
      }
      const target = session.child?.target;
      if (target) {
        const cleared = yield* Effect.result(deps.messages.cancelQueue(target));
        if (cleared._tag === "Failure") errors.push(cleared.failure.message);
      }
      if (target && !ownerCleanup) {
        const run = latestRun(session);
        let needsStop = !stoppedByLaunch;
        // A foreground result does not end a background command or a scheduled resume.
        if (needsStop && (run.historical || isTerminal(run.view))) {
          const check = yield* Effect.result(remainingWork(target));
          needsStop = check._tag === "Failure" || !!check.success;
        }
        if (needsStop) {
          const result = yield* Effect.result(deps.stopNative(target));
          if (result._tag === "Failure") errors.push(result.failure.message);
        }
        if (needsStop || stoppedByLaunch) {
          const reason = yield* confirmStop(target);
          if (reason) errors.push(reason);
        }
      }
      return {
        session,
        failure: errors.length ? stopFailure(session, errors.join(" ")) : undefined,
      };
    });

  // Mark the whole tree synchronously before any stop can wait on a native operation.
  const markSubtree = (affected: Set<Delegation>) => {
    for (const session of affected) mark(session, stopped(session.parent.target));
    return affected;
  };
  const cancel = (affected: Set<Delegation>, ownerCleanup = false) =>
    Effect.gen(function* () {
      if (!affected.size) return [];
      const stops = Array.from(affected, (session) => {
        const { launch } = session;
        const settlement = launch?.cancelAndWait();
        if (ownerCleanup) launch?.releaseOwnerWait();
        return stopOne(session, settlement, ownerCleanup);
      });
      const revoked = yield* Effect.result(deps.revokeStaleWorkStarts());
      const results = yield* Effect.all(stops, { concurrency: "unbounded" });
      const revokeFailure = revoked._tag === "Failure" ? revoked.failure.message : undefined;
      const failures = results.flatMap(({ failure }) => (failure ? [failure] : []));
      if (revokeFailure) failures.push(revokeFailure);
      if (ownerCleanup) return failures;
      // The tree lists parents first. Settle leaves first so a cancelled result
      // never wakes a parent while work below that result is unconfirmed.
      const descendantFailures = new Map<Delegation, string>();
      for (const { session, failure } of results.reverse()) {
        const reason = failure ?? descendantFailures.get(session) ?? revokeFailure;
        if (reason) {
          const parent = runs.byRef(session.parent.target);
          if (parent) descendantFailures.set(parent, reason);
        }
        finish(session, reason);
      }
      return failures;
    });
  const subtree = (affected: Set<Delegation>) => cancel(markSubtree(affected));
  const stop = (input: SubagentStop) =>
    workers.run(
      Effect.gen(function* () {
        const session = yield* deps.history.get(input.workspaceId, input.subagentId);
        if (!session || session.parent.target.runnerId !== input.runnerId)
          return yield* invalidSubagent("The subagent is not in this checkout. Reopen its parent.");
        if (session.child) yield* deps.history.hydrate([session.child.target]);
        const failures = yield* subtree(runs.tree([session]));
        if (failures.length) return yield* invalidSubagent(failures.join("\n"));
      }),
    );
  const withDescendants = (
    target: AgentSessionLiveRef,
    stopRoot: StopWithValidation,
  ): Effect.Effect<void, HostError> =>
    workers.run(
      Effect.gen(function* () {
        // The link is visible before the first prompt settles. Its launch owns native cleanup.
        const linked = runs.byRef(target);
        if (linked?.launch)
          return yield* stop({
            runnerId: target.runnerId,
            workspaceId: target.workspaceId,
            subagentId: linked.id,
          });
        let root: AgentSessionLiveRef | undefined;
        let failures: string[] = [];
        const result = yield* Effect.result(
          stopRoot((ref) =>
            Effect.gen(function* () {
              root = ref;
              block(ref);
              yield* deps.history.hydrate([ref]);
              const session = runs.byRef(ref);
              if (session) mark(session, false);
              failures = yield* subtree(runs.descendants(ref));
              if (session) {
                const cleared = yield* Effect.result(deps.messages.cancelQueue(ref));
                if (cleared._tag === "Failure") failures.push(cleared.failure.message);
              }
            }),
          ),
        );
        if (root) {
          const session = runs.byRef(root);
          if (session) {
            const reason =
              result._tag === "Failure" ? result.failure.message : yield* confirmStop(root);
            const failure = reason && stopFailure(session, reason);
            finish(session, failure ?? failures[0]);
            if (failure && result._tag === "Success") failures.unshift(failure);
          }
          stoppingParents.delete(agentSessionRefKey(root));
        }
        if (!failures.length) {
          if (result._tag === "Failure") return yield* result.failure;
          return;
        }
        if (result._tag === "Failure") failures.unshift(result.failure.message);
        return yield* invalidSubagent(failures.join("\n"));
      }),
    );
  // Task and chat cleanup already hold the owner's locks and stop and release native members.
  const withOwnerCleanup = <A, E, R>(
    refs: AgentSessionLiveRef[],
    release: Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      yield* deps.history
        .hydrate(refs)
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "subagent.cleanup")));
      const keys = new Set(refs.map(agentSessionRefKey));
      const roots = [...runs.sessions.values()].filter(
        (session) =>
          keys.has(agentSessionRefKey(session.parent.target)) ||
          (session.child && keys.has(agentSessionRefKey(session.child.target))),
      );
      if (!roots.length) return yield* release;
      for (const ref of refs) block(ref);
      const affected = markSubtree(runs.tree(roots));
      return yield* cancel(affected, true).pipe(
        Effect.flatMap((errors): Effect.Effect<A, E | HostOperationError, R> =>
          errors.length
            ? Effect.fail(
                new HostOperationError({
                  operation: "subagent.cleanup",
                  message: errors.join("\n"),
                }),
              )
            : release,
        ),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            for (const key of keys) stoppingParents.delete(key);
            const reason = exit._tag === "Failure" ? causeMessage(exit.cause) : undefined;
            for (const session of affected) finish(session, reason);
          }),
        ),
      );
    });
  const forget = (keys: ReadonlySet<string>) => {
    for (const key of keys) stoppedParents.delete(key);
  };
  return {
    stopped,
    move: (from: string, to: string) => {
      if (stoppedParents.delete(from)) stoppedParents.add(to);
    },
    resumed,
    stop,
    withDescendants,
    withOwnerCleanup,
    forget,
    shutdown: workers.shutdown,
  };
}
