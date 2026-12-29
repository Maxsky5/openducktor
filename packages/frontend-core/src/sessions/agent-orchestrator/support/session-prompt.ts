import {
  AGENT_SESSION_SYSTEM_PROMPT_ID_PREFIX,
  AGENT_SESSION_SYSTEM_PROMPT_PREFIX,
} from "@openducktor/core";
import {
  type PromptSettings,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import type { AgentChatMessage } from "../../../types/agent-orchestrator";

type SessionPromptTask = Pick<
  TaskCard,
  "id" | "title" | "issueType" | "status" | "description" | "taskWorkflow"
>;

export type LoadSessionSystemPromptInput = {
  role: AgentRole;
  task: SessionPromptTask;
  workspaceId: string;
  /** The saved prompt layers of the global settings and of the repository of the workspace. */
  runnerId?: string;
  loadPromptSettings: (workspaceId: string, runnerId?: string) => Promise<PromptSettings>;
};

export const isSessionSystemPromptMessage = (message: AgentChatMessage): boolean =>
  message.role === "system" &&
  (message.id.startsWith(AGENT_SESSION_SYSTEM_PROMPT_ID_PREFIX) ||
    message.content.startsWith(AGENT_SESSION_SYSTEM_PROMPT_PREFIX));

export const loadSessionSystemPrompt = async ({
  workspaceId,
  runnerId,
  role,
  task,
  loadPromptSettings,
}: LoadSessionSystemPromptInput): Promise<string> =>
  task.taskWorkflow.prompts.systemPrompt({
    role,
    task: {
      taskId: task.id,
      title: task.title,
      issueType: task.issueType,
      status: task.status,
      description: task.description,
    },
    settings: await loadPromptSettings(workspaceId, runnerId),
  }).prompt;
