import type { SessionMcpServerOverrides } from "@openducktor/contracts";
import type { AgentModelSelection } from "@openducktor/core";
import { RemoteConnectionError } from "@openducktor/host-client/remote";
import { requireSystemCommandSessionTarget } from "@openducktor/frontend-core/sessions/composer/system-slash-command-guard";
import { useEffect, useMemo, useRef } from "react";
import type { AgentChatSendTarget } from "@openducktor/frontend-core/sessions/send/use-agent-chat-send";
import {
  isSessionStartFailureFeedbackHandled,
  SessionStartWorkflowError,
  type RunSessionStartWorkflow,
} from "@openducktor/frontend-core/sessions/start/session-start-orchestration";
import type { SessionStartWorkflowResult } from "@openducktor/frontend-core/sessions/start/session-start-workflow";
import { useSessionStartContext } from "@openducktor/frontend-core/sessions/start/use-session-start-context";
import { matchesAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { useAsyncActivityTracker } from "@openducktor/frontend-core/lib/use-async-activity-tracker";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { buildAgentStudioSessionActivityKey } from "../agent-studio-session-activity-key";
import { useSessionMcpCapability } from "@openducktor/frontend-core/session-mcp/session-mcp-capabilities";
import { agentStudioChatDraftScopeKey } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import {
  buildAgentStudioSelectionQueryUpdate,
  type AgentStudioQueryUpdate as QueryUpdate,
} from "../query-sync/agent-studio-navigation";
import type {
  WorkflowLaunchActionId as SessionLaunchActionId,
  WorkflowRoleId as AgentRole,
  ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";

type UseAgentStudioSendTargetArgs = {
  workspaceId: string | null;
  taskId: string;
  role: AgentRole | null;
  launchActionId: SessionLaunchActionId | null;
  selectionForNewSession: AgentModelSelection | null;
  draftMcpOverrides?: SessionMcpServerOverrides | undefined;
  selectedTask: TaskCard | null;
  canStartSession: boolean;
  startPreparedSession: (
    input: Parameters<RunSessionStartWorkflow>[0],
  ) => Promise<SessionStartWorkflowResult | undefined>;
  scheduleQueryUpdate: (updates: QueryUpdate) => void;
  selectedSessionIdentity: AgentSessionIdentity | null;
  isCatalogLoading: boolean;
  speedBlockedReason?: string | null;
  assertCanPrepareSession: (identity: AgentSessionIdentity) => void;
  agentStudioReady: boolean;
  isStarting: boolean;
};

/** The draft's first Send starts a session and sends through the start workflow. */
export function useAgentStudioSendTarget({
  workspaceId,
  taskId,
  role,
  launchActionId,
  selectionForNewSession,
  draftMcpOverrides,
  selectedTask,
  canStartSession,
  startPreparedSession,
  scheduleQueryUpdate,
  selectedSessionIdentity,
  isCatalogLoading,
  speedBlockedReason = null,
  assertCanPrepareSession,
  agentStudioReady,
  isStarting,
}: UseAgentStudioSendTargetArgs): AgentChatSendTarget {
  const activity = useAsyncActivityTracker();
  const activityKey = buildAgentStudioSessionActivityKey({
    workspaceId,
    taskId,
    role,
    session: selectedSessionIdentity,
  });
  const isCurrentContext = useSessionStartContext(activityKey);
  const completedContext = useRef<(() => boolean) | null>(null);
  // A lost launch reply can still mean that the host started the session.
  const unknownStarts = useRef(new Set<string>());
  const supportsSessionMcp = useSessionMcpCapability();
  const effectiveDraftMcpOverrides = supportsSessionMcp ? draftMcpOverrides : undefined;
  useEffect(() => {
    if (selectedSessionIdentity)
      unknownStarts.current.delete(
        buildAgentStudioSessionActivityKey({ workspaceId, taskId, role, session: null }),
      );
  }, [role, selectedSessionIdentity, taskId, workspaceId]);
  return useMemo(
    (): AgentChatSendTarget => ({
      activity,
      activityKey,
      capture: () => isCurrentContext,
      canSend: (options) => {
        if (isStarting || !agentStudioReady || taskId.length === 0) return false;
        if (!options?.steersRunningTurn && speedBlockedReason !== null) return false;
        if (selectedSessionIdentity !== null) return true;
        return (
          canStartSession &&
          selectionForNewSession?.runtimeKind !== undefined &&
          completedContext.current !== isCurrentContext &&
          !unknownStarts.current.has(activityKey) &&
          !activity.hasInFlight(activityKey) &&
          !isCatalogLoading
        );
      },
      resolve: async (parts, options) => {
        if (!isCurrentContext()) return null;
        if (!options?.steersRunningTurn && speedBlockedReason !== null)
          throw new Error(speedBlockedReason);
        requireSystemCommandSessionTarget(parts, selectedSessionIdentity !== null);
        if (selectedSessionIdentity) {
          assertCanPrepareSession(selectedSessionIdentity);
          if (!isCurrentContext()) return null;
          return {
            identity: selectedSessionIdentity,
            sendOptions: {
              assertCanSubmit: (session) => {
                if (
                  !isCurrentContext() ||
                  !matchesAgentSessionIdentity(session, selectedSessionIdentity)
                )
                  throw new Error(
                    "The original session is no longer selected. Reopen it to send your draft.",
                  );
                assertCanPrepareSession(selectedSessionIdentity);
              },
            },
          };
        }
        if (!role || !launchActionId || !canStartSession || !selectionForNewSession?.runtimeKind)
          throw new Error("Select an available runtime and model before sending a message.");
        const decision =
          effectiveDraftMcpOverrides !== undefined
            ? {
                startMode: "fresh" as const,
                selectedModel: selectionForNewSession,
                mcpServerOverrides: effectiveDraftMcpOverrides,
              }
            : {
                startMode: "fresh" as const,
                selectedModel: selectionForNewSession,
              };
        const launch = await startPreparedSession({
          request: {
            taskId,
            role,
            launchActionId,
            postStartAction: "send_message",
            parts,
            assertBeforeLaunch: () => {
              if (!isCurrentContext())
                throw new Error(
                  "The original session is no longer selected. Reopen it to send your draft.",
                );
            },
          },
          decision,
          task: selectedTask,
          isCurrent: isCurrentContext,
        }).catch((cause: unknown) => {
          const failure = cause instanceof SessionStartWorkflowError ? cause.originalCause : cause;
          if (
            failure instanceof RemoteConnectionError &&
            failure.failure.code === "outcome_unknown"
          )
            unknownStarts.current.add(activityKey);
          throw cause;
        });
        if (!launch) return null;
        if (isCurrentContext()) {
          completedContext.current = isCurrentContext;
          scheduleQueryUpdate(
            buildAgentStudioSelectionQueryUpdate({
              taskId,
              sessionExternalId: launch.externalSessionId,
              role,
            }),
          );
        }
        if (
          !launch.postStartMessageReceipt &&
          launch.postStartActionError &&
          launch.retryPostStartMessage
        )
          return {
            result: {
              kind: "recover_draft",
              originKey: agentStudioChatDraftScopeKey(workspaceId, {
                taskId,
                role,
                session: null,
              }),
              recoveryKey: agentStudioChatDraftScopeKey(workspaceId, {
                taskId,
                role,
                session: launch,
              }),
              error: launch.postStartActionError,
              inAppFeedbackHandled: isSessionStartFailureFeedbackHandled(
                launch.postStartActionError,
              ),
            },
          };
        // An accepted or uncertain host send must not become another send from this draft.
        return { result: true };
      },
    }),
    [
      activity,
      activityKey,
      assertCanPrepareSession,
      agentStudioReady,
      canStartSession,
      effectiveDraftMcpOverrides,
      isCurrentContext,
      isCatalogLoading,
      isStarting,
      launchActionId,
      role,
      speedBlockedReason,
      startPreparedSession,
      scheduleQueryUpdate,
      selectedTask,
      selectionForNewSession,
      selectedSessionIdentity,
      taskId,
      workspaceId,
    ],
  );
}
