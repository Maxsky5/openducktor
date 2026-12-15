import {
  type SessionSnoozeSet,
  type SessionSnoozeWake,
  sessionSnoozeSetSchema,
  sessionSnoozeWakeSchema,
} from "@openducktor/contracts";
import {
  type SubagentStop,
  type SubagentResultResend,
  subagentStopSchema,
  subagentResultResendSchema,
  type SideChatStart,
  type SideChatDiscardUnused,
  type SideChatUpdateTitle,
  type WorkspaceRef,
  sideChatStartSchema,
  sideChatDiscardUnusedSchema,
  sideChatUpdateTitleSchema,
  workspaceRefSchema,
} from "@openducktor/contracts";
import { type WorkflowLaunchRequest, workflowLaunchRequestSchema } from "@openducktor/contracts";
import {
  type AgentGeneratedImageBatch,
  type AgentGeneratedImageBatchInput,
  type AgentGeneratedImageDescribeInput,
  agentGeneratedImageBatchSchema,
  agentGeneratedImageBatchInputSchema,
  agentGeneratedImageDescribeInputSchema,
} from "@openducktor/contracts";
import {
  type AgentGeneratedImageReadInput,
  type AgentGeneratedImageReadResult,
  agentGeneratedImageReadInputSchema,
} from "@openducktor/contracts";
import {
  type AgentMessageQueueManageInput,
  type AgentMessageQueueManageResult,
  type AgentMessageSubmitInput,
  type AgentMessageSubmitResult,
  agentMessageQueueManageInputSchema,
  agentMessageSubmitInputSchema,
  agentChatHandoffCheckSchema,
  agentChatHandoffSendSchema,
  type AgentChatHandoffCheckInput,
  type AgentChatHandoffSendInput,
} from "@openducktor/contracts";
import {
  type AgentRepositorySessionStartInput,
  type AgentSessionContextUsage,
  type AgentSessionControlForkInput,
  type AgentSessionControlReleaseInput,
  type AgentSessionResumeIntent,
  type AgentSessionControlStopInput,
  type AgentSessionBackgroundTaskStopInput,
  type AgentSessionUsageLimitAutoResumeCancelInput,
  type AgentSessionGoalControlInput,
  type AgentSessionStartupResult,
  type AgentSessionControlUpdateModelInput,
  type AgentSessionLiveListInput,
  type AgentSessionLiveLoadContextInput,
  type AgentSessionLiveLoadDiffInput,
  type AgentSessionLiveReadInput,
  type AgentSessionLiveReadResult,
  type AgentSessionLiveAttachInput,
  type AgentSessionLiveRefreshInput,
  type AgentSessionLiveAllowDeniedActionInput,
  type AgentSessionLiveReplyApprovalInput,
  type AgentSessionLiveReplyQuestionInput,
  type AgentSessionLiveSnapshot,
  type AgentSessionLiveSnapshotEnvelope,
  type AgentWorkflowSessionStartInput,
  type AgentWorkflowSessionForkInput,
  type AgentWorkflowSessionForkResult,
  type FileDiff,
  agentSessionControlForkInputSchema,
  agentSessionControlReleaseInputSchema,
  agentSessionResumeIntentSchema,
  agentRepositorySessionStartInputSchema,
  agentSessionControlStopInputSchema,
  agentSessionBackgroundTaskStopInputSchema,
  agentSessionUsageLimitAutoResumeCancelInputSchema,
  agentSessionGoalControlInputSchema,
  agentSessionControlUpdateModelInputSchema,
  agentSessionLiveListInputSchema,
  agentSessionLiveLoadContextInputSchema,
  agentSessionLiveLoadDiffInputSchema,
  agentSessionLiveReadInputSchema,
  agentSessionLiveAttachInputSchema,
  agentSessionLiveRefreshInputSchema,
  agentSessionLiveAllowDeniedActionInputSchema,
  agentSessionLiveReplyApprovalInputSchema,
  agentSessionLiveReplyQuestionInputSchema,
  agentWorkflowSessionStartInputSchema,
  agentWorkflowSessionForkInputSchema,
} from "@openducktor/contracts";
import type { HostCommandInvoke, InvokeOptions } from "./invoke-utils";

export class HostAgentSessionLiveClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async agentSessionBeginGeneratedImageBatch(input: AgentGeneratedImageBatchInput) {
    return this.invokeFn(
      "agent_session_begin_generated_image_batch",
      agentGeneratedImageBatchInputSchema.parse(input),
    );
  }

  async agentSessionReleaseGeneratedImageBatch(input: AgentGeneratedImageBatch) {
    const batch = agentGeneratedImageBatchSchema.parse(input);
    return this.invokeFn("agent_session_release_generated_image_batch", {
      runnerId: batch.ref.runnerId,
      ...batch,
    });
  }

  async agentSessionDescribeGeneratedImages(input: AgentGeneratedImageDescribeInput) {
    return this.invokeFn(
      "agent_session_describe_generated_images",
      agentGeneratedImageDescribeInputSchema.parse(input),
    );
  }

  async agentSessionControlStart(
    input: AgentRepositorySessionStartInput,
  ): Promise<AgentSessionStartupResult> {
    return this.invokeFn(
      "agent_session_control_start",
      agentRepositorySessionStartInputSchema.parse(input),
    );
  }

  async agentSessionWorkflowLaunch(input: WorkflowLaunchRequest) {
    return this.invokeFn("agent_session_workflow_launch", workflowLaunchRequestSchema.parse(input));
  }
  async agentSessionWorkflowStart(
    input: AgentWorkflowSessionStartInput,
  ): Promise<AgentSessionStartupResult> {
    return this.invokeFn(
      "agent_session_workflow_start",
      agentWorkflowSessionStartInputSchema.parse(input),
    );
  }

  async agentSessionControlResume(
    input: AgentSessionResumeIntent,
  ): Promise<AgentSessionStartupResult> {
    return this.invokeFn(
      "agent_session_control_resume",
      agentSessionResumeIntentSchema.parse(input),
    );
  }

  async agentSessionWorkflowFork(
    input: AgentWorkflowSessionForkInput,
  ): Promise<AgentWorkflowSessionForkResult> {
    return this.invokeFn(
      "agent_session_workflow_fork",
      agentWorkflowSessionForkInputSchema.parse(input),
    );
  }

  async agentSessionControlFork(
    input: AgentSessionControlForkInput,
  ): Promise<AgentSessionStartupResult> {
    return this.invokeFn(
      "agent_session_control_fork",
      agentSessionControlForkInputSchema.parse(input),
    );
  }

  /** Sends a message now, or adds it to the queue of its session while the agent works. */
  async agentSessionMessageSubmit(
    input: AgentMessageSubmitInput,
  ): Promise<AgentMessageSubmitResult> {
    return this.invokeFn(
      "agent_session_message_submit",
      agentMessageSubmitInputSchema.parse(input),
    );
  }

  async agentSessionMessageQueueManage(
    input: AgentMessageQueueManageInput,
  ): Promise<AgentMessageQueueManageResult> {
    return this.invokeFn(
      "agent_session_message_queue_manage",
      agentMessageQueueManageInputSchema.parse(input),
    );
  }

  async subagentsList(input: WorkspaceRef, options?: InvokeOptions) {
    return this.invokeFn("subagents_list", workspaceRefSchema.parse(input), options);
  }

  async subagentStop(input: SubagentStop) {
    return this.invokeFn("subagent_stop", subagentStopSchema.parse(input));
  }

  async subagentResultResend(input: SubagentResultResend) {
    return this.invokeFn("subagent_result_resend", subagentResultResendSchema.parse(input));
  }

  async sideChatStart(input: SideChatStart) {
    return this.invokeFn("side_chat_start", sideChatStartSchema.parse(input));
  }

  async sideChatsList(input: WorkspaceRef, options?: InvokeOptions) {
    return this.invokeFn("side_chats_list", workspaceRefSchema.parse(input), options);
  }

  async sideChatDiscardUnused(input: SideChatDiscardUnused) {
    return this.invokeFn("side_chat_discard_unused", sideChatDiscardUnusedSchema.parse(input));
  }

  async sideChatUpdateTitle(input: SideChatUpdateTitle) {
    return this.invokeFn("side_chat_update_title", sideChatUpdateTitleSchema.parse(input));
  }

  async sessionSnoozesList(input: WorkspaceRef, options?: InvokeOptions) {
    return this.invokeFn("session_snoozes_list", workspaceRefSchema.parse(input), options);
  }

  async sessionSnoozeSet(input: SessionSnoozeSet) {
    return this.invokeFn("session_snooze_set", sessionSnoozeSetSchema.parse(input));
  }

  async sessionSnoozeWake(input: SessionSnoozeWake) {
    return this.invokeFn("session_snooze_wake", sessionSnoozeWakeSchema.parse(input));
  }

  async agentChatHandoffSend(input: AgentChatHandoffSendInput, options?: InvokeOptions) {
    return this.invokeFn(
      "agent_chat_handoff_send",
      agentChatHandoffSendSchema.parse(input),
      options,
    );
  }

  async agentChatHandoffCheck(input: AgentChatHandoffCheckInput, options?: InvokeOptions) {
    return this.invokeFn(
      "agent_chat_handoff_check",
      agentChatHandoffCheckSchema.parse(input),
      options,
    );
  }

  async agentSessionControlUpdateModel(input: AgentSessionControlUpdateModelInput): Promise<void> {
    await this.invokeFn(
      "agent_session_control_update_model",
      agentSessionControlUpdateModelInputSchema.parse(input),
    );
  }

  async agentSessionControlStop(input: AgentSessionControlStopInput): Promise<void> {
    await this.invokeFn(
      "agent_session_control_stop",
      agentSessionControlStopInputSchema.parse(input),
    );
  }

  /** Stops one background task of a session. The task leaves the live snapshot when it ends. */
  async agentSessionBackgroundTaskStop(input: AgentSessionBackgroundTaskStopInput): Promise<void> {
    await this.invokeFn(
      "agent_session_background_task_stop",
      agentSessionBackgroundTaskStopInputSchema.parse(input),
    );
  }

  /** Cancels the auto-resume of one usage-limit stop of a session. */
  async agentSessionUsageLimitAutoResumeCancel(
    input: AgentSessionUsageLimitAutoResumeCancelInput,
  ): Promise<void> {
    await this.invokeFn(
      "agent_session_usage_limit_auto_resume_cancel",
      agentSessionUsageLimitAutoResumeCancelInputSchema.parse(input),
    );
  }

  /** Pauses, resumes, or clears the native goal of a session. */
  async agentSessionGoalControl(input: AgentSessionGoalControlInput): Promise<void> {
    await this.invokeFn(
      "agent_session_goal_control",
      agentSessionGoalControlInputSchema.parse(input),
    );
  }

  async agentSessionControlRelease(input: AgentSessionControlReleaseInput): Promise<void> {
    await this.invokeFn(
      "agent_session_control_release",
      agentSessionControlReleaseInputSchema.parse(input),
    );
  }

  async agentSessionLiveAttach(
    input: AgentSessionLiveAttachInput,
  ): Promise<AgentSessionLiveSnapshotEnvelope> {
    return this.invokeFn(
      "agent_session_live_attach",
      agentSessionLiveAttachInputSchema.parse(input),
    );
  }

  async agentSessionLiveRefresh(input: AgentSessionLiveRefreshInput): Promise<void> {
    await this.invokeFn(
      "agent_session_live_refresh",
      agentSessionLiveRefreshInputSchema.parse(input),
    );
  }

  async agentSessionLiveList(
    input: AgentSessionLiveListInput,
  ): Promise<AgentSessionLiveSnapshot[]> {
    return this.invokeFn("agent_session_live_list", agentSessionLiveListInputSchema.parse(input));
  }

  async agentSessionLiveRead(
    input: AgentSessionLiveReadInput,
  ): Promise<AgentSessionLiveReadResult> {
    return this.invokeFn("agent_session_live_read", agentSessionLiveReadInputSchema.parse(input));
  }

  async agentSessionReadGeneratedImage(
    input: AgentGeneratedImageReadInput,
  ): Promise<AgentGeneratedImageReadResult> {
    return this.invokeFn(
      "agent_session_read_generated_image",
      agentGeneratedImageReadInputSchema.parse(input),
    );
  }

  async agentSessionLiveLoadContext(
    input: AgentSessionLiveLoadContextInput,
  ): Promise<AgentSessionContextUsage | null> {
    return this.invokeFn(
      "agent_session_live_load_context",
      agentSessionLiveLoadContextInputSchema.parse(input),
    );
  }

  async agentSessionLiveLoadDiff(input: AgentSessionLiveLoadDiffInput): Promise<FileDiff[]> {
    return this.invokeFn(
      "agent_session_live_load_diff",
      agentSessionLiveLoadDiffInputSchema.parse(input),
    );
  }

  async agentSessionLiveReplyApproval(input: AgentSessionLiveReplyApprovalInput): Promise<void> {
    await this.invokeFn(
      "agent_session_live_reply_approval",
      agentSessionLiveReplyApprovalInputSchema.parse(input),
    );
  }

  async agentSessionLiveAllowDeniedAction(
    input: AgentSessionLiveAllowDeniedActionInput,
  ): Promise<void> {
    await this.invokeFn(
      "agent_session_live_allow_denied_action",
      agentSessionLiveAllowDeniedActionInputSchema.parse(input),
    );
  }

  async agentSessionLiveReplyQuestion(input: AgentSessionLiveReplyQuestionInput): Promise<void> {
    await this.invokeFn(
      "agent_session_live_reply_question",
      agentSessionLiveReplyQuestionInputSchema.parse(input),
    );
  }
}
