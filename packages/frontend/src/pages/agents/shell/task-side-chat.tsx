import { createContext, use } from "react";
import { useAgentSessionReadModelStateContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { Button } from "@/components/ui/button";
import { toAgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { useAgentSession } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { SideChatContext, type SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import { AgentChatSurface } from "@/components/features/agents/agent-chat/agent-chat";
import { ChatFileLinkProvider } from "@/components/features/agents/agent-chat/agent-chat-file-link-provider";
import type { ChatFileLinkOwner } from "@/components/features/agents/agent-chat/agent-chat-file-link-context";
import { useAgentStudioOrchestrationController } from "../use-agent-studio-orchestration-controller";
import { useAgentStudioSelectionController } from "../use-agent-studio-selection-controller";
import { toAgentStudioSessionSelection } from "./agent-studio-selection-state";

export type TaskSideChatController = Parameters<typeof useAgentStudioOrchestrationController>[0];

export const TaskSideChatControllerContext = createContext<TaskSideChatController | null>(null);

type Props = {
  row: SideChatRow;
  fileOwner: ChatFileLinkOwner;
};

export function TaskSideChat(props: Props) {
  const controller = use(TaskSideChatControllerContext);
  if (!controller) {
    throw new Error("TaskSideChat must be used within TaskSideChatControllerContext.");
  }
  const session = useAgentSession(props.row.identity);
  const task = controller.selection.view.selectedTask;
  const { getSessionFault, sessionReadModelLoadState, reloadSessionReadModel } =
    useAgentSessionReadModelStateContext();
  const failure =
    getSessionFault(props.row.identity)?.message ??
    (sessionReadModelLoadState.kind === "failed" ? sessionReadModelLoadState.message : null);
  if (!session && failure)
    return (
      <div role="alert" className="p-3 text-sm text-destructive">
        <p>{failure}</p>
        <Button variant="outline" size="sm" onClick={reloadSessionReadModel}>
          Retry
        </Button>
      </div>
    );
  if (!session || !task)
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        Loading side chat…
      </p>
    );
  return (
    <TaskSideChatContent
      {...props}
      controller={controller}
      task={task}
      summary={toAgentSessionSummary(session)}
    />
  );
}

function TaskSideChatContent({
  controller,
  fileOwner,
  row,
  task,
  summary,
}: Props & {
  controller: TaskSideChatController;
  task: NonNullable<TaskSideChatController["selection"]["view"]["selectedTask"]>;
  summary: ReturnType<typeof toAgentSessionSummary>;
}) {
  const selection = useAgentStudioSelectionController({
    activeWorkspaceId: controller.activeWorkspaceId,
    isWorkspaceRestorePending: false,
    tasks: [task],
    isLoadingTasks: false,
    sessions: [summary],
    taskIdParam: task.id,
    sessionExternalIdParam: summary.externalSessionId,
    hasExplicitRoleParam: true,
    roleFromQuery: summary.role,
    selectionState: toAgentStudioSessionSelection(summary),
    repoSettings: controller.repoSettings,
    isLoadingRepoSettings: false,
  });
  const { agentChatModel } = useAgentStudioOrchestrationController({
    ...controller,
    selection,
    sideChats: use(SideChatContext),
    composer: {
      workspaceId: controller.activeWorkspaceId,
      draftScope: { taskId: task.id, role: summary.role, session: row.identity },
    },
    // Inventory updates move this tab to the new member. The parent keeps its route.
    actions: {
      ...controller.actions,
      selectAgentStudioSelection: () => {},
      scheduleQueryUpdate: () => {},
    },
  });
  const { composer: _composer, ...transcript } = agentChatModel;
  return (
    <ChatFileLinkProvider
      owner={{
        ...fileOwner,
        runnerId: row.identity.runnerId,
        ownerKey: row.sideChat.id,
        workingDirectory: row.identity.workingDirectory,
      }}
    >
      <AgentChatSurface model={row.sideChat.readOnly ? transcript : agentChatModel} />
    </ChatFileLinkProvider>
  );
}
