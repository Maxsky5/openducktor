import type { AgentSessionLiveRef, RunnerWorkspaceRef } from "@openducktor/contracts";
import {
  RUNNER_MODEL_SELECTION_CAPABILITY,
  RUNNER_SUBAGENTS_CAPABILITY,
  type RunnerOperationEvent,
  type RunnerOperationInput,
  type RunnerOperationName,
  type RunnerOperationResult,
} from "@openducktor/contracts/runner-link";
import type { AgentWorkStartOptions } from "@openducktor/core";
import { Effect } from "effect";
import { toJsonMcpPlan } from "../../../application/agent-assets/session-mcp-launch-plan";
import type { AgentSessionLiveControlPort } from "../../../application/agent-sessions/agent-session-live-state-service";
import type {
  AgentSessionLiveMcpLaunchOptions,
  AgentSessionRolePolicyOption,
} from "../../../application/agent-sessions/agent-session-live-state-service.types";
import { CurrentPreparationRuntime } from "../../../application/agent-sessions/session-startup-progress";
import { runnerRolePolicy } from "../../../application/agent-sessions/session-role-policies";
import { HOST_ERRORS, type HostError } from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import { runnerCaller } from "../link-caller";
import type { LiveCall, LiveCallCallbacks, WorkStartGuardRelay } from "./work-start-guard-relay";

// Only these fields of a ref cross the link, so a caller can pass a wider input as a ref.
const refOf = (ref: AgentSessionLiveRef): AgentSessionLiveRef => ({
  runnerId: ref.runnerId,
  workspaceId: ref.workspaceId,
  runtimeKind: ref.runtimeKind,
  workingDirectory: ref.workingDirectory,
  externalSessionId: ref.externalSessionId,
  runtimeProfileId: ref.runtimeProfileId,
});

const scopeOf = (scope: RunnerWorkspaceRef): RunnerWorkspaceRef => ({
  runnerId: scope.runnerId,
  workspaceId: scope.workspaceId,
});

/** The input of a control without its work start closures, which stay on the server. */
const withoutClosures = <Input extends AgentWorkStartOptions>({
  workStartGuard: _workStartGuard,
  onWorkIssued: _onWorkIssued,
  onWorkAccepted: _onWorkAccepted,
  ...input
}: Input) => input;

/** The MCP fields of the input of a launch control. */
type LaunchMcpFields = Pick<
  RunnerOperationInput<"live.startSession">["input"],
  "mcpPlan" | "preLaunchMcpNotices"
>;

/** The options of the input of a start, fork, or resume. */
type LaunchControlInput = AgentWorkStartOptions &
  AgentSessionLiveMcpLaunchOptions &
  AgentSessionRolePolicyOption;

/**
 * The input of a launch control, with its MCP plan and notices as the JSON that crosses the link.
 * The role policy goes beside the input.
 */
const launchInputOf = <Input extends LaunchControlInput>(input: Input) => {
  const {
    mcpPlan,
    preLaunchMcpNotices,
    rolePolicy: _rolePolicy,
    sideChat: _sideChat,
    ...rest
  } = withoutClosures(input);
  const launch: LaunchMcpFields = {
    ...(mcpPlan !== undefined && { mcpPlan: toJsonMcpPlan(mcpPlan) }),
    ...(preLaunchMcpNotices !== undefined && { preLaunchMcpNotices }),
  };
  return { ...rest, ...launch };
};

const guardOf = (input: AgentWorkStartOptions) => {
  const guard = input.workStartGuard;
  return guard ? () => guard.assertCurrent() : undefined;
};

/**
 * The live state of the runner for the server. Each method calls the `live.*` operation of the
 * runner. Work start closures stay on the server in `relay`, and native progress returns as
 * operation events before the result.
 */
export const createRemoteAgentSessionLive = (
  runner: RunnerPort,
  relay: WorkStartGuardRelay,
  capabilities: Effect.Effect<ReadonlySet<string>, HostError>,
): AgentSessionLiveControlPort & {
  /**
   * Revokes on the runner the work start checks that fail now. The Stop command calls it after it
   * cancels the controls and launches of the session, before it waits for the controls that run
   * now, so a control that still runs on the runner starts no new work. A stop of this port only
   * stops the runtime session.
   */
  revokeStaleWorkStarts: WorkStartGuardRelay["revokeStale"];
} => {
  const call = runnerCaller(runner, HOST_ERRORS);
  const launchRequestOf =
    <Input extends LaunchControlInput>(input: Input, features: ReadonlySet<string>) =>
    (link: LiveCall) => ({
      input: launchInputOf(input),
      sideChat: input.sideChat,
      workStart: { guardId: link.guard(guardOf(input)) },
      rolePolicy: input.rolePolicy
        ? runnerRolePolicy(input.rolePolicy, features.has(RUNNER_SUBAGENTS_CAPABILITY))
        : null,
      events: link.events,
    });
  /** Calls a live operation with the callbacks and the startup of the caller. */
  const liveCall = <Name extends RunnerOperationName>(
    name: Name,
    callbacks: Omit<LiveCallCallbacks, "startup">,
    input: (link: LiveCall) => RunnerOperationInput<Name>,
  ): Effect.Effect<RunnerOperationResult<Name>, HostError> =>
    Effect.gen(function* () {
      const startup = yield* CurrentPreparationRuntime;
      return yield* relay.run({ ...callbacks, startup }, (link) =>
        call(
          name,
          input(link),
          // SAFETY: each live operation that takes `events` sends `liveOperationEventSchema`.
          link.onEvent as ((event: RunnerOperationEvent<Name>) => void) | undefined,
        ),
      );
    });
  const workStartCallbacks = (input: AgentWorkStartOptions) => ({
    onWorkIssued: input.onWorkIssued,
    onWorkAccepted: input.onWorkAccepted,
  });
  const done = Effect.asVoid;
  return {
    attach: (input) => call("live.attach", { scope: scopeOf(input) }),
    list: (input) => call("live.list", { scope: scopeOf(input) }),
    read: (input) => liveCall("live.read", {}, ({ events }) => ({ ref: refOf(input), events })),
    loadContext: (input) => call("live.loadContext", { input }),
    sideChatFork: (input) => call("live.sideChatFork", { input }),
    loadSessionDiff: (input) => call("live.loadSessionDiff", { input }),
    readStartedRoots: (scope) => call("live.readStartedRoots", { scope: scopeOf(scope) }),
    hasScheduledAutoResume: (ref) =>
      call("live.readScheduledAutoResume", { ref: refOf(ref) }).pipe(
        Effect.map(({ scheduled }) => scheduled),
      ),
    resolveSessionProfileId: (ref) =>
      call("live.resolveSessionProfileId", {
        ref: {
          runnerId: ref.runnerId,
          workspaceId: ref.workspaceId,
          runtimeKind: ref.runtimeKind,
          externalSessionId: ref.externalSessionId,
          workingDirectory: ref.workingDirectory,
        },
      }),
    finalizeStartupPreparation: (ref, expectedRuntimeId) =>
      liveCall("live.finalizeStartupPreparation", {}, ({ events }) => ({
        ref: refOf(ref),
        expectedRuntimeId: expectedRuntimeId ?? null,
        events,
      })),
    publishOperation: (envelope) => call("live.publishOperation", { envelope }).pipe(done),
    retainOperation: (observation) => call("live.retainOperation", { observation }).pipe(done),
    publishTaskSessionRecords: (ref, records) =>
      liveCall("live.sessionRecordsUpdate", {}, ({ events }) => ({
        ref: refOf(ref),
        records,
        events,
      })).pipe(done),
    reportLaunchFailure: (ref, message) =>
      liveCall("live.reportLaunchFailure", {}, ({ events }) => ({
        ref: refOf(ref),
        message,
        events,
      })),
    holdWorkflowLaunch: (ref, held) =>
      call("live.holdWorkflowLaunch", { ref: refOf(ref), held }).pipe(done),
    refresh: (input) => call("live.refresh", { scope: scopeOf(input) }).pipe(done),
    updateSessionTitle: (input) =>
      liveCall("live.updateSessionTitle", {}, ({ events }) => ({ input, events })),
    startSession: (input) =>
      Effect.flatMap(capabilities, (features) =>
        liveCall("live.startSession", workStartCallbacks(input), launchRequestOf(input, features)),
      ),
    forkSession: (input) =>
      Effect.flatMap(capabilities, (features) =>
        liveCall("live.forkSession", workStartCallbacks(input), launchRequestOf(input, features)),
      ),
    resumeSession: (input) =>
      Effect.flatMap(capabilities, (features) =>
        liveCall("live.resumeSession", workStartCallbacks(input), launchRequestOf(input, features)),
      ),
    continueInterruptedTurn: (input) =>
      liveCall("live.continueInterruptedTurn", workStartCallbacks(input), (link) => ({
        input: launchInputOf(input),
        workStart: { guardId: link.guard(guardOf(input)) },
        events: link.events,
      })),
    sendUserMessage: (input, options) =>
      liveCall(
        "live.sendUserMessage",
        { ...workStartCallbacks(input), onSent: options?.onSent },
        (link) => ({
          input: withoutClosures(input),
          workStart: { guardId: link.guard(guardOf(input)) },
          send: { guardId: link.guard(options?.assertCurrent) },
          events: link.events,
        }),
      ),
    controlGoal: (input, options) =>
      liveCall(
        "live.controlGoal",
        { ...workStartCallbacks(input), onSent: options?.onSent },
        (link) => ({
          input: withoutClosures(input),
          workStart: { guardId: link.guard(guardOf(input)) },
          send: { guardId: link.guard(options?.assertCurrent) },
          events: link.events,
        }),
      ),
    updateSessionModel: (input, mode) =>
      Effect.flatMap(capabilities, (features) =>
        liveCall("live.updateSessionModel", workStartCallbacks(input), (link) => ({
          input: withoutClosures(input),
          ...(mode === "restore" &&
            features.has(RUNNER_MODEL_SELECTION_CAPABILITY) && {
              restoreSavedModel: true as const,
            }),
          workStart: { guardId: link.guard(guardOf(input)) },
          events: link.events,
        })),
      ).pipe(done),
    stopSession: (ref) =>
      liveCall("live.stopSession", {}, ({ events }) => ({ ref: refOf(ref), events })).pipe(done),
    releaseSession: (ref) =>
      liveCall("live.releaseSession", {}, ({ events }) => ({ ref: refOf(ref), events })).pipe(done),
    stopBackgroundTask: (input) =>
      liveCall("live.stopBackgroundTask", {}, ({ events }) => ({ input, events })).pipe(done),
    replyQuestion: (input) =>
      liveCall("live.replyQuestion", {}, ({ events }) => ({ input, events })).pipe(done),
    allowDeniedAction: (input) =>
      liveCall("live.allowDeniedAction", {}, ({ events }) => ({ input, events })).pipe(done),
    revokeStaleWorkStarts: relay.revokeStale,
  };
};
