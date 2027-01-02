import {
  type AgentSessionLiveRef,
  type RoutineRef,
  type RoutineRunReason,
  type RoutineSettings,
  resolveRuntimeProfileId,
  RUNTIME_DESCRIPTORS_BY_KIND,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { displayTitle } from "../../domain/workspace-sessions/workspace-session-title";
import type { RoutineStorePort } from "../../ports/routine-store-port";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import type { RuntimeRegistryCallsPort } from "../../ports/runtime-registry-port";
import type { BlockingSession } from "../../ports/server-instance-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service.types";
import { chatSessionRef } from "../agent-sessions/live-session-ref";
import { hasSessionWork } from "../agent-sessions/session-foreground-readiness";
import { observeOnlineRunner } from "../runners/observe-online-runner";
import type { RoutineError } from "./routine-error";
import { harnessUnavailable, runnerUnavailable } from "../../domain/routines/routine-reasons";

/** The sessions that one overlap check reads at once. */
const READ_CONCURRENCY = 8;

export type RoutineActivityDependencies = {
  registry: RunnerRegistryPort;
  runtime: Pick<RuntimeRegistryCallsPort, "status">;
  store: Pick<RoutineStorePort, "listOpenSessions">;
  sessions: Pick<WorkspaceSessionStorePort, "get">;
  live: Pick<AgentSessionLiveControlPort, "read" | "hasScheduledAutoResume">;
  /** Tells if a subagent of the session works. */
  subagents: { hasWork(ref: AgentSessionLiveRef): boolean };
};

/** What a run waits for, and why it is missed when its limit passes before that. */
export type NotReady = { part: "runner" | "harness"; name: string; missed: RoutineRunReason };

/**
 * Tells what a run must wait for, or null when it can start. A runner that is offline or recovers
 * its sessions is not ready, nor a harness that starts. Every other problem fails the start, which
 * tells the user what to correct.
 */
export const readNotReady = (
  { registry, runtime }: Pick<RoutineActivityDependencies, "registry" | "runtime">,
  { runnerId, model }: Pick<RoutineSettings, "runnerId" | "model">,
): Effect.Effect<NotReady | null, RoutineError> =>
  Effect.gen(function* () {
    const runner = (yield* registry.list()).runners.find((row) => row.runnerId === runnerId);
    const name = runner?.displayName ?? runnerId;
    const offline: NotReady = { part: "runner", name, missed: runnerUnavailable(name) };
    if (runner?.status !== "online") return offline;
    const observed = yield* observeOnlineRunner(
      registry,
      { runnerId },
      runtime
        .status(resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId))
        .pipe(Effect.map((status) => ({ state: status?.state }))),
    );
    if (!observed) return offline;
    if (observed.state !== "starting" && observed.state !== "restarting") return null;
    const { label } = RUNTIME_DESCRIPTORS_BY_KIND[model.runtimeKind];
    return { part: "harness", name: label, missed: harnessUnavailable(label) };
  });

/** Finds a session of an earlier run that still works or waits on this host. */
export const findBlockingSession = (
  deps: RoutineActivityDependencies,
  ref: RoutineRef,
): Effect.Effect<BlockingSession | null, RoutineError> =>
  Effect.gen(function* () {
    const { workspaceId } = ref;
    const runs = yield* deps.store.listOpenSessions(ref);
    const blocking = yield* Effect.forEach(
      runs,
      ({ sessionId }) =>
        Effect.gen(function* () {
          const session = yield* deps.sessions.get({ workspaceId, sessionId });
          const live = chatSessionRef(workspaceId, session);
          if (!live) return null;
          // The session of an offline runner does not block. Otherwise a lost computer would stop
          // a Routine that the user moved to another runner.
          const works =
            deps.subagents.hasWork(live) ||
            (yield* observeOnlineRunner(
              deps.registry,
              { runnerId: live.runnerId, workspaceId },
              Effect.gen(function* () {
                const observed = yield* deps.live.read(live);
                if (observed.type === "live" && hasSessionWork(observed.session)) return true;
                return yield* deps.live.hasScheduledAutoResume(live);
              }),
            ));
          return works ? { sessionId, title: displayTitle(session) } : null;
        }),
      { concurrency: READ_CONCURRENCY },
    );
    return blocking.find((session) => session !== null) ?? null;
  });
