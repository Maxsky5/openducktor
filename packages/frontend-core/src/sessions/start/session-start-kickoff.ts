import {
  EMPTY_PROMPT_SETTINGS,
  launchPromptContext,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import type { QueryClient } from "@tanstack/react-query";
import { loadPromptSettings } from "../../queries/prompt-settings";
import { loadRepoConfigFromQuery } from "../../queries/workspace";
import type { GitTargetBranch } from "@openducktor/contracts";
import type { PromptSettings } from "@openducktor/workflows";
import { resolveSessionStartKickoffPromptContext } from "./session-start-prompt-context";
import type { SessionStartFlowRequest, ResolvedSessionStartDecision } from "./session-start-types";

type KickoffPreview = Pick<
  SessionStartFlowRequest,
  "taskId" | "role" | "launchActionId" | "humanFeedback" | "beforeStartAction"
> &
  Pick<ResolvedSessionStartDecision, "targetBranch" | "kickoffPrompt">;

export type SessionStartKickoffInput = {
  workspaceId: string | null;
  task: TaskCard | null;
  request: KickoffPreview;
};

/**
 * The task that a launch runs on. A launch that follows an event runs in the state that the event
 * gives, so its prompt shows that state.
 */
export const sessionLaunchTask = (
  task: TaskCard,
  beforeStartAction: SessionStartFlowRequest["beforeStartAction"],
): TaskCard =>
  beforeStartAction ? task.taskWorkflow.taskAfterEvent(beforeStartAction.eventId, task) : task;

export const buildSessionStartKickoffPrompt = ({
  intent,
  task,
  settings,
  repoDefaultTargetBranch,
}: {
  intent: KickoffPreview;
  task: TaskCard;
  /** The saved prompt layers. */
  settings: PromptSettings;
  repoDefaultTargetBranch: GitTargetBranch | null;
}): string => {
  const launchAction = task.taskWorkflow.launchAction(intent.launchActionId, intent.role);
  if (launchAction.template.kind !== "kickoff") {
    throw new Error(`Launch action "${intent.launchActionId}" does not define a kickoff prompt.`);
  }
  if (intent.kickoffPrompt !== undefined && !intent.kickoffPrompt.trim()) {
    throw new Error("Enter a first message.");
  }
  const promptContext = resolveSessionStartKickoffPromptContext({
    context: launchPromptContext(launchAction),
    message: intent.humanFeedback,
    taskTargetBranch: intent.targetBranch ?? task.targetBranch,
    repoDefaultTargetBranch,
  });
  if (intent.kickoffPrompt !== undefined) return intent.kickoffPrompt;
  const launchTask = sessionLaunchTask(task, intent.beforeStartAction);

  return task.taskWorkflow.prompts.kickoffPrompt({
    launchActionId: intent.launchActionId,
    role: intent.role,
    task: {
      taskId: intent.taskId,
      title: launchTask.title,
      issueType: launchTask.issueType,
      status: launchTask.status,
      description: launchTask.description,
    },
    ...promptContext,
    settings,
  }).prompt;
};

/** Message launches without an explicit instruction use their declared template and context. */
export const prepareSessionStartInstruction = async ({
  runnerId,
  queryClient,
  workspaceId,
  task,
  request,
  targetBranch,
}: {
  queryClient: QueryClient;
  runnerId?: string;
  workspaceId: string | null;
  task: TaskCard | null;
  request: SessionStartFlowRequest;
  targetBranch?: import("@openducktor/contracts").GitTargetBranch | undefined;
}): Promise<SessionStartFlowRequest> => {
  if (!task)
    throw new Error("Task workflow is unavailable. Reload the task before preparing a prompt.");
  const launch = task.taskWorkflow.launchAction(request.launchActionId, request.role);
  if (
    request.postStartAction !== "send_message" ||
    request.message !== undefined ||
    request.parts !== undefined
  )
    return request;
  const workflow = task.taskWorkflow;
  const [repoConfig, settings] = workspaceId
    ? await Promise.all([
        loadRepoConfigFromQuery(queryClient, workspaceId, runnerId ?? task.runnerId),
        loadPromptSettings(workspaceId, queryClient, runnerId ?? task.runnerId),
      ])
    : [null, EMPTY_PROMPT_SETTINGS];
  const context = resolveSessionStartKickoffPromptContext({
    context: launchPromptContext(launch),
    message: request.humanFeedback,
    taskTargetBranch: targetBranch ?? task.targetBranch,
    repoDefaultTargetBranch: repoConfig?.defaultTargetBranch ?? null,
  });
  const launchTask = sessionLaunchTask(task, request.beforeStartAction);
  const message = workflow.prompts.messagePrompt({
    launchActionId: launch.id,
    role: request.role,
    task: {
      taskId: launchTask.id,
      title: launchTask.title,
      issueType: launchTask.issueType,
      status: launchTask.status,
      description: launchTask.description,
    },
    ...context,
    settings,
  }).prompt;
  if (!message.trim())
    throw new Error(`Message prompt for launch "${launch.id}" must not be blank.`);
  return { ...request, message };
};
