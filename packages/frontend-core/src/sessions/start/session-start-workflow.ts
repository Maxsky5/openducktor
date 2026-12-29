import type {
  AgentSessionUserMessagePart,
  WorkflowLaunchDecision,
  WorkflowLaunchRequest,
  WorkflowLaunchResult,
} from "@openducktor/contracts";
import { sessionLaunchFailureMessage, type AgentUserMessagePart } from "@openducktor/core";
import type {
  AgentMessageSendOptions,
  AgentMessageSendReceipt,
  AgentSessionIdentity,
} from "../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../types/session-slices";
import { toAgentSessionIdentity } from "../../lib/agent-session-identity";
import { isPullRequestLaunch } from "@openducktor/workflows";
import type { ResolvedSessionStartDecision, SessionStartFlowRequest } from "./session-start-types";
import type { HostClient } from "@openducktor/host-client";
export type { SessionStartBeforeAction, SessionStartPostAction } from "./session-start-types";

export type SendAgentMessage = AgentOperationsContextValue["sendAgentMessage"];

export type SessionStartWorkflowResult = AgentSessionIdentity & {
  postStartActionError: Error | null;
  /**
   * Sends the unsent first instruction again and returns the send receipt. It does nothing and
   * returns null while a send runs or after a send. An `uncertain` receipt also ends the retries,
   * because the host can have the message.
   */
  retryPostStartMessage?: () => Promise<AgentMessageSendReceipt | null>;
  postStartMessageReceipt?: Extract<AgentMessageSendReceipt, { outcome: "accepted" | "queued" }>;
};

export type WorkflowLaunchClient = Pick<HostClient, "agentSessionWorkflowLaunch">;

type StartSessionWorkflowArgs = {
  runnerId: string;
  request: SessionStartFlowRequest;
  decision: ResolvedSessionStartDecision;
  workspaceId: string;
  client: WorkflowLaunchClient;
  sendAgentMessage: SendAgentMessage;
};

/** The host completes the launch even if the browser leaves or changes its selection. */
export const startSessionWorkflow = async ({
  runnerId,
  request,
  decision,
  workspaceId,
  client,
  sendAgentMessage,
}: StartSessionWorkflowArgs): Promise<SessionStartWorkflowResult> => {
  request.assertBeforeLaunch?.();
  const launch: WorkflowLaunchRequest = {
    runnerId,
    workspaceId,
    taskId: request.taskId,
    policy: {
      kind: "manual",
      actionId: request.launchActionId,
      decision: toWorkflowLaunchDecision(request, decision),
    },
    instruction: { kind: "none" },
  };
  // Any pull request role can run the core pull request launch, so it names the source role.
  if (isPullRequestLaunch(request.launchActionId)) launch.policy.role = request.role;
  if (request.postStartAction === "send_message")
    launch.instruction = {
      kind: "message",
      parts: request.parts ?? [{ kind: "text", text: request.message ?? "" }],
    };
  if (request.postStartAction === "kickoff") {
    launch.instruction = { kind: "kickoff" };
    if (decision.kickoffPrompt !== undefined) launch.instruction.text = decision.kickoffPrompt;
    if (request.humanFeedback) launch.instruction.feedback = request.humanFeedback;
  }
  if (decision.targetBranch) launch.targetBranch = decision.targetBranch;
  if (decision.goalObjective !== undefined) launch.goal = { objective: decision.goalObjective };
  if (request.beforeStartAction) launch.beforeStartAction = request.beforeStartAction;
  const outcome = await client.agentSessionWorkflowLaunch(launch);
  if (!outcome.session) throw new WorkflowLaunchFailure(outcome);
  const session = toAgentSessionIdentity(outcome.session);
  const result: SessionStartWorkflowResult = {
    ...session,
    postStartActionError:
      outcome.status === "completed" ? null : new WorkflowLaunchFailure(outcome),
  };
  if (outcome.acceptedMessage)
    result.postStartMessageReceipt = {
      outcome: "accepted",
      recipient: session,
      acceptedMessage: outcome.acceptedMessage,
      postAcceptanceFailure: result.postStartActionError?.message ?? null,
    };
  else if (
    outcome.status === "completed" &&
    outcome.startupProgress?.instruction?.state === "queued"
  )
    result.postStartMessageReceipt = { outcome: "queued", recipient: session };
  const unsentInstruction = outcome.unsentInstruction
    ? toAgentUserMessageParts(outcome.unsentInstruction)
    : null;
  if (unsentInstruction) {
    let sent = false;
    let pending = false;
    result.retryPostStartMessage = async () => {
      if (pending || sent) return null;
      pending = true;
      try {
        const options: AgentMessageSendOptions = {};
        const { assertBeforeLaunch, assertCanSubmit } = request;
        if (assertBeforeLaunch || assertCanSubmit)
          options.assertCanSubmit = (recipient) => {
            assertBeforeLaunch?.();
            assertCanSubmit?.(recipient);
          };
        if (request.postStartAction === "kickoff") options.preserveTextWhitespace = true;
        const receipt = await sendAgentMessage(session, unsentInstruction, options);
        sent = receipt !== null;
        return receipt;
      } finally {
        pending = false;
      }
    };
  }
  return result;
};

export const toAgentUserMessageParts = (
  parts: AgentSessionUserMessagePart[],
): AgentUserMessagePart[] =>
  // SAFETY: Parsed host results never hold an explicit undefined field, which is the only
  // difference between the contract parts and the core parts.
  parts as AgentUserMessagePart[];

/** The launch names its source session without the runner, because the host picks the runner. */
const toLaunchSourceSession = ({
  externalSessionId,
  runtimeKind,
  workingDirectory,
}: AgentSessionIdentity) => ({ externalSessionId, runtimeKind, workingDirectory });

const toWorkflowLaunchDecision = (
  request: SessionStartFlowRequest,
  decision: ResolvedSessionStartDecision,
): WorkflowLaunchDecision => {
  if (decision.startMode === "reuse") {
    const reuse: Extract<WorkflowLaunchDecision, { startMode: "reuse" }> = {
      startMode: "reuse",
      sourceSession: toLaunchSourceSession(decision.sourceSession),
    };
    if (decision.speed !== undefined) reuse.speed = decision.speed;
    return reuse;
  }
  const { runtimeKind } = decision.selectedModel;
  if (!runtimeKind) throw new Error("Session start requires a selected runtime and model.");
  const selectedModel = { ...decision.selectedModel, runtimeKind };
  if (decision.startMode === "fork") {
    const fork: Extract<WorkflowLaunchDecision, { startMode: "fork" }> = {
      startMode: "fork",
      sourceSession: toLaunchSourceSession(decision.sourceSession),
      selectedModel,
    };
    if (decision.mcpServerOverrides !== undefined) {
      fork.mcpServerOverrides = decision.mcpServerOverrides;
    }
    return fork;
  }
  const fresh: Extract<WorkflowLaunchDecision, { startMode: "fresh" }> = {
    startMode: "fresh",
    selectedModel,
  };
  if (request.targetWorkingDirectory) fresh.targetWorkingDirectory = request.targetWorkingDirectory;
  if (decision.mcpServerOverrides !== undefined) {
    fresh.mcpServerOverrides = decision.mcpServerOverrides;
  }
  return fresh;
};

export class WorkflowLaunchFailure extends Error {
  constructor(readonly outcome: WorkflowLaunchResult) {
    super(workflowLaunchFailureMessage(outcome));
    this.name = "WorkflowLaunchFailure";
  }
}

const workflowLaunchFailureMessage = (outcome: WorkflowLaunchResult): string => {
  if (outcome.failure) return sessionLaunchFailureMessage(outcome.failure);
  if (outcome.skipReason !== undefined) return outcome.skipReason;
  if (outcome.status === "canceled") return "Workflow launch was canceled.";
  return "Workflow launch returned no saved session.";
};

/** The session notice of a failure that the host showed in the session and notified. */
export const hostLaunchNoticeId = (cause: Error): string | undefined =>
  cause instanceof WorkflowLaunchFailure ? cause.outcome.failure?.noticeId : undefined;
