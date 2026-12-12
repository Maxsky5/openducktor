import { liveSessionRefKey, toLiveSessionRef } from "./live-session-ref";
import { runnerWorkspaceScopeOf } from "../../application/agent-sessions/runner-workspace-scope";
import type { AgentTextGenerationPort } from "../../ports/agent-text-generation-port";
import type { OpencodeSessionRuntimeConnection } from "@openducktor/adapters-opencode-sdk";
import type { AgentJsonGenerationInput } from "@openducktor/contracts";
import {
  type AcceptedAgentInput,
  type AgentSessionLiveRef,
  type RunnerWorkspaceRef,
  type RuntimeSessionScope,
  type AgentSessionUserMessagePart,
  acceptedAgentInputSchema,
  agentSessionTranscriptEventSchema,
} from "@openducktor/contracts";
import {
  type AgentSessionSummary,
  type AgentSessionTitleUpdateResult,
  type AgentUserMessagePart,
  GOAL_COMMAND_ACCEPTED,
} from "@openducktor/core";
import { Effect } from "effect";
import {
  toAgentSessionControlLaunchSummary,
  toStartedSessionRoot,
} from "../../application/agent-sessions/agent-session-control-summary";
import { commitTitleUpdate } from "../../application/agent-sessions/agent-session-title-update";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import { parseAdapterOutput as parseOutput } from "../../effect/zod-output";
import { toAgentSessionResumeError } from "../../ports/agent-session-resume-error";
import {
  AgentSessionMessageAcceptedError,
  toAgentSessionSendError,
} from "../../ports/agent-session-send-error";
import type {
  AgentSessionControlAdapterPort,
  AgentSessionControlLaunchSummary,
  AgentSessionLiveAdapterMutation,
  AgentSessionTitleUpdateOutcome,
} from "../../ports/agent-session-live-adapter-port";
import type { OpenCodeRuntimeInstance } from "./opencode-live-session-normalization";
import type { createOpenCodeLiveSessionState } from "./opencode-live-session-state";
import { createSerialGate } from "../../effect/serial-gate";
import { withForkedSessionCleanup } from "./forked-session-cleanup";

type OpenCodeLiveSessionState = ReturnType<typeof createOpenCodeLiveSessionState>;

type SerializeRuntime = <Success>(
  effect: Effect.Effect<Success, HostError>,
) => Effect.Effect<Success, HostError>;

type CommitMutation = <Value>(
  operation: string,
  mutation: () => AgentSessionLiveAdapterMutation<Value>,
) => Effect.Effect<Value, HostError>;

type CreateOpenCodeSessionControlAdapterInput = {
  readonly runtime: OpenCodeRuntimeInstance;
  readonly connection: OpencodeSessionRuntimeConnection;
  readonly state: OpenCodeLiveSessionState;
  readonly serializeRuntime: SerializeRuntime;
  readonly commit: CommitMutation;
  /** Ends the one-time Workflow designer approvals of a stopped or released session. */
  readonly endDesignerApprovals: (ref: AgentSessionLiveRef) => void;
};

const toOpenCodeUserMessagePart = (part: AgentSessionUserMessagePart): AgentUserMessagePart => {
  if (part.kind !== "attachment") return part;
  const { attachment } = part;
  const converted: Extract<AgentUserMessagePart, { kind: "attachment" }>["attachment"] = {
    id: attachment.id,
    path: attachment.path,
    name: attachment.name,
    kind: attachment.kind,
  };
  if (attachment.mime !== undefined) {
    converted.mime = attachment.mime;
  }
  return {
    kind: "attachment",
    attachment: converted,
  };
};

type OpenCodeSessionControls = AgentSessionControlAdapterPort & {
  readonly textGeneration: AgentTextGenerationPort;
};

export const createOpenCodeSessionControlAdapter = ({
  runtime,
  connection,
  state,
  serializeRuntime,
  commit,
  endDesignerApprovals,
}: CreateOpenCodeSessionControlAdapterInput): OpenCodeSessionControls => {
  const sendGate = createSerialGate();

  const runSummary = (
    operation: string,
    scope: RunnerWorkspaceRef,
    run: () => Promise<AgentSessionSummary>,
    sessionScope?: RuntimeSessionScope,
  ): Effect.Effect<AgentSessionControlLaunchSummary, HostError> =>
    serializeRuntime(
      Effect.tryPromise({
        try: run,
        catch: (cause) =>
          toHostOperationError(cause, operation, {
            runtimeId: runtime.runtimeId,
          }),
      }).pipe(
        Effect.flatMap((summary) =>
          commit(`${operation}.commit`, () => ({
            value: summary,
            admittedRoot: sessionScope
              ? toStartedSessionRoot(
                  { runnerId: scope.runnerId, workspaceId: scope.workspaceId, sessionScope },
                  summary,
                )
              : undefined,
            changes: state.applyControlSummary(scope, summary),
          })),
        ),
        Effect.flatMap((summary) =>
          toAgentSessionControlLaunchSummary(summary, scope.runnerId, operation),
        ),
      ),
    );

  const runTitleUpdate = (
    operation: string,
    ref: AgentSessionLiveRef,
    run: () => Promise<AgentSessionTitleUpdateResult>,
  ): Effect.Effect<AgentSessionTitleUpdateOutcome, HostError> =>
    serializeRuntime(
      Effect.tryPromise({
        try: run,
        catch: (cause) =>
          toHostOperationError(cause, operation, {
            runtimeId: runtime.runtimeId,
          }),
      }).pipe(
        Effect.flatMap((result) =>
          commitTitleUpdate(
            result,
            (summary) =>
              commit(`${operation}.commit`, () => ({
                value: summary,
                changes: state.applyControlSummary(runnerWorkspaceScopeOf(ref), summary, {
                  keepActivity: true,
                }),
              })),
            (failure) =>
              commit(`${operation}.report-projection-failure`, () => ({
                value: undefined,
                changes: [
                  {
                    type: "fault",
                    runnerId: ref.runnerId,
                    workspaceId: ref.workspaceId,
                    ref,
                    operation,
                    message: failure.message,
                  },
                ],
              })),
          ),
        ),
      ),
    );

  const goalRequest = (
    input: Parameters<AgentSessionControlAdapterPort["controlGoal"]>[0],
    assertCurrent: (() => void) | undefined,
  ): Parameters<typeof connection.controlGoal>[0] => {
    const request: Parameters<typeof connection.controlGoal>[0] = {
      ...toLiveSessionRef(input),
      runtimeKind: "opencode",
      runtimePolicy: { kind: "opencode" },
      sessionScope: input.sessionScope,
      command: input.command,
      workStartGuard: assertCurrent ? { assertCurrent } : input.workStartGuard,
      onWorkIssued: input.onWorkIssued,
      onWorkAccepted: input.onWorkAccepted,
    };
    if (input.systemPrompt) request.systemPrompt = input.systemPrompt;
    return request;
  };

  const controls: OpenCodeSessionControls = {
    textGeneration: {
      generate: (input) =>
        Effect.tryPromise({
          try: (signal) => connection.generateText(input, signal),
          catch: (cause) => toHostOperationError(cause, "opencode-live-session.generate-text"),
        }),
      generateJson: <Answer>(input: AgentJsonGenerationInput<Answer>) =>
        Effect.tryPromise({
          try: (signal) => connection.generateJson(input, signal),
          catch: (cause) => toHostOperationError(cause, "opencode-live-session.generate-json"),
        }),
    },
    startSession: (input) => {
      const request: Parameters<typeof connection.startSession>[0] = {
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: "opencode",
        runtimePolicy: { kind: "opencode" },
        workingDirectory: input.workingDirectory,
        sessionScope: input.sessionScope,
        workStartGuard: input.workStartGuard,
        onWorkIssued: input.onWorkIssued,
        onWorkAccepted: input.onWorkAccepted,
        systemPrompt: input.systemPrompt,
      };
      if (input.model) {
        request.model = input.model;
      }
      if (input.mcpPlan) {
        request.mcpPlan = input.mcpPlan;
      }
      return runSummary(
        "opencode-live-session.start-session",
        runnerWorkspaceScopeOf(input),
        () => connection.startSession(request),
        input.sessionScope,
      );
    },
    resumeSession: (input) => {
      const request: Parameters<typeof connection.resumeSession>[0] = {
        ...toLiveSessionRef(input),
        runtimeKind: "opencode",
        runtimePolicy: { kind: "opencode" },
        sessionScope: input.sessionScope,
        workStartGuard: input.workStartGuard,
        onWorkIssued: input.onWorkIssued,
        onWorkAccepted: input.onWorkAccepted,
      };
      if (input.model) {
        request.model = input.model;
      }
      if (input.systemPrompt) {
        request.systemPrompt = input.systemPrompt;
      }
      if (input.mcpPlan) {
        request.mcpPlan = input.mcpPlan;
      }
      return runSummary("opencode-live-session.resume-session", runnerWorkspaceScopeOf(input), () =>
        connection.resumeSession(request),
      );
    },
    continueInterruptedTurn: (input) => {
      const sessionRef = toLiveSessionRef(input);
      const request: Parameters<typeof connection.continueInterruptedTurn>[0] = {
        ...sessionRef,
        runtimeKind: "opencode",
        runtimePolicy: { kind: "opencode" },
        sessionScope: input.sessionScope,
        workStartGuard: input.workStartGuard,
        onWorkIssued: input.onWorkIssued,
        onWorkAccepted: input.onWorkAccepted,
      };
      if (input.model) {
        request.model = input.model;
      }
      if (input.systemPrompt) {
        request.systemPrompt = input.systemPrompt;
      }
      if (input.mcpPlan) {
        request.mcpPlan = input.mcpPlan;
      }
      return sendGate
        .run(
          liveSessionRefKey(sessionRef),
          runSummary(
            "opencode-live-session.continue-interrupted-turn",
            runnerWorkspaceScopeOf(input),
            () => connection.continueInterruptedTurn(request),
          ),
        )
        .pipe(
          Effect.mapError((cause) =>
            toAgentSessionResumeError(
              cause,
              sessionRef,
              "opencode-live-session.continue-interrupted-turn",
            ),
          ),
        );
    },
    forkSession: (input) => {
      const request: Parameters<typeof connection.forkSession>[0] = {
        ...(input.activeForkMessageId && { activeForkMessageId: input.activeForkMessageId }),
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: "opencode",
        runtimePolicy: { kind: "opencode" },
        workingDirectory: input.workingDirectory,
        sessionScope: input.sessionScope,
        workStartGuard: input.workStartGuard,
        onWorkIssued: input.onWorkIssued,
        onWorkAccepted: input.onWorkAccepted,
        systemPrompt: input.systemPrompt,
        parentExternalSessionId: input.parentExternalSessionId,
      };
      if (input.runtimeHistoryAnchor) {
        request.runtimeHistoryAnchor = input.runtimeHistoryAnchor;
      }
      if (input.sourceWorkingDirectory !== undefined) {
        request.sourceWorkingDirectory = input.sourceWorkingDirectory;
      }
      if (input.forkPoint !== undefined) {
        request.forkPoint = input.forkPoint;
      }
      if (input.model) {
        request.model = input.model;
      }
      if (input.mcpPlan) {
        request.mcpPlan = input.mcpPlan;
      }
      return withForkedSessionCleanup(input, controls, (capture) =>
        runSummary(
          "opencode-live-session.fork-session",
          runnerWorkspaceScopeOf(input),
          () => connection.forkSession(request).then(capture),
          input.sessionScope,
        ),
      );
    },
    sendUserMessage: (input, options) => {
      const sessionRef = toLiveSessionRef(input);
      const request: Parameters<typeof connection.sendUserMessage>[0] = {
        ...sessionRef,
        runtimeKind: "opencode",
        runtimePolicy: { kind: "opencode" },
        sessionScope: input.sessionScope,
        parts: input.parts.map(toOpenCodeUserMessagePart),
        delivery: input.delivery,
        handoff: input.handoff,
      };
      if (input.systemPrompt) {
        request.systemPrompt = input.systemPrompt;
      }
      if (input.submissionId) {
        request.submissionId = input.submissionId;
      }
      if (options?.assertCurrent) request.workStartGuard = { assertCurrent: options.assertCurrent };
      return sendGate.run(
        liveSessionRefKey(sessionRef),
        Effect.tryPromise({
          try: () => connection.sendUserMessage(request, options),
          catch: (cause) =>
            toAgentSessionSendError(cause) ??
            toHostOperationError(cause, "opencode-live-session.send-user-message", {
              runtimeId: runtime.runtimeId,
              externalSessionId: input.externalSessionId,
            }),
        }).pipe(
          Effect.flatMap((event) =>
            parseOutput(
              acceptedAgentInputSchema,
              event,
              "opencode-live-session.normalize-user-message",
            ),
          ),
          Effect.flatMap((value): Effect.Effect<AcceptedAgentInput, HostError> =>
            value.type === "command_accepted"
              ? Effect.succeed(value)
              : serializeRuntime(
                  commit("opencode-live-session.commit-user-message", () => {
                    const event = agentSessionTranscriptEventSchema.parse({
                      ...value,
                      sessionRef,
                    });
                    return {
                      value,
                      changes: [{ type: "transcript_event", event }],
                    };
                  }),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new AgentSessionMessageAcceptedError(
                        { sessionRef, acceptedMessage: value, stage: "live_update" },
                        cause,
                      ),
                  ),
                ),
          ),
        ),
      );
    },
    controlGoal: (input, options) => {
      const sessionRef = toLiveSessionRef(input);
      return sendGate.run(
        liveSessionRefKey(sessionRef),
        Effect.tryPromise({
          try: () =>
            connection.controlGoal(goalRequest(input, options?.assertCurrent), {
              onSent: options?.onSent,
            }),
          catch: (cause) =>
            toAgentSessionSendError(cause) ??
            toHostOperationError(cause, "opencode-live-session.control-goal", {
              runtimeId: runtime.runtimeId,
              externalSessionId: input.externalSessionId,
            }),
        }).pipe(Effect.as<AcceptedAgentInput>(GOAL_COMMAND_ACCEPTED)),
      );
    },
    updateSessionModel: (input) =>
      serializeRuntime(
        Effect.tryPromise({
          try: () => connection.updateSessionModel(input),
          catch: (cause) =>
            toHostOperationError(cause, "opencode-live-session.update-session-model", {
              runtimeId: runtime.runtimeId,
              externalSessionId: input.externalSessionId,
            }),
        }).pipe(
          Effect.flatMap(() =>
            commit("opencode-live-session.commit-model-update", () => ({
              value: undefined,
              changes: [],
            })),
          ),
        ),
      ),
    updateSessionTitle: (input) =>
      runTitleUpdate("opencode-live-session.update-session-title", toLiveSessionRef(input), () =>
        connection.updateSessionTitle({ ...toLiveSessionRef(input), title: input.title }),
      ),
    stopSession: (input) =>
      Effect.tryPromise({
        try: () => connection.stopSession(input),
        catch: (cause) =>
          toHostOperationError(cause, "opencode-live-session.stop-session", {
            runtimeId: runtime.runtimeId,
            externalSessionId: input.externalSessionId,
          }),
      }).pipe(
        Effect.tap(() => Effect.sync(() => endDesignerApprovals(input))),
        Effect.flatMap(() =>
          serializeRuntime(
            commit("opencode-live-session.commit-stop-session", () => ({
              value: undefined,
              changes: [],
            })),
          ),
        ),
      ),
    stopBackgroundTask: (input) =>
      Effect.tryPromise({
        try: () => connection.stopBackgroundTask(input),
        catch: (cause) =>
          toHostOperationError(cause, "opencode-live-session.stop-background-task", {
            runtimeId: runtime.runtimeId,
            externalSessionId: input.externalSessionId,
            taskId: input.taskId,
          }),
      }),
    releaseSession: (input) =>
      Effect.tryPromise({
        try: () => connection.releaseSession(input),
        catch: (cause) =>
          toHostOperationError(cause, "opencode-live-session.release-session", {
            runtimeId: runtime.runtimeId,
            externalSessionId: input.externalSessionId,
          }),
      }).pipe(
        Effect.tap(() => Effect.sync(() => endDesignerApprovals(input))),
        Effect.flatMap(() =>
          serializeRuntime(
            commit("opencode-live-session.commit-release-session", () => ({
              value: undefined,
              changes: state.removeSession(input),
            })),
          ),
        ),
      ),
  };
  return controls;
};
