import type { LaunchWorkspace } from "@openducktor/frontend-core/sessions/start/use-session-start-target";
import {
  type WorkflowLaunchActionId as SessionLaunchActionId,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
  launchSessionCommand,
} from "@openducktor/workflows";
import { useSessionStartContext } from "@openducktor/frontend-core/sessions/start/use-session-start-context";
import type { AgentModelSelection } from "@openducktor/core";
import { useCallback } from "react";
import type { SessionStartModalModel } from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import type { HumanReviewFeedbackModalModel } from "@openducktor/frontend-core/tasks/workflow/human-review-feedback-types";
import type {
  ResolvedSessionStartDecision,
  RunSessionStartWorkflow,
  SessionStartFlowRequest,
  SessionStartLaunchRequest,
} from "@openducktor/frontend-core/sessions/start/session-start-orchestration";
import type { SessionStartWorkflowResult } from "@openducktor/frontend-core/sessions/start/session-start-workflow";
import { buildSessionStartModalRequest } from "@openducktor/frontend-core/sessions/start/session-start-orchestration";
import { useSessionStartModalRunner } from "@openducktor/frontend-core/sessions/start/use-session-start-modal-runner";
import { useWorkspaceSessionStartGate } from "@openducktor/frontend-core/sessions/start/use-workspace-session-start-gate";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { isWorkflowAgentSession } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/workflow-session";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentStudioSessionQuickActionOption } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import {
  buildAgentStudioSelectionQueryUpdate,
  type AgentStudioQueryUpdate as QueryUpdate,
} from "../query-sync/agent-studio-navigation";
import { useAsyncActivityTracker } from "@openducktor/frontend-core/lib/use-async-activity-tracker";
import { useAgentSessionsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { buildAgentStudioSessionActivityKey } from "../agent-studio-session-activity-key";
import { useAgentStudioHumanReviewFeedbackFlow } from "../use-agent-studio-human-review-feedback-flow";

type CanStartRole = (role: AgentRole) => boolean;

type UseAgentStudioSessionStartFlowArgs = {
  taskId: string;
  role: AgentRole | null;
  launchActionId: SessionLaunchActionId | null;
  selectedSessionIdentity: AgentSessionIdentity | null;
  sessionsForTask: AgentSessionSummary[];
  selectedTask: TaskCard | null;
  canStartRole: CanStartRole;
  selectionForNewSession: AgentModelSelection | null;
  workspaceId: string | null;
  workspace: LaunchWorkspace | null;
  runSessionStartWorkflow: RunSessionStartWorkflow;
  scheduleQueryUpdate: (updates: QueryUpdate) => void;
};

type AgentStudioSessionStartRequest = SessionStartLaunchRequest;
type AgentStudioSessionStartGateResult = SessionStartWorkflowResult | undefined;

export function useAgentStudioSessionStartFlow({
  taskId,
  role,
  launchActionId,
  selectedSessionIdentity,
  sessionsForTask,
  selectedTask,
  canStartRole,
  selectionForNewSession,
  workspaceId,
  workspace,
  runSessionStartWorkflow,
  scheduleQueryUpdate,
}: UseAgentStudioSessionStartFlowArgs) {
  const { startupAttempts } = useClientConnection();
  const sessions = useAgentSessionsContext();
  const contextKey = `${workspaceId}:${taskId}:${role}`;
  const isCurrentContext = useSessionStartContext(contextKey);
  const sessionStartGate =
    useWorkspaceSessionStartGate<AgentStudioSessionStartGateResult>(workspaceId);

  const { begin: beginStartingActivity, isActive: isStartingActivityActive } =
    useAsyncActivityTracker();
  const isStarting = isStartingActivityActive(
    buildAgentStudioSessionActivityKey({
      workspaceId,
      taskId,
      role,
      session: null,
    }),
  );

  const { sessionStartModal, runSessionStartRequest: runInternalSessionStartRequest } =
    useSessionStartModalRunner({
      scopeKey: contextKey,
      workspace,
    });

  const executeRequestedSessionStart = useCallback(
    async <T>(
      request: SessionStartFlowRequest,
      executeWithDecision: (
        decision: ResolvedSessionStartDecision,
        startupAttemptId: string,
        role: string,
      ) => Promise<T | undefined>,
    ): Promise<T | undefined> => {
      const isSameTaskAndRole = request.taskId === taskId && request.role === role;
      // Read here, because a new message must not change the actions that start a session.
      const loadedSession = sessions.getSessionSnapshot(selectedSessionIdentity);
      return runInternalSessionStartRequest(
        buildSessionStartModalRequest({
          kickoff:
            request.postStartAction === "kickoff"
              ? { workspaceId, task: request.taskId === taskId ? selectedTask : null, request }
              : undefined,
          request,
          requestedRuntimeKind: isSameTaskAndRole
            ? (selectionForNewSession?.runtimeKind ?? selectedSessionIdentity?.runtimeKind ?? null)
            : null,
          selectedModel: isSameTaskAndRole ? (selectionForNewSession ?? null) : null,
          taskSessions: sessionsForTask,
          preferredSourceSession: isWorkflowAgentSession(loadedSession)
            ? {
                ...loadedSession,
                taskId: loadedSession.sessionAssociation.taskId,
              }
            : null,
          selectedTask: request.taskId === taskId ? selectedTask : null,
        }),
        // The selected source session can give another role, as for a pull request launch.
        async ({ decision, startupAttemptId, request: started }) =>
          executeWithDecision(decision, startupAttemptId, started.role),
      );
    },
    [
      workspaceId,
      role,
      runInternalSessionStartRequest,
      selectionForNewSession,
      selectedSessionIdentity,
      selectedTask,
      sessions,
      sessionsForTask,
      taskId,
    ],
  );

  const runWorkflow = useCallback(
    async (input: Parameters<RunSessionStartWorkflow>[0]): Promise<SessionStartWorkflowResult> => {
      const finishActivity = beginStartingActivity(
        buildAgentStudioSessionActivityKey({ workspaceId, ...input.request, session: null }),
      );
      try {
        return await runSessionStartWorkflow(input);
      } finally {
        finishActivity();
      }
    },
    [beginStartingActivity, runSessionStartWorkflow, workspaceId],
  );

  const runSessionStartRequest = useCallback(
    async (request: SessionStartFlowRequest): Promise<SessionStartWorkflowResult | undefined> => {
      const executeWithDecision = async (
        decision: ResolvedSessionStartDecision,
        startupAttemptId: string,
        role: string,
      ): Promise<SessionStartWorkflowResult | undefined> => {
        const workflowInput: Parameters<typeof runSessionStartWorkflow>[0] = {
          startupAttemptId,
          request: { ...request, role },
          decision,
          task: request.taskId === taskId ? selectedTask : null,
        };

        const workflow = await runWorkflow(workflowInput);
        const attempt = startupAttempts.getAttempt(startupAttemptId);
        if (
          isCurrentContext() &&
          attempt?.presentation === "dialog" &&
          attempt.status.phase === "ready"
        )
          scheduleQueryUpdate(
            buildAgentStudioSelectionQueryUpdate({
              taskId: request.taskId,
              sessionExternalId: workflow.externalSessionId,
              role,
            }),
          );
        return workflow;
      };

      return executeRequestedSessionStart(request, executeWithDecision);
    },
    [
      isCurrentContext,
      executeRequestedSessionStart,
      runWorkflow,
      selectedTask,
      scheduleQueryUpdate,
      taskId,
      startupAttempts,
    ],
  );

  const runGatedSessionStartRequest = useCallback(
    (request: AgentStudioSessionStartRequest): Promise<SessionStartWorkflowResult | undefined> => {
      return sessionStartGate.run(buildSessionStartKey({ workspaceId, ...request }), () =>
        runSessionStartRequest(request),
      );
    },
    [runSessionStartRequest, sessionStartGate, workspaceId],
  );

  const startPreparedSession = useCallback(
    async (input: Parameters<RunSessionStartWorkflow>[0]) => {
      // A joined modal launch does not contain this typed draft.
      let launched: ReturnType<RunSessionStartWorkflow> | undefined;
      await sessionStartGate.run(
        buildSessionStartKey({ workspaceId, ...input.request }),
        () => (launched = runWorkflow(input)),
      );
      return launched;
    },
    [runWorkflow, sessionStartGate, workspaceId],
  );

  const { humanReviewFeedbackModal, openHumanReviewFeedback } =
    useAgentStudioHumanReviewFeedbackFlow({
      workspaceId,
      taskId,
      sessionsForTask,
      selectedTask,
      startSessionRequest: runSessionStartRequest,
    });

  const startLaunchKickoff = useCallback(async (): Promise<void> => {
    if (!role || !launchActionId || !selectedTask || !canStartRole(role)) {
      return;
    }
    const launch = selectedTask.taskWorkflow.launchDefinition(launchActionId);
    if (launch.context === "human_feedback") {
      openHumanReviewFeedback(launchActionId);
      return;
    }

    await runGatedSessionStartRequest({
      taskId,
      role,
      launchActionId,
      postStartAction: launchSessionCommand(launch),
    });
  }, [
    canStartRole,
    launchActionId,
    openHumanReviewFeedback,
    role,
    runGatedSessionStartRequest,
    selectedTask,
    taskId,
  ]);

  const handleQuickAction = useCallback(
    (option: AgentStudioSessionQuickActionOption): void => {
      if (option.disabled) {
        return;
      }
      if (!canStartRole(option.role)) {
        return;
      }
      if (option.requiresHumanFeedback) {
        openHumanReviewFeedback(option.launchActionId);
        return;
      }

      const request: AgentStudioSessionStartRequest = {
        taskId,
        role: option.role,
        launchActionId: option.launchActionId,
        postStartAction: option.postStartAction,
      };

      if (option.initialStartMode) {
        request.initialStartMode = option.initialStartMode;
      }

      if (option.existingSessionOptions) {
        request.existingSessionOptions = option.existingSessionOptions;
      }

      if (option.initialSourceSession !== undefined) {
        request.initialSourceSession = option.initialSourceSession;
      }

      void runGatedSessionStartRequest(request);
    },
    [canStartRole, openHumanReviewFeedback, runGatedSessionStartRequest, taskId],
  );

  return {
    isStarting,
    sessionStartModal,
    humanReviewFeedbackModal,
    startSessionRequest: runSessionStartRequest,
    startPreparedSession,
    startLaunchKickoff,
    handleQuickAction,
  } satisfies {
    isStarting: boolean;
    sessionStartModal: SessionStartModalModel | null;
    humanReviewFeedbackModal: HumanReviewFeedbackModalModel | null;
    startSessionRequest: (
      request: AgentStudioSessionStartRequest,
    ) => Promise<SessionStartWorkflowResult | undefined>;
    startPreparedSession: (
      input: Parameters<RunSessionStartWorkflow>[0],
    ) => Promise<SessionStartWorkflowResult | undefined>;
    startLaunchKickoff: () => Promise<void>;
    handleQuickAction: (option: AgentStudioSessionQuickActionOption) => void;
  };
}

const buildSessionStartKey = (params: {
  workspaceId: string | null;
  taskId: string;
  role: AgentRole;
  launchActionId: SessionLaunchActionId;
}): string => {
  return JSON.stringify([params.workspaceId, params.taskId, params.role, params.launchActionId]);
};
