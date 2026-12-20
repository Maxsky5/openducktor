import {
  runtimeDescriptorForProfile,
  ANTIGRAVITY_RUNTIME_DESCRIPTOR,
  resolveRuntimeProfileId,
  type RuntimeProfileEntry,
} from "@openducktor/contracts";
import { useHostRuntimeProfiles } from "./session-contexts";
import type {
  AgentSessionControlSummary,
  AgentSessionForkPoint,
  AgentSessionRecord,
  AgentWorkflowSessionForkInput,
  AgentWorkflowSessionForkResult,
  WorkspaceSessionForkInput,
  WorkspaceSessionForkResult,
} from "@openducktor/contracts";
import { type QueryClient } from "@tanstack/react-query";
import { use, useSyncExternalStore } from "react";
import { SideChatContext } from "./side-chats";
import { connectionHost, connectionOf } from "../connection/client-connection";
import { agentSessionIdentityKey } from "../lib/agent-session-identity";
import { agentSessionQueryKeys, updateAgentSessionListQuery } from "../queries/agent-sessions";
import { invalidateRepoBranchesQuery } from "../queries/git";
import { invalidateTerminalList } from "../queries/terminals";
import { updateWorkspaceSessionQueries } from "../queries/workspace-sessions";
import type { AgentSessionIdentity } from "../types/agent-orchestrator";
import type { AgentSessionsStore } from "./agent-sessions-store";
import { applyWorkflowSessionRecords } from "./agent-orchestrator/session-read-model/agent-session-workflow-records";
import { applyWorkspaceSessionRecords } from "./agent-orchestrator/session-read-model/workspace-session-records";
import { observeStartupPreparation } from "./startup/startup-prepared-handoff";
import type { StartupPresentation } from "./startup/startup-attempt-store";
import { installStartupSessionRepair } from "./startup/repair-startup-session";
import { errorMessage } from "../lib/errors";

type ForkStartupOptions = {
  onAttempt?: (id: string) => void;
  presentation?: StartupPresentation;
};

const requestsByClient = new WeakMap<QueryClient, ReturnType<typeof createForkRequests>>();

export const forkTaskSession = (
  queryClient: QueryClient,
  store: AgentSessionsStore,
  input: AgentWorkflowSessionForkInput,
  options: ForkStartupOptions & { workspaceId: string },
): Promise<AgentWorkflowSessionForkResult> =>
  getForkRequests(queryClient).run(
    sessionForkRequestKey(input.workspaceId, input, input.forkPoint),
    async () => {
      const attempts = connectionOf(queryClient).startupAttempts;
      const id = attempts.begin({
        origin: {
          workspaceId: options.workspaceId,
          runnerId: input.runnerId,
          scope: { kind: "task", taskId: input.sessionScope.taskId, role: input.sessionScope.role },
        },
        label: "Fork task session",
        presentation: options.presentation ?? "notification",
      });
      options.onAttempt?.(id);
      try {
        await observeStartupPreparation(queryClient, input, id).catch((cause) => {
          attempts.rejectBeforeDispatch(id, errorMessage(cause));
          throw cause;
        });
        const result = await attempts.operation(id, (startup) =>
          connectionHost(queryClient).agentSessionWorkflowFork({ ...input, startup }),
        );
        attempts.setSaved(id, {
          state: "saved",
          target: { kind: "task", record: result.record, runtimeSession: result.runtimeSession },
        });
        try {
          const taskId = input.sessionScope.taskId;
          const records = queryClient.getQueryData<AgentSessionRecord[]>(
            agentSessionQueryKeys.list({ workspaceId: input.sessionScope.workspaceId }, taskId),
          );
          // An individual result cannot establish a complete task list that has never loaded.
          if (records)
            updateAgentSessionListQuery(
              queryClient,
              { workspaceId: input.sessionScope.workspaceId },
              {
                taskId,
                agentSessions: [
                  ...records.filter(
                    (record) =>
                      agentSessionIdentityKey(record) !== agentSessionIdentityKey(result.record),
                  ),
                  result.record,
                ],
              },
            );
          const workspaceStore = store.getWorkspaceStore(input.workspaceId);
          workspaceStore?.setSessionCollection((projected) =>
            applyWorkflowSessionRecords({
              projected,
              associationEvidence: projected,
              records: {
                workspaceId: input.sessionScope.workspaceId,
                loadedTaskIds: new Set(),
                records: [
                  { workspaceId: input.sessionScope.workspaceId, taskId, record: result.record },
                ],
              },
            }),
          );
          if (workspaceStore) applyForkSummary(workspaceStore, result.runtimeSession);
        } catch (cause) {
          console.error("Cannot show the forked task session.", cause);
        }
        if (result.syncWarning) attempts.setWarning(id, result.syncWarning);
        if (result.startupProgress?.prepared) await attempts.complete(id);
        else
          attempts.fail(
            id,
            "Session preparation is unconfirmed. Inspect the saved session before you try again.",
            false,
          );
        return result;
      } catch (cause) {
        const attempt = attempts.getAttempt(id);
        if (attempt && !["failed", "canceled"].includes(attempt.status.phase))
          attempts.fail(id, errorMessage(cause), false);
        installStartupSessionRepair(queryClient, store, id);
        throw cause;
      }
    },
  );

export const forkWorkspaceSession = (
  queryClient: QueryClient,
  store: AgentSessionsStore,
  source: AgentSessionIdentity,
  input: WorkspaceSessionForkInput,
  options: ForkStartupOptions = {},
): Promise<WorkspaceSessionForkResult> =>
  getForkRequests(queryClient).run(
    sessionForkRequestKey(input.workspaceId, source, input.forkPoint),
    async () => {
      const attempts = connectionOf(queryClient).startupAttempts;
      const checkout = { runnerId: source.runnerId, workspaceId: input.workspaceId };
      const id = attempts.begin({
        origin: {
          workspaceId: input.workspaceId,
          runnerId: source.runnerId,
          scope: { kind: "workspace", sessionId: input.sessionId },
        },
        label: "Fork workspace session",
        presentation: options.presentation ?? "dialog",
      });
      options.onAttempt?.(id);
      try {
        await observeStartupPreparation(queryClient, checkout, id).catch((cause) => {
          attempts.rejectBeforeDispatch(id, errorMessage(cause));
          throw cause;
        });
        const result = await attempts.operation(id, (startup) =>
          connectionHost(queryClient).workspaceSessionFork({ ...input, startup }),
        );
        attempts.setSaved(id, {
          state: "saved",
          target: {
            kind: "workspace",
            record: result.record,
            runtimeSession: result.runtimeSession,
          },
        });
        try {
          updateWorkspaceSessionQueries(queryClient, input.workspaceId, result.record);
          const workspaceStore = store.getWorkspaceStore(input.workspaceId);
          workspaceStore?.setSessionCollection((projected) =>
            applyWorkspaceSessionRecords(projected, [result.record], input.workspaceId),
          );
          if (workspaceStore) applyForkSummary(workspaceStore, result.runtimeSession);
        } catch (cause) {
          console.error("Cannot show the forked workspace session.", cause);
        }
        if (input.destination.kind === "new_worktree")
          void invalidateRepoBranchesQuery(queryClient, checkout).catch((cause) =>
            console.error("Cannot refresh forked session branches.", cause),
          );
        void invalidateTerminalList(queryClient, {
          kind: "workspace_session",
          workspaceId: input.workspaceId,
          sessionId: result.record.id,
        }).catch((cause) => console.error("Cannot refresh forked session terminals.", cause));
        if (result.syncWarning) attempts.setWarning(id, result.syncWarning);
        if (result.startupProgress?.prepared) await attempts.complete(id);
        else
          attempts.fail(
            id,
            "Session preparation is unconfirmed. Inspect the saved session before you try again.",
            false,
          );
        return result;
      } catch (cause) {
        const attempt = attempts.getAttempt(id);
        if (attempt && !["failed", "canceled"].includes(attempt.status.phase))
          attempts.fail(id, errorMessage(cause), false);
        installStartupSessionRepair(queryClient, store, id);
        throw cause;
      }
    },
  );

export const sessionForkRequestKey = (
  workspaceId: string,
  source: AgentSessionIdentity,
  point: AgentSessionForkPoint,
): string => JSON.stringify([workspaceId, agentSessionIdentityKey(source), point.messageId]);

export const useSessionForkRequests = (queryClient: QueryClient): ReadonlySet<string> => {
  const requests = getForkRequests(queryClient);
  return useSyncExternalStore(requests.subscribe, requests.getSnapshot, requests.getSnapshot);
};

const applyForkSummary = (store: AgentSessionsStore, summary: AgentSessionControlSummary): void => {
  store.updateSession(summary, (session) =>
    session.livePresence === "present"
      ? session
      : {
          ...session,
          status: summary.status,
          startedAt: summary.startedAt,
          selectedModel: summary.model ?? session.selectedModel,
        },
  );
};

const createForkRequests = () => {
  const pending = new Map<string, Promise<unknown>>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlySet<string> = new Set();
  const publish = () => {
    snapshot = new Set(pending.keys());
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    run: <T>(key: string, perform: () => Promise<T>): Promise<T> => {
      const existing = pending.get(key);
      if (existing) {
        // SAFETY: Each key identifies one reply and operation, so its callers share a result type.
        return existing as Promise<T>;
      }
      const request = Promise.resolve()
        .then(perform)
        .finally(() => {
          pending.delete(key);
          publish();
        });
      pending.set(key, request);
      publish();
      return request;
    },
  };
};

const getForkRequests = (queryClient: QueryClient) => {
  let requests = requestsByClient.get(queryClient);
  if (!requests) {
    requests = createForkRequests();
    requestsByClient.set(queryClient, requests);
  }
  return requests;
};

export const profileAllowsFork = (
  source: Pick<AgentSessionIdentity, "runtimeKind">,
  profileId: string | null | undefined,
  profiles: readonly RuntimeProfileEntry[],
): boolean => {
  if (source.runtimeKind !== "antigravity") return true;
  const id = resolveRuntimeProfileId(source.runtimeKind, profileId);
  const profile = profiles.find((entry) => entry.id === id && !entry.removed);
  return runtimeDescriptorForProfile(ANTIGRAVITY_RUNTIME_DESCRIPTOR, profile?.status).capabilities
    .sessionLifecycle.supportsSessionFork;
};

export const useReplyForkSupport = (
  source: AgentSessionIdentity | null,
  profileId: string | undefined,
): boolean => {
  const profiles = useHostRuntimeProfiles();
  return (
    use(SideChatContext)?.kind !== "delegated" &&
    source !== null &&
    profileAllowsFork(source, profileId, profiles)
  );
};
