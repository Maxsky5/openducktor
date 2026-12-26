import { workflowLaunchRequestSchema } from "@openducktor/contracts";
import type { WorkflowLaunchService } from "../../application/agent-sessions/workflow-launch-service";
import {
  type AgentRepositorySessionStartInput,
  type AgentSessionControlSummary,
  type AgentWorkflowSessionStartInput,
  type AgentWorkflowSessionForkInput,
  type AgentWorkflowSessionForkResult,
  agentWorkflowSessionForkInputSchema,
  agentRepositorySessionStartInputSchema,
  agentSessionControlForkInputSchema,
  agentSessionControlReleaseInputSchema,
  agentSessionResumeIntentSchema,
  agentSessionControlStopInputSchema,
  agentSessionBackgroundTaskStopInputSchema,
  agentSessionControlUpdateModelInputSchema,
  agentSessionGoalControlInputSchema,
  type AgentSessionGoalControlInput,
  agentSessionLiveAllowDeniedActionInputSchema,
  agentSessionLiveAttachInputSchema,
  agentSessionLiveListInputSchema,
  agentSessionLiveLoadContextInputSchema,
  agentSessionLiveLoadDiffInputSchema,
  agentSessionLiveReadInputSchema,
  agentSessionLiveRefreshInputSchema,
  agentSessionLiveReplyApprovalInputSchema,
  agentSessionLiveReplyQuestionInputSchema,
  agentMessageQueueManageInputSchema,
  agentMessageSubmitInputSchema,
  agentWorkflowSessionStartInputSchema,
  agentSessionUsageLimitAutoResumeCancelInputSchema,
  agentChatHandoffSendSchema,
  subagentStopSchema,
  subagentResultResendSchema,
  sideChatStartSchema,
  sideChatDiscardUnusedSchema,
  sideChatUpdateTitleSchema,
  sessionSnoozeSetSchema,
  sessionSnoozeWakeSchema,
  workspaceRefSchema,
  agentChatHandoffCheckSchema,
  type AgentChatHandoffResult,
} from "@openducktor/contracts";
import type { HostApprovalPolicy } from "../../application/agent-sessions/host-approval-policy";
import type { UsageLimitAutoResumeService } from "../../application/agent-sessions/usage-limit-auto-resume-service";
import { Effect } from "effect";
import type { AgentMessageDeliveryService } from "../../application/agent-sessions/agent-message-delivery-service";
import type { AgentSessionLiveControlPort } from "../../application/agent-sessions/agent-session-live-state-service";
import type { TaskServiceError } from "../../application/tasks/task-service";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import type { z } from "zod";
import type { HostCommandArgs } from "./command-inputs";
import { WorkflowIntentRejectedError } from "../../ports/workflow-intent-rejected-error";
import { SessionOperationError } from "../../ports/session-operation-error";
import type { createRuntimeHandoffCommands } from "../../application/agent-sessions/runtime-handoff-command";
import type { SessionSnoozeService } from "../../application/agent-sessions/session-snooze-service";
import { sessionLiveRef } from "../../application/agent-sessions/agent-session-continuation-errors";

const parseCommandInput = <Output>(
  schema: z.ZodType<Output>,
  args: HostCommandArgs,
  command: string,
) =>
  Effect.try({
    try: () => schema.parse(args),
    catch: (cause) =>
      new HostValidationError({
        message: cause instanceof Error ? cause.message : String(cause),
        field: "args",
        cause,
        details: { command },
      }),
  });

const unsupportedSideChat = () =>
  Effect.fail(new HostValidationError({ message: "This host does not support side chats." }));

type AgentSessionCommandService = Pick<
  AgentSessionLiveControlPort,
  | "allowDeniedAction"
  | "attach"
  | "forkSession"
  | "list"
  | "loadContext"
  | "loadSessionDiff"
  | "read"
  | "refresh"
  | "releaseSession"
  | "replyQuestion"
  | "resumeSession"
  | "stopBackgroundTask"
  | "stopSession"
  | "updateSessionModel"
> & {
  startSession: (
    input: AgentRepositorySessionStartInput,
  ) => Effect.Effect<AgentSessionControlSummary, HostError | TaskServiceError>;
  forkWorkflowSession: (
    input: AgentWorkflowSessionForkInput,
  ) => Effect.Effect<AgentWorkflowSessionForkResult, HostError>;
  startWorkflowSession: (
    input: AgentWorkflowSessionStartInput,
  ) => Effect.Effect<AgentSessionControlSummary, HostError | TaskServiceError>;
  applyGoalAction: (input: AgentSessionGoalControlInput) => Effect.Effect<void, HostError>;
  subagents?: Pick<
    import("../../application/subagents/subagent-coordinator").SubagentCoordinator,
    "list" | "stop" | "resend" | "acceptUserMessage"
  >;
  sideChats?:
    | Pick<
        import("../../application/agent-sessions/side-chat-commands").SideChatCommands,
        "start" | "list" | "discard" | "updateTitle"
      >
    | undefined;
  handoff?: Pick<ReturnType<typeof createRuntimeHandoffCommands>, "send" | "check"> | undefined;
};

const unsupportedSubagents = (): Effect.Effect<never, HostError> =>
  Effect.fail(
    new HostValidationError({
      field: "runner",
      message: "Update the runner to use OpenDucktor subagents.",
    }),
  );

export const createAgentSessionLiveCommandHandlers = (
  service: AgentSessionCommandService,
  messageDelivery: Pick<AgentMessageDeliveryService, "submit" | "manage">,
  /**
   * Ends the snooze of a conversation that the user sends a message to. Only these client commands
   * call it: automatic messages, such as Autopilot steps or messages of other sessions, enter
   * inside the host.
   */
  snoozes: Pick<SessionSnoozeService, "acceptUserMessage">,
) =>
  ({
    subagents_list: (args) =>
      parseCommandInput(workspaceRefSchema, args, "subagents_list").pipe(
        Effect.flatMap((input) => service.subagents?.list(input) ?? unsupportedSubagents()),
      ),
    subagent_stop: (args) =>
      parseCommandInput(subagentStopSchema, args, "subagent_stop").pipe(
        Effect.flatMap((input) => service.subagents?.stop(input) ?? unsupportedSubagents()),
      ),
    subagent_result_resend: (args) =>
      parseCommandInput(subagentResultResendSchema, args, "subagent_result_resend").pipe(
        Effect.flatMap((input) => service.subagents?.resend(input) ?? unsupportedSubagents()),
      ),
    side_chat_start: (args) =>
      parseCommandInput(sideChatStartSchema, args, "side_chat_start").pipe(
        Effect.flatMap((input) =>
          (service.sideChats?.start(input) ?? unsupportedSideChat()).pipe(
            // A first question is a message of the user to the conversation of the side chat.
            Effect.tap(() =>
              Effect.sync(() => {
                if (input.question) snoozes.acceptUserMessage({ chat: input.parent });
              }),
            ),
          ),
        ),
      ),
    side_chats_list: (args) =>
      parseCommandInput(workspaceRefSchema, args, "side_chats_list").pipe(
        Effect.flatMap((input) => service.sideChats?.list(input) ?? unsupportedSideChat()),
      ),
    side_chat_discard_unused: (args) =>
      parseCommandInput(sideChatDiscardUnusedSchema, args, "side_chat_discard_unused").pipe(
        Effect.flatMap((input) => service.sideChats?.discard(input) ?? unsupportedSideChat()),
      ),
    side_chat_update_title: (args) =>
      parseCommandInput(sideChatUpdateTitleSchema, args, "side_chat_update_title").pipe(
        Effect.flatMap((input) => service.sideChats?.updateTitle(input) ?? unsupportedSideChat()),
      ),
    agent_chat_handoff_send: (args) =>
      parseCommandInput(agentChatHandoffSendSchema, args, "agent_chat_handoff_send").pipe(
        Effect.flatMap(
          (input): Effect.Effect<AgentChatHandoffResult, HostError> =>
            service.handoff
              ?.send(input)
              .pipe(Effect.tap(() => Effect.sync(() => snoozes.acceptUserMessage(input)))) ??
            Effect.fail(
              new HostValidationError({ message: "This host does not support runtime handoffs." }),
            ),
        ),
      ),
    agent_chat_handoff_check: (args) =>
      parseCommandInput(agentChatHandoffCheckSchema, args, "agent_chat_handoff_check").pipe(
        Effect.flatMap(
          (input): Effect.Effect<AgentChatHandoffResult, HostError> =>
            service.handoff?.check(input) ??
            Effect.fail(
              new HostValidationError({ message: "This host does not support runtime handoffs." }),
            ),
        ),
      ),
    agent_session_control_fork: (args) =>
      parseCommandInput(
        agentSessionControlForkInputSchema,
        args,
        "agent_session_control_fork",
      ).pipe(Effect.flatMap(service.forkSession)),
    agent_session_control_release: (args) =>
      parseCommandInput(
        agentSessionControlReleaseInputSchema,
        args,
        "agent_session_control_release",
      ).pipe(Effect.flatMap(service.releaseSession)),
    agent_session_control_resume: (args) =>
      parseCommandInput(agentSessionResumeIntentSchema, args, "agent_session_control_resume").pipe(
        Effect.flatMap(service.resumeSession),
      ),
    agent_session_message_submit: (args) =>
      parseCommandInput(agentMessageSubmitInputSchema, args, "agent_session_message_submit").pipe(
        Effect.flatMap((input) =>
          messageDelivery.submit(input).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                snoozes.acceptUserMessage({ session: input });
                service.subagents?.acceptUserMessage(input);
              }),
            ),
          ),
        ),
        Effect.mapError((error) =>
          error instanceof SessionOperationError ? error : new WorkflowIntentRejectedError(error),
        ),
      ),
    agent_session_message_queue_manage: (args) =>
      parseCommandInput(
        agentMessageQueueManageInputSchema,
        args,
        "agent_session_message_queue_manage",
      ).pipe(Effect.flatMap(messageDelivery.manage)),
    agent_session_control_start: (args) =>
      parseCommandInput(
        agentRepositorySessionStartInputSchema,
        args,
        "agent_session_control_start",
      ).pipe(Effect.flatMap(service.startSession)),
    agent_session_control_stop: (args) =>
      parseCommandInput(
        agentSessionControlStopInputSchema,
        args,
        "agent_session_control_stop",
      ).pipe(Effect.flatMap(service.stopSession)),
    agent_session_background_task_stop: (args) =>
      parseCommandInput(
        agentSessionBackgroundTaskStopInputSchema,
        args,
        "agent_session_background_task_stop",
      ).pipe(Effect.flatMap(service.stopBackgroundTask)),
    agent_session_goal_control: (args) =>
      parseCommandInput(
        agentSessionGoalControlInputSchema,
        args,
        "agent_session_goal_control",
      ).pipe(Effect.flatMap(service.applyGoalAction)),
    agent_session_control_update_model: (args) =>
      parseCommandInput(
        agentSessionControlUpdateModelInputSchema,
        args,
        "agent_session_control_update_model",
      ).pipe(Effect.flatMap(service.updateSessionModel)),
    agent_session_workflow_fork: (args) =>
      parseCommandInput(
        agentWorkflowSessionForkInputSchema,
        args,
        "agent_session_workflow_fork",
      ).pipe(Effect.flatMap(service.forkWorkflowSession)),
    agent_session_workflow_start: (args) =>
      parseCommandInput(
        agentWorkflowSessionStartInputSchema,
        args,
        "agent_session_workflow_start",
      ).pipe(Effect.flatMap(service.startWorkflowSession)),
    agent_session_live_attach: (args) =>
      parseCommandInput(agentSessionLiveAttachInputSchema, args, "agent_session_live_attach").pipe(
        Effect.flatMap(service.attach),
      ),
    agent_session_live_load_context: (args) =>
      parseCommandInput(
        agentSessionLiveLoadContextInputSchema,
        args,
        "agent_session_live_load_context",
      ).pipe(Effect.flatMap(service.loadContext)),
    agent_session_live_load_diff: (args) =>
      parseCommandInput(
        agentSessionLiveLoadDiffInputSchema,
        args,
        "agent_session_live_load_diff",
      ).pipe(Effect.flatMap(service.loadSessionDiff)),
    agent_session_live_allow_denied_action: (args) =>
      parseCommandInput(
        agentSessionLiveAllowDeniedActionInputSchema,
        args,
        "agent_session_live_allow_denied_action",
      ).pipe(Effect.flatMap(service.allowDeniedAction)),
    agent_session_live_reply_question: (args) =>
      parseCommandInput(
        agentSessionLiveReplyQuestionInputSchema,
        args,
        "agent_session_live_reply_question",
      ).pipe(Effect.flatMap(service.replyQuestion)),
  }) satisfies HostCommandHandlerDefinitions;

/** The snoozes of conversations. Clients update their snoozes only from `session_snooze_changed`. */
export const createSessionSnoozeCommandHandlers = (
  snoozes: Pick<SessionSnoozeService, "list" | "set" | "wake">,
) =>
  ({
    session_snoozes_list: (args) =>
      parseCommandInput(workspaceRefSchema, args, "session_snoozes_list").pipe(
        Effect.flatMap(snoozes.list),
      ),
    session_snooze_set: (args) =>
      parseCommandInput(sessionSnoozeSetSchema, args, "session_snooze_set").pipe(
        Effect.flatMap(snoozes.set),
      ),
    session_snooze_wake: (args) =>
      parseCommandInput(sessionSnoozeWakeSchema, args, "session_snooze_wake").pipe(
        Effect.flatMap(snoozes.wake),
      ),
  }) satisfies HostCommandHandlerDefinitions;

/** Runs the live session reads on the runner, with its live sessions. */
export const createAgentSessionLiveReadCommandHandlers = (
  service: Pick<AgentSessionLiveControlPort, "list" | "read" | "refresh">,
) =>
  ({
    agent_session_live_refresh: (args) =>
      parseCommandInput(
        agentSessionLiveRefreshInputSchema,
        args,
        "agent_session_live_refresh",
      ).pipe(Effect.flatMap(service.refresh)),
    agent_session_live_list: (args) =>
      parseCommandInput(agentSessionLiveListInputSchema, args, "agent_session_live_list").pipe(
        Effect.flatMap(service.list),
      ),
    agent_session_live_read: (args) =>
      parseCommandInput(agentSessionLiveReadInputSchema, args, "agent_session_live_read").pipe(
        Effect.flatMap(service.read),
      ),
  }) satisfies HostCommandHandlerDefinitions;

export const createWorkflowLaunchCommandHandlers = (
  workflowLaunchService: Pick<WorkflowLaunchService, "launch">,
  /** Ends the snooze of a session that a client launch sends a message to. */
  snoozes: Pick<SessionSnoozeService, "acceptUserMessage">,
) =>
  ({
    agent_session_workflow_launch: (args) =>
      parseCommandInput(workflowLaunchRequestSchema, args, "agent_session_workflow_launch").pipe(
        Effect.flatMap(workflowLaunchService.launch),
        Effect.tap((result) =>
          Effect.sync(() => {
            // A new session has no snooze. A reused one got the message of the user.
            if (result.startMode !== "reuse" || !result.acceptedMessage || !result.session) return;
            snoozes.acceptUserMessage({
              session: sessionLiveRef({ ...result.session, workspaceId: result.workspaceId }),
            });
          }),
        ),
      ),
  }) satisfies HostCommandHandlerDefinitions;

/** Runs the approval replies and the auto-resume cancel on the runner. */
export const createSessionAutomationCommandHandlers = (
  approval: Pick<HostApprovalPolicy, "reply">,
  autoResume: Pick<UsageLimitAutoResumeService, "cancel">,
) =>
  ({
    agent_session_live_reply_approval: (args) =>
      parseCommandInput(
        agentSessionLiveReplyApprovalInputSchema,
        args,
        "agent_session_live_reply_approval",
      ).pipe(Effect.flatMap(approval.reply)),
    agent_session_usage_limit_auto_resume_cancel: (args) =>
      parseCommandInput(
        agentSessionUsageLimitAutoResumeCancelInputSchema,
        args,
        "agent_session_usage_limit_auto_resume_cancel",
      ).pipe(Effect.flatMap((input) => autoResume.cancel(input))),
  }) satisfies HostCommandHandlerDefinitions;
