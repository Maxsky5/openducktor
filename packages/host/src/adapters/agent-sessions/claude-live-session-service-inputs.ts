import type {
  AgentSessionControlContinueInterruptedTurnInput,
  AgentSessionMcpStartOptions,
} from "../../ports/agent-session-live-adapter-port";
import type {
  AgentSessionBackgroundTaskStopInput,
  AgentSessionControlForkInput,
  AgentSessionControlSendInput,
  AgentSessionControlStartInput,
  AgentSessionLiveLoadContextInput,
  AgentSessionLiveReplyApprovalInput,
  AgentSessionLiveReplyQuestionInput,
  RuntimeKind,
} from "@openducktor/contracts";
import type {
  AgentRuntimePolicyBinding,
  AgentWorkStartOptions,
  ForkAgentSessionInput,
  LoadAgentSessionHistoryInput,
  ReplyApprovalInput,
  ReplyQuestionInput,
  ResumeAgentSessionInput,
  SendAgentUserMessageInput,
  StartAgentSessionInput,
} from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { toAgentUserMessagePart } from "./agent-user-message-part";
import type { ClaudeSessionStore } from "../claude/claude-agent-sdk-types";

type ClaudeRuntimePolicyBinding = Extract<
  AgentRuntimePolicyBinding,
  { readonly runtimeKind: "claude" }
>;

const CLAUDE_RUNTIME_POLICY_BINDING = {
  runtimeKind: "claude",
  runtimePolicy: { kind: "claude" },
} as const satisfies ClaudeRuntimePolicyBinding;

export const requireClaudePolicy = (
  runtimeKind: RuntimeKind,
  operation: string,
): Effect.Effect<
  void,
  HostValidationError<{
    readonly operation: string;
    readonly runtimeKind: Exclude<RuntimeKind, "claude">;
  }>
> => {
  if (runtimeKind !== "claude") {
    return Effect.fail(
      new HostValidationError<{
        readonly operation: string;
        readonly runtimeKind: Exclude<RuntimeKind, "claude">;
      }>({
        field: "runtimeKind",
        message: `Claude live-session control '${operation}' requires a Claude runtime.`,
        details: { operation, runtimeKind },
      }),
    );
  }
  return Effect.void;
};

/** Stops one background task of a Claude session tree through the session store. */
export const stopClaudeBackgroundTask =
  (sessionStore: Pick<ClaudeSessionStore, "stopBackgroundTask">) =>
  (input: AgentSessionBackgroundTaskStopInput) =>
    requireClaudePolicy(input.runtimeKind, "stop-background-task").pipe(
      Effect.andThen(sessionStore.stopBackgroundTask(input)),
    );

export const toClaudeLoadContextInput = (
  input: AgentSessionLiveLoadContextInput,
): LoadAgentSessionHistoryInput => {
  const result: LoadAgentSessionHistoryInput = {
    runnerId: input.runnerId,
    workspaceId: input.workspaceId,
    workingDirectory: input.workingDirectory,
    externalSessionId: input.externalSessionId,
    ...CLAUDE_RUNTIME_POLICY_BINDING,
  };
  if (input.sessionScope !== undefined) {
    result.sessionScope = input.sessionScope;
  }
  if (input.handoffModelId) result.contextDetail = "summary";
  return result;
};

export const toClaudeReplyApprovalInput = (
  input: AgentSessionLiveReplyApprovalInput,
): ReplyApprovalInput => {
  const result: ReplyApprovalInput = {
    runnerId: input.runnerId,
    workspaceId: input.workspaceId,
    workingDirectory: input.workingDirectory,
    externalSessionId: input.externalSessionId,
    requestId: input.requestId,
    outcome: input.outcome,
    ...CLAUDE_RUNTIME_POLICY_BINDING,
  };
  if (input.message !== undefined) {
    result.message = input.message;
  }
  return result;
};

export const toClaudeReplyQuestionInput = (
  input: AgentSessionLiveReplyQuestionInput,
): ReplyQuestionInput => ({
  runnerId: input.runnerId,
  workspaceId: input.workspaceId,
  workingDirectory: input.workingDirectory,
  externalSessionId: input.externalSessionId,
  requestId: input.requestId,
  answers: input.answers,
  ...CLAUDE_RUNTIME_POLICY_BINDING,
});

/** The guard and the callbacks of a control that can start native work. */
export const workStartOptionsOf = (input: AgentWorkStartOptions): AgentWorkStartOptions => ({
  workStartGuard: input.workStartGuard,
  onWorkIssued: input.onWorkIssued,
  onWorkAccepted: input.onWorkAccepted,
});

export const toClaudeStartInput = (
  input: AgentSessionControlStartInput & AgentSessionMcpStartOptions,
): StartAgentSessionInput => {
  const result: StartAgentSessionInput = {
    runnerId: input.runnerId,
    workspaceId: input.workspaceId,
    workingDirectory: input.workingDirectory,
    sessionScope: input.sessionScope,
    systemPrompt: input.systemPrompt,
    ...CLAUDE_RUNTIME_POLICY_BINDING,
  };
  if (input.model !== undefined) {
    result.model = input.model;
  }
  if (input.mcpPlan !== undefined) {
    result.mcpPlan = input.mcpPlan;
  }
  return result;
};

export const toClaudeResumeInput = (
  input: AgentSessionControlContinueInterruptedTurnInput & AgentSessionMcpStartOptions,
): ResumeAgentSessionInput => {
  const result: ResumeAgentSessionInput = {
    runnerId: input.runnerId,
    workspaceId: input.workspaceId,
    workingDirectory: input.workingDirectory,
    externalSessionId: input.externalSessionId,
    sessionScope: input.sessionScope,
    ...CLAUDE_RUNTIME_POLICY_BINDING,
  };
  if (input.model !== undefined) {
    result.model = input.model;
  }
  if (input.systemPrompt !== undefined) {
    result.systemPrompt = input.systemPrompt;
  }
  if (input.mcpPlan !== undefined) {
    result.mcpPlan = input.mcpPlan;
  }
  return result;
};

export const toClaudeForkInput = (
  input: AgentSessionControlForkInput & AgentSessionMcpStartOptions,
): ForkAgentSessionInput => {
  const result: ForkAgentSessionInput = {
    runnerId: input.runnerId,
    workspaceId: input.workspaceId,
    workingDirectory: input.workingDirectory,
    sessionScope: input.sessionScope,
    systemPrompt: input.systemPrompt,
    parentExternalSessionId: input.parentExternalSessionId,
    ...CLAUDE_RUNTIME_POLICY_BINDING,
  };
  if (input.model !== undefined) {
    result.model = input.model;
  }
  if (input.runtimeHistoryAnchor !== undefined) {
    result.runtimeHistoryAnchor = input.runtimeHistoryAnchor;
  }
  if (input.sourceWorkingDirectory !== undefined) {
    result.sourceWorkingDirectory = input.sourceWorkingDirectory;
  }
  if (input.forkPoint !== undefined) {
    result.forkPoint = input.forkPoint;
  }
  if (input.mcpPlan !== undefined) {
    result.mcpPlan = input.mcpPlan;
  }
  return result;
};

export const toClaudeSendInput = (
  input: AgentSessionControlSendInput & { notice?: true },
): SendAgentUserMessageInput => {
  const result: SendAgentUserMessageInput = {
    runnerId: input.runnerId,
    workspaceId: input.workspaceId,
    workingDirectory: input.workingDirectory,
    externalSessionId: input.externalSessionId,
    sessionScope: input.sessionScope,
    parts: input.parts.map(toAgentUserMessagePart),
    ...(input.notice && { notice: true }),
    delivery: input.delivery,
    handoff: input.handoff,
    ...CLAUDE_RUNTIME_POLICY_BINDING,
  };
  if (input.systemPrompt !== undefined) {
    result.systemPrompt = input.systemPrompt;
  }
  if (input.submissionId !== undefined) {
    result.submissionId = input.submissionId;
  }
  return result;
};
