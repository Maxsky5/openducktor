import { createContext } from "react";
import type { useAgentStudioOrchestrationController } from "../use-agent-studio-orchestration-controller";

export type TaskSideChatController = Parameters<typeof useAgentStudioOrchestrationController>[0];

export const TaskSideChatControllerContext = createContext<TaskSideChatController | null>(null);
