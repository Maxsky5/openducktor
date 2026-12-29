import {
  type TaskTerminalScopeInput,
  useTaskTerminalScope,
} from "@openducktor/frontend-core/terminals/terminal-scopes";
import {
  type TerminalSessionsModel,
  useTerminals,
} from "@openducktor/frontend-core/terminals/use-terminals";
import { sessionPanelOwnerKey } from "@/features/session-panels";
import { useShellPlatform } from "@/lib/shell-platform";

/** The panel layout owner key, so the panels can place the terminals of each task. */
const terminalScopeKey = (workspaceId: string, taskId: string): string =>
  sessionPanelOwnerKey({ kind: "task", workspaceId, taskId });

export const useAgentStudioTerminals = ({
  workspace,
  taskId,
  task,
}: Pick<TaskTerminalScopeInput, "workspace" | "taskId" | "task">): TerminalSessionsModel => {
  const { terminals } = useShellPlatform();
  const taskScope = useTaskTerminalScope({
    key:
      workspace !== null && taskId !== null
        ? terminalScopeKey(workspace.workspaceId, taskId)
        : null,
    workspace,
    taskId,
    task,
  });
  return useTerminals(taskScope, { terminalBridge: terminals });
};
