import type { MutableRefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type AgentSessionsStore, createAgentSessionsStore } from "../../agent-sessions-store";
import type { SessionHistoryFreshnessTracker } from "../../../queries/agent-session-history-freshness-tracker";
import { markSessionHistoriesUnverified } from "../history/session-history-freshness";
import { createSessionTurnState, type SessionTurnState } from "../support/session-turn-state";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";

type UseOrchestratorSessionStateArgs = {
  workspaceId: string | null;
  tasks: TaskCard[];
  historyFreshness: SessionHistoryFreshnessTracker;
  store?: AgentSessionsStore | undefined;
};

type UseOrchestratorSessionStateResult = {
  sessionStore: AgentSessionsStore;
  taskRef: MutableRefObject<TaskCard[]>;
  currentWorkspaceIdRef: MutableRefObject<string | null>;
  repoEpochRef: MutableRefObject<number>;
  sessionTurnState: SessionTurnState;
};

export const useOrchestratorSessionState = ({
  workspaceId,
  tasks,
  historyFreshness,
  store,
}: UseOrchestratorSessionStateArgs): UseOrchestratorSessionStateResult => {
  const [sessionStore] = useState(
    () => store ?? createAgentSessionsStore(workspaceId, historyFreshness),
  );
  const taskRef = useRef(tasks);
  const currentWorkspaceIdRef = useRef<string | null>(workspaceId);
  const repoEpochRef = useRef(0);
  const sessionTurnState = useMemo(() => createSessionTurnState(), []);

  useEffect(() => {
    taskRef.current = tasks;
  }, [tasks]);

  useEffect(
    () =>
      historyFreshness.subscribeWorkspaceResets((scope) => {
        if (currentWorkspaceIdRef.current === scope.workspaceId) {
          // Activity recovery can finish after this controller restores its collection.
          // The other runners of the workspace kept their streams, so their transcripts are current.
          sessionStore.setSessionCollection((current) =>
            markSessionHistoriesUnverified(current, scope.runnerId),
          );
        }
      }),
    [historyFreshness, sessionStore],
  );

  useEffect(() => {
    currentWorkspaceIdRef.current = sessionStore.getActivitySnapshot().workspaceId;
    return () => {
      repoEpochRef.current += 1;
      currentWorkspaceIdRef.current = null;
      sessionTurnState.clearAll();
    };
  }, [sessionStore, sessionTurnState]);

  return { sessionStore, taskRef, currentWorkspaceIdRef, repoEpochRef, sessionTurnState };
};
