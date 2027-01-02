import { refreshSubagentInventory, updateSubagentLink } from "../../queries/subagents";
import { subagentLive } from "../../sessions/subagent-live";
import { useRunners } from "../../queries/runners";
import { observeSideChatDelivery } from "../../sessions/side-chat-start";
import { refreshSideChatInventory, updateSideChat } from "../../queries/side-chats";
import { refreshSessionSnoozes, updateSessionSnooze } from "../../queries/session-snoozes";
import { runnerWorkspaceKey } from "@openducktor/core";
import { useQueryClient } from "@tanstack/react-query";
import {
  createElement,
  type PropsWithChildren,
  type ReactElement,
  useEffect,
  useEffectEvent,
  useMemo,
  useLayoutEffect,
  useRef,
} from "react";
import { createWorkspaceActivityObserver } from "../../workspace-activity/workspace-activity-observer";
import { useClientConnection } from "../../connection/client-connection-react";
import { observeWorkspaceSessionRecords } from "../../queries/workspace-session-updates";
import { observeBranchAutoUpdates } from "../../queries/branch-auto-update";
import { observeTaskMergeStatusUpdates } from "../../queries/task-merge-status";
import { observeRoutineChanges, refreshRoutineList } from "../../queries/routines";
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
  releaseStartupPreparationCheckout,
} from "../../sessions/startup/startup-prepared-handoff";

/** Keeps one live stream per open workspace for activity and session readers. */
export function WorkspaceActivityProvider({ children }: PropsWithChildren): ReactElement {
  const queryClient = useQueryClient();
  const connection = useClientConnection();
  const { host } = connection;
  const { data: registry } = useRunners();
  const { workspaces } = useRequiredContext(WorkspaceScopeContext, "WorkspaceActivityProvider");
  /** The checkouts whose server changes this client could miss while no stream covered them. */
  const missedRef = useRef(new Set<string>());
  const liveSource = useMemo(
    () =>
      createWorkspaceSessionLiveSource(
        async (input, listener) => {
          const updateLists = createAgentSessionListLiveSync(queryClient);
          const git = createAgentTurnGitSync(queryClient);
          const history = getSessionHistoryFreshnessTracker(queryClient).observeWorkspace(input);
          let attached = false;
          try {
            const stop = await host.observeAgentSessionLive(input, (envelope) => {
              if (envelope.type === "snapshot" && envelope.isConnectionSnapshot) {
                const missed = missedRef.current.delete(runnerWorkspaceKey(input));
                if (attached || missed || envelope.historyReplayGap) {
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
              missedRef.current.add(runnerWorkspaceKey(input));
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
        observe: (scope, listener) => {
          const stop = liveSource.observeWorkspace(scope, listener);
          return () => {
            releaseStartupPreparationCheckout(queryClient, scope);
            stop();
          };
        },
        archivedSessions,
      }),
    [archivedSessions, liveSource, queryClient],
  );

  // Merge detection events keep the merge status of each workspace current without polling.
  useEffect(() => observeTaskMergeStatusUpdates(queryClient), [queryClient]);

  const openWorkspaces = useEffectEvent(() => workspaces);
  // Branch update events keep the results and the views of an updated checkout current.
  useEffect(() => observeBranchAutoUpdates(queryClient, () => openWorkspaces()), [queryClient]);

  // Library events keep workflows, boards, and Settings current without polling.
  useEffect(() => observeWorkflowLibraryChanges(queryClient), [queryClient]);

  // Routine events keep the Routines and their history current without polling.
  useEffect(() => observeRoutineChanges(queryClient), [queryClient]);
  const openWorkspaceIds = workspaces
    .map(({ workspaceId }) => workspaceId)
    .toSorted()
    .join(" ");
  useEffect(() => {
    void refreshRoutineList(queryClient);
  }, [openWorkspaceIds, queryClient]);

  // Saved chat events keep archived lists current without polling.
  useEffect(
    () =>
      observeWorkspaceSessionRecords(queryClient, (message) => {
        observer.setSessionRecordsError(message);
      }),
    [observer, queryClient],
  );

  // Usually replaces the stream before the session controllers attach, which saves them one read.
  // A controller that attaches first moves to the new stream.
  useLayoutEffect(() => {
    observer.syncWorkspaces(workspaces, registry);
    const missed = missedRef.current;
    const checkouts = workspaces.flatMap(({ workspaceId, checkouts }) =>
      checkouts.map(({ runnerId }) => ({ runnerId, workspaceId })),
    );
    // A closed workspace reads its lists when it opens again.
    const known = new Set(checkouts.map(runnerWorkspaceKey));
    for (const key of missed) if (!known.has(key)) missed.delete(key);
    if (!registry) return;
    const online = new Set(
      registry.runners.filter((row) => row.status === "online").map((row) => row.runnerId),
    );
    for (const checkout of checkouts)
      if (!online.has(checkout.runnerId)) missed.add(runnerWorkspaceKey(checkout));
  }, [observer, workspaces, registry]);

  useEffect(() => () => observer.dispose(), [observer]);

  return createElement(
    WorkspaceActivityContext.Provider,
    { value: observer },
    createElement(WorkspaceSessionLiveSourceContext.Provider, { value: liveSource }, children),
  );
}
