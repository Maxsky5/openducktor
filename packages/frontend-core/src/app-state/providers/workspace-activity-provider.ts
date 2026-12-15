import { refreshSubagentInventory, updateSubagentLink } from "../../queries/subagents";
import { subagentLive } from "../../sessions/subagent-live";
import { observeSideChatDelivery } from "../../sessions/side-chat-start";
import { refreshSideChatInventory, updateSideChat } from "../../queries/side-chats";
import { refreshSessionSnoozes, updateSessionSnooze } from "../../queries/session-snoozes";
import { useQueryClient } from "@tanstack/react-query";
import {
  createElement,
  type PropsWithChildren,
  type ReactElement,
  useEffect,
  useMemo,
} from "react";
import { createWorkspaceActivityObserver } from "../../workspace-activity/workspace-activity-observer";
import { useClientConnection } from "../../connection/client-connection-react";
import { observeWorkspaceSessionRecords } from "../../queries/workspace-session-updates";
import { observeTaskMergeStatusUpdates } from "../../queries/task-merge-status";
import { observeWorkflowLibraryChanges } from "../../queries/workflow-library-changes";
import { createAgentSessionListLiveSync } from "../../queries/agent-sessions";
import { createAgentTurnGitSync } from "../../queries/agent-turn-git-sync";
import { getSessionHistoryFreshnessTracker } from "../../queries/agent-session-history-freshness-tracker";
import { useRequiredContext, WorkspaceScopeContext } from "../app-state-contexts";
import { WorkspaceActivityContext } from "../../workspace-activity/workspace-activity-context";
import { createWorkspaceArchivedSessionsPort } from "../../workspace-activity/archived-sessions-port";
import {
  createWorkspaceSessionLiveSource,
  WorkspaceSessionLiveSourceContext,
} from "../../workspace-activity/workspace-session-live-source";
import {
  registerStartupLiveSource,
  retainStartupPreparationWorkspaces,
} from "../../sessions/startup/startup-prepared-handoff";

/** Keeps one live stream per open workspace for activity and session readers. */
export function WorkspaceActivityProvider({ children }: PropsWithChildren): ReactElement {
  const queryClient = useQueryClient();
  const connection = useClientConnection();
  const { host } = connection;
  const { workspaces } = useRequiredContext(WorkspaceScopeContext, "WorkspaceActivityProvider");
  const liveSource = useMemo(
    () =>
      createWorkspaceSessionLiveSource(
        async (input, listener) => {
          let attached = false;
          const updateLists = createAgentSessionListLiveSync(queryClient);
          const git = createAgentTurnGitSync(queryClient);
          const history = getSessionHistoryFreshnessTracker(queryClient).observeWorkspace(input);
          try {
            const stop = await host.observeAgentSessionLive(input, (envelope) => {
              if (envelope.type === "snapshot" && envelope.isConnectionSnapshot) {
                if (attached || envelope.historyReplayGap) {
                  void refreshSideChatInventory(queryClient, envelope.workspaceId);
                  void refreshSessionSnoozes(queryClient, envelope.workspaceId);
                  void refreshSubagentInventory(queryClient, envelope.workspaceId);
                }
                attached = true;
              }
              if (envelope.type === "side_chat_record_changed")
                updateSideChat(queryClient, envelope);
              if (envelope.type === "session_snooze_changed")
                updateSessionSnooze(queryClient, envelope);
              if (envelope.type === "subagent_link_changed")
                updateSubagentLink(queryClient, envelope);
              subagentLive(connection).observe(envelope);
              observeSideChatDelivery(connection, envelope);
              history.recordEvent(envelope);
              updateLists(envelope);
              git.observe(envelope);
              listener(envelope);
            });
            return () => {
              // No stream covers a closed workspace. Read its inventory again when it opens.
              void refreshSideChatInventory(queryClient, input.workspaceId, "none");
              void refreshSessionSnoozes(queryClient, input.workspaceId, "none");
              void refreshSubagentInventory(queryClient, input.workspaceId, "none");
              subagentLive(connection).clear(input);
              history.close();
              git.dispose();
              stop();
            };
          } catch (cause) {
            history.close();
            git.dispose();
            throw cause;
          }
        },
        (input) => host.client.agentSessionLiveAttach(input),
      ),
    [connection, host, queryClient],
  );

  const archivedSessions = useMemo(
    () => createWorkspaceArchivedSessionsPort(queryClient),
    [queryClient],
  );
  useEffect(() => registerStartupLiveSource(queryClient, liveSource), [queryClient, liveSource]);

  const observer = useMemo(
    () =>
      createWorkspaceActivityObserver({
        observe: liveSource.observeWorkspace,
        archivedSessions,
      }),
    [archivedSessions, liveSource],
  );

  // Merge detection events keep the merge status of each workspace current without polling.
  useEffect(() => observeTaskMergeStatusUpdates(queryClient), [queryClient]);

  // Library events keep workflows, boards, and Settings current without polling.
  useEffect(() => observeWorkflowLibraryChanges(queryClient), [queryClient]);

  // Saved chat events keep archived lists current without polling.
  useEffect(
    () =>
      observeWorkspaceSessionRecords(queryClient, (message) => {
        observer.setSessionRecordsError(message);
      }),
    [observer, queryClient],
  );

  useEffect(() => {
    retainStartupPreparationWorkspaces(
      queryClient,
      workspaces.map((workspace) => workspace.workspaceId),
    );
    observer.syncWorkspaces(workspaces);
  }, [observer, workspaces, queryClient]);

  useEffect(() => () => observer.dispose(), [observer]);

  return createElement(
    WorkspaceActivityContext.Provider,
    { value: observer },
    createElement(WorkspaceSessionLiveSourceContext.Provider, { value: liveSource }, children),
  );
}
