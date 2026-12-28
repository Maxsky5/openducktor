import { createSerialGate } from "../../../effect/serial-gate";
import type {
  LIVE_OPERATIONS,
  LiveOperationEvent,
  LiveOperationEventType,
} from "@openducktor/contracts/runner-link";
import type { AgentSessionControlSummary } from "@openducktor/contracts";
import type {
  AgentWorkStartOptions,
  RuntimeSessionScope,
  WorkflowRolePolicy,
} from "@openducktor/core";
import { Effect } from "effect";
import type {
  ActivationInput,
  SubagentActivations,
} from "../../../application/subagents/subagent-activation";
import type { RunnerSessionRolePolicies } from "../../../application/agent-sessions/session-role-policies";
import type { HostError } from "../../../effect/host-errors";
import type { AgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service";
import type { SessionProfileIdLookup } from "../../../application/agent-sessions/session-profile-resolver";
import type { OperationHandlers } from "../runner-link-operations";
import type { AgentSessionSendOptions } from "../../../ports/agent-session-live-adapter-port";
import type { NodeRunnerRuntimes } from "./runtime-operation-handlers";
import type { NodeRunnerSessionAutomation } from "./session-automation-operation-handlers";
import type { NodeRunnerRuntimeHost } from "./runtime-host-operation-handlers";
import type { NodeRunnerSessionAdapters } from "./session-tool-operation-handlers";
import {
  runLiveCall,
  type RunnerLiveCallbacks,
  type RunnerWorkStartGuards,
} from "./live-work-starts";

/** The live sessions of the runner, with their automation and runtimes. */
export type NodeRunnerLiveDeps = NodeRunnerSessionAutomation &
  NodeRunnerRuntimes &
  NodeRunnerSessionAdapters & {
    live: AgentSessionLiveStateService;
    resolveSessionProfileId: SessionProfileIdLookup;
    /** The lifecycle, the settings changes, and the model work of the shared runtimes. */
    runtimeHost: NodeRunnerRuntimeHost;
  };

type LiveRequest = { events: ReadonlyArray<LiveOperationEventType> };
type EmitLiveEvent = ((event: LiveOperationEvent) => void) | undefined;

const workStartOf = (
  assertCurrent: (() => void) | undefined,
  callbacks: RunnerLiveCallbacks,
): AgentWorkStartOptions => ({
  workStartGuard: assertCurrent ? { assertCurrent } : undefined,
  onWorkIssued: callbacks.onWorkIssued,
  onWorkAccepted: callbacks.onWorkAccepted,
});

const sendOptionsOf = (
  assertCurrent: (() => void) | undefined,
  onSent: (() => void) | undefined,
): AgentSessionSendOptions => (onSent ? { assertCurrent, onSent } : { assertCurrent });

/**
 * Runs the `live.*` operations of the server with the live sessions of the runner. A start, fork,
 * or resume binds the role policy of the server to its workflow session.
 */
export const createLiveOperationHandlers = (
  {
    live,
    autoResume,
    resolveSessionProfileId,
  }: Pick<NodeRunnerLiveDeps, "live" | "autoResume" | "resolveSessionProfileId">,
  guards: RunnerWorkStartGuards,
  rolePolicies: Pick<RunnerSessionRolePolicies, "bind">,
  activations: SubagentActivations,
): OperationHandlers<typeof LIVE_OPERATIONS> => {
  const childStarts = createSerialGate();
  /** `readStartedRoots` waits for a side chat start, so it never misses its session. */
  const start = (
    request: { input: { workspaceId: string }; sideChat?: object | undefined },
    work: Effect.Effect<AgentSessionControlSummary, HostError>,
  ) =>
    request.sideChat
      ? childStarts.run(request.input.workspaceId, Effect.uninterruptible(work))
      : work;
  const withRolePolicy = (
    sessionScope: RuntimeSessionScope,
    externalSessionId: string | null,
    policy: WorkflowRolePolicy | null,
    control: () => Effect.Effect<AgentSessionControlSummary, HostError>,
  ): Effect.Effect<AgentSessionControlSummary, HostError> => {
    // The server sends a role policy only for a workflow session.
    if (policy === null || sessionScope.kind !== "workflow") return control();
    const { workspaceId, taskId, role, subagent } = sessionScope;
    // The control starts after the bind, so the runtime adapter reads the policy.
    return rolePolicies.bind(
      { workspaceId, taskId, role, externalSessionId, subagent },
      policy,
      Effect.suspend(control),
    );
  };
  /**
   * Runs a control with the work start checks of the server. The checks open when the request
   * arrives, so a later revoke finds them.
   */
  const guarded = <A, E>(
    request: LiveRequest,
    emit: EmitLiveEvent,
    guardIds: ReadonlyArray<string | null>,
    run: (
      checks: ReadonlyArray<(() => void) | undefined>,
      callbacks: RunnerLiveCallbacks,
    ) => Effect.Effect<A, E>,
  ) => {
    const opened = guardIds.map((guardId) => guards.open(guardId));
    return runLiveCall(emit, request, (callbacks) =>
      run(
        opened.map((check) => check.assertCurrent),
        callbacks,
      ),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          for (const check of opened) check.close();
        }),
      ),
    );
  };
  /**
   * Runs a start, fork, or resume with its work start check and the role policy of the server.
   * `externalSessionId` is the session that the role policy binds to, when the server knows it.
   */
  const launchCall = <Input extends ActivationInput>(
    {
      input,
      workStart,
      rolePolicy,
      ...request
    }: LiveRequest & {
      input: Input;
      workStart: { guardId: string | null };
      rolePolicy: WorkflowRolePolicy | null;
    },
    emit: EmitLiveEvent,
    externalSessionId: string | null,
    control: (
      input: Input & AgentWorkStartOptions,
    ) => Effect.Effect<AgentSessionControlSummary, HostError>,
  ) =>
    guarded(request, emit, [workStart.guardId], ([check], callbacks) =>
      activations.activate(input, externalSessionId, rolePolicy, (activated, policy) =>
        withRolePolicy(activated.sessionScope, externalSessionId, policy, () =>
          control({ ...activated, ...workStartOf(check, callbacks) }),
        ),
      ),
    );
  return {
    "live.attach": ({ scope }) => live.attach(scope),
    "live.list": ({ scope }) => live.list(scope),
    "live.read": ({ ref, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () => live.read(ref)),
    "live.loadContext": ({ input }) => live.loadContext(input),
    "live.sideChatFork": ({ input }) => live.sideChatFork(input),
    "live.loadSessionDiff": ({ input }) => live.loadSessionDiff(input),
    "live.readStartedRoots": ({ scope }) =>
      childStarts.run(
        scope.workspaceId,
        Effect.sync(() => live.readStartedRoots(scope)),
      ),
    "live.readScheduledAutoResume": ({ ref }) =>
      Effect.sync(() => ({ scheduled: autoResume.hasScheduled(ref) })),
    "live.resolveSessionProfileId": ({ ref }) => resolveSessionProfileId(ref),
    "live.finalizeStartupPreparation": ({ ref, expectedRuntimeId, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () =>
        live.finalizeStartupPreparation(ref, expectedRuntimeId ?? undefined),
      ),
    "live.publishOperation": ({ envelope }) => live.publishOperation(envelope),
    "live.retainOperation": ({ observation }) => live.retainOperation(observation),
    "live.sessionRecordsUpdate": ({ ref, records, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () => live.publishTaskSessionRecords(ref, records)),
    "live.reportLaunchFailure": ({ ref, message, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () => live.reportLaunchFailure(ref, message)),
    "live.holdWorkflowLaunch": ({ ref, held }) => live.holdWorkflowLaunch(ref, held),
    "live.refresh": ({ scope }) => live.refresh(scope),
    "live.updateSessionTitle": ({ input, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () => live.updateSessionTitle(input)),
    "live.startSession": (request, _signal, emit) =>
      start(
        request,
        launchCall(request, emit, null, (input) =>
          live.startSession({ ...input, sideChat: request.sideChat }),
        ),
      ),
    "live.forkSession": (request, _signal, emit) =>
      start(
        request,
        launchCall(request, emit, null, (input) =>
          live.forkSession({ ...input, sideChat: request.sideChat }),
        ),
      ),
    "live.resumeSession": (request, _signal, emit) =>
      launchCall(request, emit, request.input.externalSessionId, (input) =>
        live.resumeSession(input),
      ),
    "live.continueInterruptedTurn": ({ input, workStart, ...request }, _signal, emit) =>
      guarded(request, emit, [workStart.guardId], ([check], callbacks) =>
        activations.activate(input, input.externalSessionId, null, (activated) =>
          live.continueInterruptedTurn({ ...activated, ...workStartOf(check, callbacks) }),
        ),
      ),
    "live.sendUserMessage": ({ input, workStart, send, ...request }, _signal, emit) =>
      guarded(request, emit, [workStart.guardId, send.guardId], ([check, sendCheck], callbacks) => {
        const bound = activations.scopeFor(input);
        return live.sendUserMessage(
          {
            ...bound,
            ...workStartOf(check, callbacks),
            ...((input.notice || bound.sessionScope.subagent) && {
              resolvedQuestionRequestIds: [],
            }),
          },
          sendOptionsOf(sendCheck, callbacks.onSent),
        );
      }),
    "live.controlGoal": ({ input, workStart, send, ...request }, _signal, emit) =>
      guarded(request, emit, [workStart.guardId, send.guardId], ([check, sendCheck], callbacks) =>
        live.controlGoal(
          { ...activations.scopeFor(input), ...workStartOf(check, callbacks) },
          sendOptionsOf(sendCheck, callbacks.onSent),
        ),
      ),
    "live.updateSessionModel": (
      { input, workStart, restoreSavedModel, ...request },
      _signal,
      emit,
    ) =>
      guarded(request, emit, [workStart.guardId], ([check], callbacks) =>
        live.updateSessionModel(
          {
            ...activations.scopeFor(input),
            ...workStartOf(check, callbacks),
          },
          restoreSavedModel ? "restore" : undefined,
        ),
      ),
    "live.stopSession": ({ ref, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () => live.stopSession(ref)),
    "live.releaseSession": ({ ref, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () => live.releaseSession(ref)),
    "live.stopBackgroundTask": ({ input, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () => live.stopBackgroundTask(input)),
    "live.replyQuestion": ({ input, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () => live.replyQuestion(input)),
    "live.allowDeniedAction": ({ input, ...request }, _signal, emit) =>
      runLiveCall(emit, request, () => live.allowDeniedAction(input)),
    "live.revokeWorkStarts": ({ guards: revoked }) => Effect.sync(() => guards.revoke(revoked)),
  };
};
