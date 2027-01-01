import { useTaskSessionWorktree } from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import {
  resolveSessionContinuationLaunchAction,
  type WorkflowLaunchActionId as SessionLaunchActionId,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import { useMemo } from "react";
import {
  matchesAgentSessionIdentity,
  handoffLinkIdentities,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { inactiveRuntimeReadinessTarget } from "@openducktor/frontend-core/lib/runtime-readiness";
import { useRuntimeReadiness } from "@openducktor/frontend-core/lib/use-runtime-readiness";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useAgentOperations, useAgentSessionReadModelState } from "@/state/app-state-provider";
import { useAgentSession } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { useSessionRuntimeData } from "@openducktor/frontend-core/sessions/agent-orchestrator/hooks/use-session-runtime-data";
import type { SessionRuntimeDataTarget } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/session-runtime-data-refs";
import type {
  AgentSessionIdentity,
  AgentSessionState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import type { RepoSettingsInput } from "@/types/state-slices";
import {
  type AgentStudioRouteSessionResolution,
  resolveAgentStudioViewSessionSelection,
} from "../agents-page-selection";
import {
  useChatSessionPreparation,
  useTaskReattach,
} from "@openducktor/frontend-core/sessions/composer/use-chat-session-preparation";
import type { AgentStudioSelectedSessionState } from "./selected-session-state";
import { useHandoffObservation } from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import { readTaskHandoff } from "@openducktor/frontend-core/sessions/send/use-task-runtime-handoff";
import {
  deriveSelectedSessionRuntimeTarget,
  deriveSelectedSessionViewProjection,
} from "@openducktor/frontend-core/sessions/session-view/selected-session-view-projection";

type UseAgentStudioSelectedSessionViewArgs = {
  workspaceId: string | null;
  selectedTask: TaskCard | null;
  sessionSummaries: AgentSessionSummary[];
  sessionExternalId: string | null;
  routeSessionResolution: AgentStudioRouteSessionResolution;
  hasExplicitRoleSelection: boolean;
  roleSelection: AgentRole | null;
  keepExplicitRoleSessionless: boolean;
  sessionIdentityFromRoute: AgentSessionIdentity | null;
  repoSettings: RepoSettingsInput | null;
  isLoadingRepoSettings: boolean;
};

export type AgentStudioSelectedSessionView = {
  selectedSession: AgentStudioSelectedSessionState;
  role: AgentRole | null;
  launchActionId: SessionLaunchActionId | null;
};

function usePendingTaskHandoffLink(
  identity: AgentSessionIdentity | null,
  scope: Parameters<typeof readTaskHandoff>[1],
) {
  const observed = useHandoffObservation(identity, scope.workspaceId);
  const handoff = readTaskHandoff(observed, scope);
  const link = handoff?.link && !handoff.committed ? handoff.link : undefined;
  return useMemo(() => {
    if (!link) return undefined;
    const identities = handoffLinkIdentities(link);
    return matchesAgentSessionIdentity(identities.from, identity) ? identities : undefined;
  }, [identity, link]);
}

function resolveUnresolvedRouteProjection(
  routeSessionResolution: UseAgentStudioSelectedSessionViewArgs["routeSessionResolution"],
  selectedTask: UseAgentStudioSelectedSessionViewArgs["selectedTask"],
) {
  if (routeSessionResolution.kind === "pending") {
    return {
      activityState: null,
      selectedModel: null,
      transcriptState: { kind: "session_loading", reason: "preparing" } as const,
      sessionAuxiliaryError: null,
    };
  }
  if (routeSessionResolution.kind === "missing" || routeSessionResolution.kind === "failed") {
    const missingSessionTask = selectedTask ? `task "${selectedTask.id}"` : "the selected task";
    return {
      activityState: null,
      selectedModel: null,
      transcriptState: {
        kind: "failed",
        message:
          routeSessionResolution.kind === "missing"
            ? `Agent session "${routeSessionResolution.sessionExternalId}" was not found for ${missingSessionTask}.`
            : routeSessionResolution.message,
      } as const,
      sessionAuxiliaryError: null,
    };
  }
  return null;
}

function isUnresolvedExplicitRoute(
  sessionExternalId: string | null,
  routeSessionResolution: UseAgentStudioSelectedSessionViewArgs["routeSessionResolution"],
): boolean {
  return (
    sessionExternalId !== null &&
    (routeSessionResolution.kind === "pending" ||
      routeSessionResolution.kind === "missing" ||
      routeSessionResolution.kind === "failed") &&
    sessionExternalId === routeSessionResolution.sessionExternalId
  );
}

function resolveWorkspaceLoadedSession(
  session: ReturnType<typeof useAgentSession>,
  selectedSessionIdentity: AgentSessionIdentity | null,
  workspaceId: string | null,
) {
  if (!matchesAgentSessionIdentity(session, selectedSessionIdentity)) return null;
  if (
    session?.sessionAssociation.kind === "workflow" &&
    session.sessionAssociation.workspaceId !== workspaceId
  ) {
    return null;
  }
  return session;
}

export function useAgentStudioSelectedSessionView({
  workspaceId,
  selectedTask,
  sessionSummaries,
  sessionExternalId,
  routeSessionResolution,
  hasExplicitRoleSelection,
  roleSelection,
  keepExplicitRoleSessionless,
  sessionIdentityFromRoute,
  repoSettings,
  isLoadingRepoSettings,
}: UseAgentStudioSelectedSessionViewArgs): AgentStudioSelectedSessionView {
  const { readSessionTodos } = useAgentOperations();
  const { allRuntimeDefinitions: runtimeDefinitions, loadRepoRuntimeCatalog } =
    useRuntimeAvailabilityContext(selectedTask?.runnerId ?? selectedTask?.pendingRunnerId);
  const selection = useMemo(() => {
    return resolveAgentStudioViewSessionSelection({
      sessionSummaries,
      sessionExternalId,
      sessionIdentity: sessionIdentityFromRoute,
      hasExplicitRoleParam: hasExplicitRoleSelection,
      roleFromQuery: roleSelection,
      selectedTask,
      keepExplicitRoleSessionless,
    });
  }, [
    sessionExternalId,
    hasExplicitRoleSelection,
    keepExplicitRoleSessionless,
    roleSelection,
    sessionIdentityFromRoute,
    selectedTask,
    sessionSummaries,
  ]);

  const isUnresolvedExplicitRouteSession = isUnresolvedExplicitRoute(
    sessionExternalId,
    routeSessionResolution,
  );
  const routeIdentity = isUnresolvedExplicitRouteSession ? null : selection.sessionIdentity;
  const pendingLink = usePendingTaskHandoffLink(routeIdentity, {
    workspaceId,
    taskId: selectedTask?.id,
    role: selection.role,
  });
  const selectedSessionIdentity = useStableAgentSessionIdentity(pendingLink?.to ?? routeIdentity);
  const session = useAgentSession(selectedSessionIdentity);
  const loadedSession = useMemo(
    () => resolveWorkspaceLoadedSession(session, selectedSessionIdentity, workspaceId),
    [selectedSessionIdentity, session, workspaceId],
  );
  const { getSessionFault, sessionReadModelLoadState } = useAgentSessionReadModelState(
    selectedSessionIdentity?.runnerId ?? selectedTask?.runnerId,
  );
  const selectedSessionFault = getSessionFault(selectedSessionIdentity);
  const selectedSessionProfileId =
    loadedSession?.runtimeProfileId ??
    selection.sessionSummary?.runtimeProfileId ??
    pendingLink?.to.runtimeProfileId;
  const runtimeTarget = useMemo(
    () =>
      isUnresolvedExplicitRouteSession
        ? inactiveRuntimeReadinessTarget
        : deriveSelectedSessionRuntimeTarget({
            selectedSessionIdentity,
            selectedSessionProfileId,
            selectedTask,
            role: selection.role,
            repoSettings,
            isLoadingRepoSettings,
          }),
    [
      isLoadingRepoSettings,
      isUnresolvedExplicitRouteSession,
      repoSettings,
      selectedSessionIdentity,
      selectedSessionProfileId,
      selectedTask,
      selection.role,
    ],
  );
  const runtimeReadiness = useRuntimeReadiness({
    runnerId: selectedSessionIdentity?.runnerId ?? selectedTask?.runnerId,
    hasWorkspace: workspaceId !== null,
    runtimeTarget,
  });
  const runtimeReadinessState = runtimeReadiness.state;
  const selectedSessionViewProjection = useMemo(() => {
    const unresolvedProjection = isUnresolvedExplicitRouteSession
      ? resolveUnresolvedRouteProjection(routeSessionResolution, selectedTask)
      : null;
    if (unresolvedProjection) return unresolvedProjection;
    return deriveSelectedSessionViewProjection({
      session: loadedSession,
      selectedSessionIdentity,
      sessionSummary: selection.sessionSummary,
      selectedTask,
      sessionFault: selectedSessionFault,
      readModelLoadState: sessionReadModelLoadState,
      runtimeReadinessState,
    });
  }, [
    runtimeReadinessState,
    isUnresolvedExplicitRouteSession,
    routeSessionResolution,
    selectedSessionIdentity,
    selectedTask,
    loadedSession,
    selection.sessionSummary,
    selectedSessionFault,
    sessionReadModelLoadState,
  ]);
  const { worktreeUnavailable, preparation } = useSelectedSessionPreparation({
    workspaceId,
    selectedTask,
    hasSessions: sessionSummaries.length > 0,
    selectedSessionIdentity,
    role: selection.role,
    canPrepare: !pendingLink && loadedSession !== null && runtimeReadinessState === "ready",
    readModelReady: sessionReadModelLoadState.kind === "ready",
  });
  const selectedSessionActivityState = selectedSessionViewProjection.activityState;
  const selectedSessionModel = selectedSessionViewProjection.selectedModel;
  const transcriptState = selectedSessionViewProjection.transcriptState;

  const launchActionId =
    selection.role && selectedTask
      ? resolveSessionContinuationLaunchAction(selection.role, selectedTask)
      : null;

  const runtimeData = useSessionRuntimeData({
    workspaceId,
    enabled: !worktreeUnavailable,
    sessionState: loadedSession,
    selectedSession: toSessionRuntimeDataTarget(
      loadedSession,
      selectedSessionIdentity,
      selection.sessionSummary,
    ),
    runtimeDefinitions,
    runtimeReadinessState,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
    readSessionTodos,
  });

  const selectedSession = useMemo<AgentStudioSelectedSessionState>(
    () => ({
      identity: selectedSessionIdentity,
      worktreeUnavailable,
      runtimeProfileId: selectedSessionProfileId,
      handoffSource: pendingLink?.from,
      activityState: selectedSessionActivityState,
      selectedModel: selectedSessionModel,
      loadedSession,
      runtimeData,
      runtimeReadiness,
      transcriptState,
      preparation,
      sessionAuxiliaryError: selectedSessionViewProjection.sessionAuxiliaryError,
    }),
    [
      transcriptState,
      preparation,
      worktreeUnavailable,
      runtimeReadiness,
      runtimeData,
      selectedSessionActivityState,
      selectedSessionIdentity,
      selectedSessionProfileId,
      pendingLink,
      selectedSessionModel,
      selectedSessionViewProjection.sessionAuxiliaryError,
      loadedSession,
    ],
  );

  return useMemo<AgentStudioSelectedSessionView>(
    () => ({
      selectedSession,
      role: selection.role,
      launchActionId,
    }),
    [launchActionId, selectedSession, selection.role],
  );
}

function useSelectedSessionPreparation({
  workspaceId,
  selectedTask,
  hasSessions,
  selectedSessionIdentity,
  role,
  canPrepare,
  readModelReady,
}: {
  workspaceId: string | null;
  selectedTask: TaskCard | null;
  hasSessions: boolean;
  selectedSessionIdentity: AgentSessionIdentity | null;
  role: AgentRole | null;
  canPrepare: boolean;
  readModelReady: boolean;
}) {
  const taskId = selectedTask?.id ?? null;
  const active = useSessionViewActive();
  const worktree = useTaskSessionWorktree(
    workspaceId,
    hasSessions ? selectedTask : null,
    active && readModelReady,
    selectedSessionIdentity?.workingDirectory,
  );
  // A new chat reads nothing from the worktree, so only a known problem stops it.
  const worktreeUnavailable =
    selectedSessionIdentity === null && worktree === "checking" ? undefined : worktree;
  const prepare = useTaskReattach({
    workspaceId,
    identity: selectedSessionIdentity,
    taskId,
    role,
  });
  const preparation = useChatSessionPreparation({
    workspaceId,
    identity: selectedSessionIdentity,
    targetKey: JSON.stringify([workspaceId, selectedSessionIdentity, taskId, role]),
    enabled: !worktreeUnavailable && canPrepare && readModelReady,
    prepare,
  });
  return { worktreeUnavailable, preparation };
}

const toSessionRuntimeDataTarget = (
  session: AgentSessionState | null,
  identity: AgentSessionIdentity | null,
  summary: AgentSessionSummary | null,
): SessionRuntimeDataTarget | null => {
  if (session) {
    return {
      identity: session,
      runtimeProfileId: session.runtimeProfileId,
      sessionAssociation: session.sessionAssociation,
      selectedModel: session.selectedModel,
    };
  }
  if (!identity || !summary || !matchesAgentSessionIdentity(summary, identity)) {
    return null;
  }
  return {
    identity,
    runtimeProfileId: summary.runtimeProfileId,
    sessionAssociation: {
      kind: "workflow",
      workspaceId: summary.workspaceId,
      taskId: summary.taskId,
      role: summary.role,
    },
    selectedModel: summary.selectedModel,
  };
};
