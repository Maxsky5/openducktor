import { useRunners } from "../../../queries/runners";
import { runnerBlockReason } from "../../../connection/runner-selection";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentSessionLiveAttachInput,
  TaskCompletionObservation,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { agentSessionRefKey, runnerWorkspaceKey } from "@openducktor/core";
import type { HostClient } from "@openducktor/host-client";
import type { QueryClient } from "@tanstack/react-query";
import type { MutableRefObject } from "react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { errorMessage } from "../../../lib/errors";
import type { ClientFeedback } from "../../../platform/client-feedback";
import type { AgentMessageQueuesStore } from "../../agent-message-queues-store";
import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import {
  type AgentSessionCollection,
  getAgentSession,
  replaceAgentSession,
  retainRunnerSessions,
} from "../../agent-session-collection";
import type { AgentSessionsStore } from "../../agent-sessions-store";
import type { AgentSessionReadPort } from "../../../queries/agent-sessions";
import {
  loadAgentSessionListsFromQuery,
  normalizeAgentSessionTaskIds,
  retryAgentSessionListQueries,
} from "../../../queries/agent-sessions";
import { workspaceSessionListQueryOptions } from "../../../queries/workspace-sessions";
import { agentSessionHistoryQueryKeys } from "../../../queries/agent-session-history";
import { getSessionHistoryFreshnessTracker } from "../../../queries/agent-session-history-freshness-tracker";
import {
  invalidateReportedRuntimeCatalog,
  runtimeCatalogQueryKeys,
  showPartialRuntimeCatalog,
} from "../../../queries/runtime-catalog";
import { invalidateAgentAssetReadsOfRuntime } from "../../../agent-assets/agent-asset-queries";
import type { AgentSessionIdentity } from "../../../types/agent-orchestrator";
import {
  type AgentSessionReadModelLoadState,
  currentAgentSessionReadModelLoadState,
  failedAgentSessionReadModelLoadState,
  sessionReadModelLoadStates,
  unresolvedLiveStreamFailure,
  loadingAgentSessionReadModelLoadState,
  readyAgentSessionReadModelLoadState,
  unavailableAgentSessionReadModelLoadState,
} from "../../../types/agent-session-read-model";
import type { AgentSessionReadModelStateContextValue } from "../../../types/session-slices";
import type { AgentSessionTransientFault } from "../../../types/agent-session-transient-fault";
import type { AgentSessionTranscriptEventConsumer } from "../events/session-transcript-events";
import { confirmsSessionActivity } from "../session-read-model/agent-session-live-activity";
import {
  loseRunnerCoverage,
  markSessionHistoriesStale,
  markSessionHistoriesUnverified,
  markSessionHistoryStale,
} from "../history/session-history-freshness";
import {
  applyAgentSessionLiveDelta,
  buildAgentSessionLiveCollection,
  isSettlingLiveSessionSnapshot,
} from "../session-read-model/agent-session-live-projection";
import {
  applyWorkflowSessionRecords,
  type LoadedWorkflowSessionRecords,
  pruneVanishedWorkflowSessions,
} from "../session-read-model/agent-session-workflow-records";
import {
  readCachedTaskSessionRecords,
  toLoadedWorkflowSessionRecords,
  type TaskSessionRecords,
} from "../session-read-model/task-session-records";
import { subagentChat, useSubagentInventory } from "../../../queries/subagents";
import { useSideChatInventory } from "../../../queries/side-chats";
import { applySideChatRecords } from "../session-read-model/side-chat-records";
import { useTaskSessionRecords } from "../session-read-model/use-task-session-records";
import { runOrchestratorSideEffect } from "../support/async-side-effects";
import { createRepoStaleGuard } from "../support/core";
import { useSharedValue } from "../../../lib/use-shared-value";
import {
  workspaceCheckoutMissingMessage,
  onlineWorkspaceRunners,
} from "../../../workspaces/workspace-runner";
import { useWorkspaceSessionRecords } from "../session-read-model/use-workspace-session-records";
import {
  applyWorkspaceSessionRecords,
  reconcileWorkspaceSessionTargetFaults,
  workspaceSessionTargetFaultKey,
} from "../session-read-model/workspace-session-records";

export type AgentSessionLiveFrontendPort = Pick<HostClient, "agentSessionLiveReplyApproval"> & {
  observeAgentSessionLive: (
    input: AgentSessionLiveAttachInput,
    listener: (envelope: AgentSessionLiveEnvelope) => void,
  ) => Promise<() => void>;
};

type UseRepoSessionReadModelArgs = {
  /** The workspace of the sessions. Its live stream belongs to the runner of its checkout. */
  workspace: Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkouts"> | null;
  taskIds: string[];
  isLoadingTasks: boolean;
  currentWorkspaceIdRef: MutableRefObject<string | null>;
  repoEpochRef: MutableRefObject<number>;
  commitSessionCollection: AgentSessionsStore["commitSessionCollection"];
  applyLiveSessionEnvelope: AgentSessionsStore["applyLiveSessionEnvelope"];
  recordHistoryEnvelope: AgentSessionsStore["recordHistoryEnvelope"];
  messageQueues: Pick<
    AgentMessageQueuesStore,
    "replaceWorkspace" | "apply" | "removeAccepted" | "getQueue"
  >;
  liveSessionPort: AgentSessionLiveFrontendPort;
  transcriptEvents: AgentSessionTranscriptEventConsumer;
  queryClient: QueryClient;
  sessionReadPort: AgentSessionReadPort;
  feedback: ClientFeedback;
};

type RunnerSubscription = { instanceId: string | null; stop: () => void };

type TaskRecordApplyState =
  | {
      kind: "ready";
      workspaceId: string;
      taskIdsKey: string;
      records: TaskSessionRecords;
    }
  | {
      kind: "failed";
      workspaceId: string;
      taskIdsKey: string;
      failedAt: "load" | "apply";
      message: string;
    };

type RecordRetryKey = {
  workspaceId: string;
  runnerId: string | undefined;
  retryId: number;
  repoEpoch: number;
  taskIdsKey: string;
};

type RecordRetry = RecordRetryKey &
  ({ kind: "pending" | "loaded" } | { kind: "failed"; message: string });

const faultMessage = (envelope: Extract<AgentSessionLiveEnvelope, { type: "fault" }>): string => {
  if (
    envelope.operation === "workspaceSession.title.sync" ||
    envelope.operation === "workspaceSession.naming"
  )
    return envelope.message;
  return `Live-session observation failed${envelope.operation ? ` during ${envelope.operation}` : ""}: ${envelope.message}`;
};

// A completion alert stays visible after the controller of its workspace unmounts, so the
// connection of the query client keeps the shown IDs for the next controller.
const shownCompletionIdsByClient = new WeakMap<QueryClient, Set<string>>();

const shownCompletionIdsOf = (queryClient: QueryClient): Set<string> => {
  let ids = shownCompletionIdsByClient.get(queryClient);
  if (!ids) {
    ids = new Set();
    shownCompletionIdsByClient.set(queryClient, ids);
  }
  return ids;
};

const taskIdsScopeKey = (taskIds: string[]): string =>
  JSON.stringify(normalizeAgentSessionTaskIds(taskIds));

export const useRepoSessionReadModel = ({
  workspace,
  taskIds,
  isLoadingTasks,
  currentWorkspaceIdRef,
  repoEpochRef,
  commitSessionCollection,
  applyLiveSessionEnvelope,
  recordHistoryEnvelope,
  messageQueues,
  liveSessionPort,
  transcriptEvents,
  queryClient,
  sessionReadPort,
  feedback,
}: UseRepoSessionReadModelArgs): AgentSessionReadModelStateContextValue => {
  const workspaceId = workspace?.workspaceId ?? null;
  const { data: registry } = useRunners();
  const onlineRunners = useSharedValue(
    workspace && registry ? onlineWorkspaceRunners(workspace, registry.runners) : [],
  );
  // The server deletes the sessions of a runner with its registration.
  useEffect(() => {
    if (!registry) return;
    const registered = new Set(registry.runners.map((row) => row.runnerId));
    commitSessionCollection((current) => ({
      collection: retainRunnerSessions(current, registered),
      result: undefined,
    }));
  }, [commitSessionCollection, registry]);
  const subscriptionsRef = useRef(new Map<string, RunnerSubscription>());
  const [runnerStreams, setRunnerStreams] = useState<
    ReadonlyMap<string, AgentSessionReadModelLoadState>
  >(() => new Map());
  const lostCoverageReason = useEffectEvent(
    (runnerId: string) =>
      runnerBlockReason(registry, runnerId, workspace) ??
      "The runner reconnected. Wait for its current session state.",
  );
  const [reloadGeneration, setReloadGeneration] = useState(0);
  const workspaceRecords = useWorkspaceSessionRecords(workspaceId, queryClient, reloadGeneration);
  const { sideChats, ready: inventoryReady } = useSideChatInventory(workspace);
  const { children, ready: childrenReady } = useSubagentInventory(workspace);
  useEffect(() => {
    if (!childrenReady || !workspaceId || currentWorkspaceIdRef.current !== workspaceId) return;
    commitSessionCollection((current) => ({
      collection: applySideChatRecords(current, children, workspaceId, undefined, true),
      result: undefined,
    }));
  }, [commitSessionCollection, currentWorkspaceIdRef, childrenReady, children, workspaceId]);
  useEffect(() => {
    if (!inventoryReady || !workspaceId || currentWorkspaceIdRef.current !== workspaceId) return;
    commitSessionCollection((current) => ({
      collection: applySideChatRecords(current, sideChats, workspaceId),
      result: undefined,
    }));
  }, [commitSessionCollection, currentWorkspaceIdRef, inventoryReady, sideChats, workspaceId]);
  const [sessionFaults, setSessionFaults] = useState<
    ReadonlyMap<string, AgentSessionTransientFault>
  >(() => new Map());
  const updateWorkspaceTargetFaults = useEffectEvent((collection: AgentSessionCollection) => {
    if (!workspaceId) return;
    setSessionFaults((current) =>
      reconcileWorkspaceSessionTargetFaults(
        current,
        collection,
        workspaceRecords.records.data ?? [],
        workspaceId,
      ),
    );
  });
  const applyWorkspaceRecords = useEffectEvent(
    (projected: AgentSessionCollection, previous: AgentSessionCollection) =>
      workspaceRecords.records.data && workspaceId
        ? applyWorkspaceSessionRecords(
            projected,
            workspaceRecords.records.data,
            workspaceId,
            previous,
          )
        : projected,
  );
  // Hydrates the shared session store from the durable query, without copying transcripts.
  useEffect(() => {
    const records = workspaceRecords.records.data;
    if (!records || !workspaceId || currentWorkspaceIdRef.current !== workspaceId) return;
    const collection = commitSessionCollection((current) => {
      const next = applyWorkspaceSessionRecords(current, records, workspaceId);
      return { collection: next, result: next };
    });
    // Check durable target identity after the shared store commit, not during render.
    // react-doctor-disable-next-line react-doctor/no-pass-live-state-to-parent
    updateWorkspaceTargetFaults(collection);
  }, [commitSessionCollection, currentWorkspaceIdRef, workspaceRecords.records.data, workspaceId]);
  const [recordsLoadState, setRecordsLoadState] = useState<AgentSessionReadModelLoadState>(
    unavailableAgentSessionReadModelLoadState,
  );
  const [recordRetry, setRecordRetry] = useState<RecordRetry | null>(null);
  const retryIdRef = useRef(0);
  useLayoutEffect(() => {
    retryIdRef.current += 1;
  }, [workspaceId]);
  const taskRecordApplyRef = useRef<TaskRecordApplyState | null>(null);
  const taskIdsKey = taskIdsScopeKey(taskIds);
  const readCurrentTaskIdsKey = useEffectEvent(() => taskIdsKey);
  const readCurrentTaskIds = useEffectEvent(() => normalizeAgentSessionTaskIds(taskIds));
  const readIsLoadingTasks = useEffectEvent(() => isLoadingTasks);
  const observeLiveSessions = useEffectEvent(
    (
      input: Parameters<AgentSessionLiveFrontendPort["observeAgentSessionLive"]>[0],
      listener: Parameters<AgentSessionLiveFrontendPort["observeAgentSessionLive"]>[1],
    ) => liveSessionPort.observeAgentSessionLive(input, listener),
  );
  const handleTranscriptEvent = useEffectEvent(
    (...args: Parameters<AgentSessionTranscriptEventConsumer["handle"]>) =>
      transcriptEvents.handle(...args),
  );
  const applyLiveEnvelopeToStore = useEffectEvent(applyLiveSessionEnvelope);
  const flushTranscriptSession = useEffectEvent((ref: AgentSessionLiveRef) =>
    transcriptEvents.flushSession(ref),
  );
  const clearSessionFaults = useCallback(() => {
    setSessionFaults((current) => (current.size === 0 ? current : new Map()));
  }, []);
  const recordSessionFault = useCallback(
    (ref: AgentSessionLiveRef, message: string, statusUnavailable = false) => {
      const key = agentSessionRefKey(ref);
      setSessionFaults((current) => {
        const fault = current.get(key);
        if (fault?.message === message && Boolean(fault.statusUnavailable) === statusUnavailable) {
          return current;
        }
        const next = new Map(current);
        next.set(key, statusUnavailable ? { message, statusUnavailable } : { message });
        return next;
      });
    },
    [],
  );
  const clearSessionFault = useCallback((ref: AgentSessionLiveRef, statusConfirmed = true) => {
    const key = agentSessionRefKey(ref);
    setSessionFaults((current) => {
      const fault = current.get(key);
      if (!fault || (!statusConfirmed && fault.statusUnavailable)) {
        return current;
      }
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }, []);
  const getSessionFault = useCallback(
    (session: AgentSessionIdentity | null): AgentSessionTransientFault | null => {
      if (!workspaceId || !session) {
        return null;
      }
      return (
        sessionFaults.get(workspaceSessionTargetFaultKey(workspaceId, session)) ??
        sessionFaults.get(agentSessionRefKey({ workspaceId, ...session })) ??
        null
      );
    },
    [sessionFaults, workspaceId],
  );
  // Commits task records. It throws when a record conflicts with a known session association.
  const commitTaskRecords = useCallback(
    (records: TaskSessionRecords): void => {
      commitSessionCollection((current) => ({
        collection: applyWorkflowSessionRecords({
          projected: current,
          records: toLoadedWorkflowSessionRecords(records),
          associationEvidence: current,
        }),
        result: undefined,
      }));
    },
    [commitSessionCollection],
  );
  const publishTaskRecordFailure = useCallback(
    (failedWorkspaceId: string, message: string): void => {
      setRecordsLoadState(
        failedAgentSessionReadModelLoadState(failedWorkspaceId, message, "task-records"),
      );
    },
    [],
  );
  const failTaskRecordApply = useCallback(
    ({
      workspaceId: recordsWorkspaceId,
      taskIdsKey,
      cause,
    }: {
      workspaceId: string;
      taskIdsKey: string;
      cause: unknown;
    }): void => {
      const message = `Failed to reconcile task session records for workspace '${recordsWorkspaceId}': ${errorMessage(cause)}`;
      taskRecordApplyRef.current = {
        kind: "failed",
        workspaceId: recordsWorkspaceId,
        taskIdsKey,
        failedAt: "apply",
        message,
      };
      publishTaskRecordFailure(recordsWorkspaceId, message);
    },
    [publishTaskRecordFailure],
  );
  // Applies the records of every task in the current set, so the task records become ready.
  const applyTaskRecords = useCallback(
    (records: TaskSessionRecords): boolean => {
      const taskIdsKey = taskIdsScopeKey(records.taskIds);
      try {
        commitTaskRecords(records);
      } catch (error: unknown) {
        failTaskRecordApply({
          workspaceId: records.workspaceId,
          taskIdsKey,
          cause: error,
        });
        return false;
      }
      taskRecordApplyRef.current = {
        kind: "ready",
        workspaceId: records.workspaceId,
        taskIdsKey,
        records,
      };
      setRecordsLoadState((current) =>
        current.kind === "ready" && current.workspaceId === records.workspaceId
          ? current
          : readyAgentSessionReadModelLoadState(records.workspaceId),
      );
      return true;
    },
    [commitTaskRecords, failTaskRecordApply],
  );
  const restartObservations = useCallback((runnerId?: string) => {
    const subscriptions = subscriptionsRef.current;
    for (const [id, subscription] of subscriptions) {
      if (runnerId && runnerId !== id) continue;
      subscription.stop();
      subscriptions.delete(id);
    }
    setReloadGeneration((current) => current + 1);
  }, []);
  const reloadSessionReadModel = useCallback(
    (runnerId?: string) => {
      const retryId = retryIdRef.current + 1;
      retryIdRef.current = retryId;
      if (!workspaceId) return;
      const repoEpoch = repoEpochRef.current;
      const retryTaskIds = normalizeAgentSessionTaskIds(taskIds);
      const retryKey: RecordRetryKey = {
        retryId,
        workspaceId,
        runnerId,
        repoEpoch,
        taskIdsKey,
      };
      const taskRecordState = taskRecordApplyRef.current;
      const retriesApplyFailure =
        taskRecordState?.kind === "failed" &&
        taskRecordState.workspaceId === workspaceId &&
        taskRecordState.failedAt === "apply";
      const isCurrentRetry = (): boolean =>
        retryIdRef.current === retryId &&
        currentWorkspaceIdRef.current === workspaceId &&
        repoEpochRef.current === repoEpoch;
      setRecordRetry(retriesApplyFailure ? { ...retryKey, kind: "pending" } : null);
      setRecordsLoadState((current) =>
        current.kind === "failed" ? loadingAgentSessionReadModelLoadState(workspaceId) : current,
      );
      // Query exposes the chat error separately. Wait for its result before the new snapshot,
      // but do not classify a chat failure as a failed task-record retry.
      const workspaceRetry = queryClient
        .fetchQuery({
          ...workspaceSessionListQueryOptions(workspaceId),
          staleTime: 0,
        })
        .catch(() => undefined);
      const taskRetry = retriesApplyFailure
        ? loadAgentSessionListsFromQuery(queryClient, { workspaceId }, retryTaskIds, {
            forceFresh: true,
            readPort: sessionReadPort,
          })
        : retryAgentSessionListQueries(queryClient, { workspaceId }, retryTaskIds, sessionReadPort);
      void Promise.all([workspaceRetry, taskRetry]).then(
        () => {
          if (!isCurrentRetry()) return;
          if (retriesApplyFailure) setRecordRetry({ ...retryKey, kind: "loaded" });
          else restartObservations(runnerId);
        },
        (cause: unknown) => {
          if (!isCurrentRetry()) return;
          const message = `Failed to retry task session records for workspace '${workspaceId}': ${errorMessage(cause)}`;
          if (retriesApplyFailure) setRecordRetry({ ...retryKey, kind: "failed", message });
          else publishTaskRecordFailure(workspaceId, message);
        },
      );
    },
    [
      currentWorkspaceIdRef,
      publishTaskRecordFailure,
      queryClient,
      repoEpochRef,
      restartObservations,
      sessionReadPort,
      taskIds,
      taskIdsKey,
      workspaceId,
    ],
  );
  const taskRecords = useTaskSessionRecords({
    workspaceId,
    taskIds,
    enabled: !isLoadingTasks,
    queryClient,
    readPort: sessionReadPort,
  });

  // Synchronizes an async query lifecycle with the parent-owned session read model.
  // react-doctor-disable-next-line react-doctor/no-derived-state-effect
  useEffect(() => {
    if (!workspaceId) {
      return;
    }
    // Only the complete set makes the task records ready.
    if (taskRecords.kind !== "ready" && taskRecords.loaded) {
      try {
        // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent, react-doctor/no-pass-live-state-to-parent
        commitTaskRecords(taskRecords.loaded);
      } catch (error: unknown) {
        failTaskRecordApply({
          workspaceId,
          taskIdsKey: readCurrentTaskIdsKey(),
          cause: error,
        });
        return;
      }
    }
    if (taskRecords.kind === "loading") {
      // A new task set must hydrate before it can establish which sessions still exist.
      const applied = taskRecordApplyRef.current;
      if (applied?.workspaceId === workspaceId && applied.taskIdsKey !== readCurrentTaskIdsKey()) {
        setRecordsLoadState((current) =>
          current.kind === "loading" && current.workspaceId === workspaceId
            ? current
            : loadingAgentSessionReadModelLoadState(workspaceId),
        );
      }
      return;
    }
    if (taskRecords.kind === "failed") {
      const message = `Failed to load task session records for workspace '${workspaceId}': ${errorMessage(
        taskRecords.error,
      )}`;
      taskRecordApplyRef.current = {
        kind: "failed",
        workspaceId,
        taskIdsKey: readCurrentTaskIdsKey(),
        failedAt: "load",
        message,
      };
      publishTaskRecordFailure(workspaceId, message);
      return;
    }

    // This is the sole task-query-to-session-store write path.
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent, react-doctor/no-pass-live-state-to-parent
    applyTaskRecords(taskRecords.records);
  }, [
    applyTaskRecords,
    commitTaskRecords,
    currentWorkspaceIdRef,
    failTaskRecordApply,
    publishTaskRecordFailure,
    repoEpochRef,
    taskRecords,
    workspaceId,
  ]);

  // react-doctor-disable-next-line react-doctor/no-derived-state-effect
  useEffect(() => {
    if (!recordRetry) {
      return;
    }
    const retryIsCurrent =
      recordRetry.retryId === retryIdRef.current &&
      recordRetry.workspaceId === workspaceId &&
      recordRetry.repoEpoch === repoEpochRef.current;
    if (!retryIsCurrent) {
      // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
      setRecordRetry(null);
      return;
    }
    if (recordRetry.kind === "pending") return;
    if (recordRetry.kind === "failed" && recordRetry.taskIdsKey === taskIdsKey) {
      // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
      setRecordRetry(null);
      taskRecordApplyRef.current = {
        kind: "failed",
        workspaceId: recordRetry.workspaceId,
        taskIdsKey: recordRetry.taskIdsKey,
        failedAt: "apply",
        message: recordRetry.message,
      };
      publishTaskRecordFailure(recordRetry.workspaceId, recordRetry.message);
      return;
    }
    if (taskRecords.kind === "loading") {
      return;
    }
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
    setRecordRetry(null);
    if (taskRecords.kind === "failed" || !workspaceId) {
      return;
    }
    const lastApply = taskRecordApplyRef.current;
    const recordsAreCurrent =
      lastApply?.kind === "ready" &&
      lastApply.workspaceId === workspaceId &&
      lastApply.records === taskRecords.records;
    let recordsApplied = recordsAreCurrent;
    if (!recordsApplied) {
      // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent, react-doctor/no-pass-live-state-to-parent
      recordsApplied = applyTaskRecords(taskRecords.records);
    }
    if (recordsApplied) {
      restartObservations(recordRetry.runnerId);
    }
  }, [
    applyTaskRecords,
    publishTaskRecordFailure,
    repoEpochRef,
    taskIdsKey,
    recordRetry,
    restartObservations,
    taskRecords,
    workspaceId,
  ]);

  useEffect(() => {
    if (!workspaceId) {
      return;
    }
    return () => transcriptEvents.close();
  }, [
    commitSessionCollection,
    currentWorkspaceIdRef,
    queryClient,
    repoEpochRef,
    transcriptEvents,
    workspaceId,
  ]);

  const checkoutMissingMessage =
    workspace && !workspace.checkouts.length
      ? workspaceCheckoutMissingMessage(workspace.workspaceName)
      : null;

  useEffect(() => {
    const subscriptions = subscriptionsRef.current;
    clearSessionFaults();
    return () => {
      for (const { stop } of subscriptions.values()) stop();
      subscriptions.clear();
    };
  }, [clearSessionFaults, commitSessionCollection, queryClient, workspaceId]);

  // Keep the subscriptions of runners whose instances did not change.
  useEffect(() => {
    if (!workspaceId) return;
    const subscriptions = subscriptionsRef.current;
    const markHistories = (
      runnerId: string,
      mark: (collection: AgentSessionCollection, runnerId: string) => AgentSessionCollection,
      refetchType: "active" | "none",
    ) => {
      const filters = {
        queryKey: agentSessionHistoryQueryKeys.workspace({ workspaceId, runnerId }),
      };
      const cancelledReads = queryClient.cancelQueries(filters);
      commitSessionCollection((current) => ({
        collection: mark(current, runnerId),
        result: undefined,
      }));
      runOrchestratorSideEffect(
        "session-history-invalidate",
        cancelledReads.then(() => queryClient.invalidateQueries({ ...filters, refetchType })),
        { tags: { workspaceId, runnerId } },
      );
    };
    for (const [runnerId, subscription] of subscriptions) {
      if (
        onlineRunners.some(
          (row) => row.runnerId === runnerId && row.instanceId === subscription.instanceId,
        )
      )
        continue;
      subscription.stop();
      subscriptions.delete(runnerId);
      const reason = lostCoverageReason(runnerId);
      markHistories(runnerId, (current, id) => loseRunnerCoverage(current, id, reason), "none");
    }

    const retained = new Set(subscriptions.keys());
    setRunnerStreams((current) => {
      const next = new Map<string, AgentSessionReadModelLoadState>();
      for (const { runnerId } of onlineRunners) {
        const previous = current.get(runnerId);
        if (previous && previous.kind !== "unavailable" && previous.workspaceId === workspaceId) {
          if (retained.has(runnerId)) {
            next.set(runnerId, previous);
            continue;
          }
          const failure = unresolvedLiveStreamFailure(previous);
          if (failure !== null) {
            next.set(runnerId, { kind: "loading", workspaceId, liveStreamFailure: failure });
            continue;
          }
        }
        next.set(runnerId, loadingAgentSessionReadModelLoadState(workspaceId));
      }
      return next;
    });
    const isRepoStale = createRepoStaleGuard({
      workspaceId,
      repoEpochRef,
      currentWorkspaceIdRef,
    });
    const readLoadedWorkflowRecords = (): LoadedWorkflowSessionRecords | null => {
      // An empty task list that is still loading proves nothing about task records.
      if (readIsLoadingTasks()) {
        return null;
      }
      const cached = readCachedTaskSessionRecords(
        queryClient,
        { workspaceId },
        readCurrentTaskIds(),
      );
      if (cached) {
        return toLoadedWorkflowSessionRecords(cached);
      }
      const current = taskRecordApplyRef.current;
      if (!current || current.workspaceId !== workspaceId || current.kind !== "ready") {
        return null;
      }
      // Records applied for a prior task set are stale: the current set stays
      // unloaded until its own read succeeds, so it cannot prove deletion.
      if (current.taskIdsKey !== readCurrentTaskIdsKey()) {
        return null;
      }
      return toLoadedWorkflowSessionRecords(current.records);
    };
    // Snapshot commits and task refreshes apply the full record pass.
    const applyLoadedRecords = (
      projected: AgentSessionCollection,
      associationEvidence: AgentSessionCollection,
    ): AgentSessionCollection => {
      const workflowRecords = readLoadedWorkflowRecords();
      return workflowRecords
        ? applyWorkflowSessionRecords({
            projected,
            records: workflowRecords,
            associationEvidence,
            existingSelectedModelSource: "current",
          })
        : projected;
    };
    // Ordered deltas only drop vanished workflow sessions. They never rewrite
    // saved fields, which can be fresher in memory than in the record cache.
    const pruneVanishedWorkflowRecords = (
      projected: AgentSessionCollection,
    ): AgentSessionCollection => {
      const workflowRecords = readLoadedWorkflowRecords();
      return workflowRecords
        ? pruneVanishedWorkflowSessions({ projected, records: workflowRecords })
        : projected;
    };
    // Snapshot and ownership changes can introduce approvals or target faults.
    const commitProjected = (
      project: (current: AgentSessionCollection) => AgentSessionCollection,
    ): void => {
      const committed = commitSessionCollection((current) => {
        const collection = project(current);
        return { collection, result: collection };
      });
      updateWorkspaceTargetFaults(committed);
    };
    const commitTranscriptActivity = (
      envelope: Extract<AgentSessionLiveEnvelope, { type: "transcript_event" }>,
    ): void => {
      commitSessionCollection((current) => ({
        collection: applyAgentSessionLiveDelta({ current, envelope }),
        result: undefined,
      }));
    };
    const observeRunner = (workspaceRunnerId: string) => {
      let cancelled = false;
      let unsubscribe: (() => void) | undefined;
      const isStaleRepoOperation = () => cancelled || isRepoStale();
      const publish = (next: AgentSessionReadModelLoadState) => {
        setRunnerStreams((current) => {
          if (next.kind === "ready" && current.get(workspaceRunnerId)?.kind === "ready")
            return current;
          return new Map(current).set(workspaceRunnerId, next);
        });
      };
      const liveScope = { runnerId: workspaceRunnerId, workspaceId };
      setSessionFaults((current) => {
        if (!current.size) return current;
        const prefix = `${runnerWorkspaceKey(liveScope)}|`;
        const next = new Map([...current].filter(([key]) => !key.startsWith(prefix)));
        return next.size === current.size ? current : next;
      });
      let hasSnapshot = false;
      const failObservation = (message: string): void => {
        if (!isStaleRepoOperation()) {
          markHistories(workspaceRunnerId, markSessionHistoriesStale, "active");
          publish(failedAgentSessionReadModelLoadState(workspaceId, message, "live-stream"));
        }
      };
      const markScopedHistoryStale = (ref: AgentSessionLiveRef): void => {
        commitSessionCollection((current) => {
          let collection = current;
          let session = getAgentSession(current, ref);
          const visited = new Set<string>();
          while (session && !visited.has(agentSessionIdentityKey(session))) {
            visited.add(agentSessionIdentityKey(session));
            collection = replaceAgentSession(collection, markSessionHistoryStale(session));
            session = session.liveParentExternalSessionId
              ? getAgentSession(current, {
                  ...session,
                  externalSessionId: session.liveParentExternalSessionId,
                })
              : null;
          }
          return { collection, result: undefined };
        });
      };
      const commitInitialSnapshot = (
        envelope: Extract<AgentSessionLiveEnvelope, { type: "snapshot" }>,
      ): void => {
        // After a coverage gap, the snapshot settles each loaded transcript: it stays loaded, or it
        // is stale when its session can have new messages.
        if (
          envelope.isConnectionSnapshot &&
          (envelope.historyReplayGap ||
            !getSessionHistoryFreshnessTracker(queryClient).isWorkspaceObserved(liveScope))
        )
          markHistories(workspaceRunnerId, markSessionHistoriesUnverified, "active");
        commitProjected((current) => {
          const registered = applyWorkspaceRecords(applyLoadedRecords(current, current), current);
          const projected = buildAgentSessionLiveCollection({
            current: registered,
            snapshots: envelope.sessions,
            runnerId: workspaceRunnerId,
          });
          return applyWorkspaceRecords(applyLoadedRecords(projected, current), current);
        });
        hasSnapshot = true;
        if (!isStaleRepoOperation()) publish(readyAgentSessionReadModelLoadState(workspaceId));
      };
      const shownCompletionIds = shownCompletionIdsOf(queryClient);
      const completionPrefix = `task-completion:${JSON.stringify([workspaceId, workspaceRunnerId])}:`;
      const completionMatchesWorkspace = (observation: TaskCompletionObservation): boolean =>
        observation.workspaceId === workspaceId && observation.runnerId === workspaceRunnerId;
      const projectCompletion = (observation: TaskCompletionObservation) => {
        if (!completionMatchesWorkspace(observation)) return;
        const id = `${completionPrefix}${observation.taskId}`;
        if (observation.failure) {
          shownCompletionIds.add(id);
          feedback.show("error", "Could not complete task", {
            id,
            description: `Task ${observation.taskId}: ${observation.failure.message} ${observation.failure.nextAction}`,
            duration: Infinity,
          });
        } else {
          shownCompletionIds.delete(id);
          feedback.dismiss(id);
        }
      };
      const applyEnvelope = (envelope: AgentSessionLiveEnvelope): void => {
        if (isStaleRepoOperation()) {
          return;
        }
        if (envelope.type === "snapshot") {
          const completions = (envelope.taskCompletions ?? []).filter(completionMatchesWorkspace);
          const currentIds = new Set(
            completions.map(({ taskId }) => `${completionPrefix}${taskId}`),
          );
          for (const id of shownCompletionIds) {
            if (id.startsWith(completionPrefix) && !currentIds.has(id)) {
              shownCompletionIds.delete(id);
              feedback.dismiss(id);
            }
          }
          for (const observation of completions) projectCompletion(observation);
          messageQueues.replaceWorkspace(liveScope, envelope.messageQueues);
          applyLiveEnvelopeToStore(envelope);
          commitInitialSnapshot(envelope);
          return;
        }
        if (envelope.type === "task_completion_updated") {
          projectCompletion(envelope.observation);
          return;
        }
        if (envelope.type === "runtime_notice") {
          feedback.show("warning", "Runtime warning", { description: envelope.message });
          return;
        }
        if (envelope.type === "fault") {
          const message = faultMessage(envelope);
          if (envelope.ref) {
            const ref = envelope.ref;
            markScopedHistoryStale(ref);
            recordSessionFault(ref, message, envelope.statusUnavailable === true);
            if (envelope.statusUnavailable) {
              commitProjected((current) => {
                const session = getAgentSession(current, ref);
                return session
                  ? replaceAgentSession(current, {
                      ...session,
                      statusUnavailableReason: session.statusUnavailableReason ?? message,
                    })
                  : current;
              });
            }
          } else {
            failObservation(message);
          }
          return;
        }
        if (!hasSnapshot) {
          failObservation(
            `Live-session observation delivered '${envelope.type}' before its initial snapshot.`,
          );
          return;
        }
        if (envelope.type === "subagent_run_changed") return;
        if (envelope.type === "subagent_link_changed") {
          if (envelope.workspaceId === workspaceId)
            commitProjected((current) =>
              applySideChatRecords(
                current,
                envelope.link ? [subagentChat(envelope.link)] : [],
                workspaceId,
                envelope.subagentId,
                true,
              ),
            );
          return;
        }
        if (envelope.type === "side_chat_record_changed") {
          // Register the new owner before this stream batch can deliver its first transcript event.
          if (envelope.workspaceId === workspaceId) {
            commitProjected((current) =>
              applySideChatRecords(
                current,
                envelope.record ? [envelope.record] : [],
                workspaceId,
                envelope.id,
              ),
            );
          }
          return;
        }
        if (envelope.type === "task_session_records_updated") {
          if (envelope.workspaceId !== workspaceId) return;
          // The store keeps the newest live state, so a later commit that adds the session uses it.
          if (envelope.liveSession) {
            applyLiveEnvelopeToStore({ type: "session_upsert", session: envelope.liveSession });
          }
          commitProjected((current) => {
            const owned = applyWorkflowSessionRecords({
              projected: current,
              associationEvidence: current,
              records: {
                workspaceId: envelope.workspaceId,
                loadedTaskIds: new Set([envelope.taskId]),
                records: envelope.agentSessions.map((record) => ({
                  workspaceId: envelope.workspaceId,
                  taskId: envelope.taskId,
                  record,
                })),
              },
            });
            return envelope.liveSession
              ? applyAgentSessionLiveDelta({
                  current: owned,
                  envelope: { type: "session_upsert", session: envelope.liveSession },
                })
              : owned;
          });
          return;
        }
        if (
          envelope.type === "session_operation_updated" ||
          envelope.type === "submission_acknowledged" ||
          envelope.type === "usage_limit_auto_resume_updated"
        ) {
          applyLiveEnvelopeToStore(envelope);
          commitProjected((current) => current);
          return;
        }
        if (envelope.type === "session_upsert" || envelope.type === "session_removed") {
          applyLiveEnvelopeToStore(envelope);
          const upsert = envelope.type === "session_upsert";
          clearSessionFault(
            upsert ? envelope.session.ref : envelope.ref,
            !upsert || !envelope.session.statusUnavailableReason,
          );
          if (upsert && isSettlingLiveSessionSnapshot(envelope.session)) {
            // Apply the session's queued transcript events first, so a settled snapshot
            // cannot render an unfinished last turn.
            flushTranscriptSession(envelope.session.ref);
          }
          commitProjected((current) =>
            applyWorkspaceRecords(
              pruneVanishedWorkflowRecords(applyAgentSessionLiveDelta({ current, envelope })),
              current,
            ),
          );
          return;
        }
        if (envelope.type === "transcript_event") {
          clearSessionFault(
            envelope.event.sessionRef,
            envelope.provenance !== "baseline" && confirmsSessionActivity(envelope.event),
          );
          commitTranscriptActivity(envelope);
          handleTranscriptEvent(envelope.event, envelope.provenance);
          // An accepted message leaves its queue after it joins the transcript, in the same step. The
          // contract gives no submission ID to a pending message.
          if (envelope.event.type === "user_message" && envelope.event.submissionId) {
            messageQueues.removeAccepted(envelope.event.sessionRef, envelope.event.submissionId);
          }
          return;
        }
        if (envelope.type === "message_queue_updated") {
          messageQueues.apply(envelope.queue);
          const queue = messageQueues.getQueue(envelope.queue.target);
          if (queue) {
            applyLiveEnvelopeToStore({ type: "message_queue_updated", queue });
            commitProjected((current) => current);
          }
          return;
        }
        if (envelope.type === "runtime_catalog_partial") {
          showPartialRuntimeCatalog(queryClient, envelope.scope, envelope.catalog);
          return;
        }
        if (
          envelope.type !== "catalog_invalidated" &&
          envelope.type !== "slash_command_catalog_updated"
        )
          return;
        // Claude derives skills from its slash commands, so that update also needs the whole catalog.
        const { runtimeKind } = envelope.scope;
        const tags = { workspaceId: envelope.scope.workspaceId, runtimeKind };
        if (envelope.type === "catalog_invalidated") {
          runOrchestratorSideEffect(
            "agent-session-live-invalidate-agent-assets",
            invalidateAgentAssetReadsOfRuntime(queryClient, runtimeKind),
            { tags },
          );
        }
        runOrchestratorSideEffect(
          "agent-session-live-invalidate-catalog",
          envelope.type === "slash_command_catalog_updated"
            ? invalidateReportedRuntimeCatalog(queryClient, envelope.scope)
            : queryClient.invalidateQueries({
                queryKey: runtimeCatalogQueryKeys.runtimeCatalogScope(envelope.scope),
              }),
          { tags },
        );
      };
      const reportEnvelopeFailure = (envelope: AgentSessionLiveEnvelope, cause: unknown): void => {
        if (envelope.type === "session_upsert") {
          recordSessionFault(
            envelope.session.ref,
            `Failed to apply live-session update: ${errorMessage(cause)}`,
          );
          return;
        }
        if (envelope.type === "snapshot") {
          failObservation(
            `Failed to apply initial live-session snapshot for workspace '${workspaceId}': ${errorMessage(cause)}`,
          );
          return;
        }
        failObservation(
          `Failed to apply live-session '${envelope.type}' event for workspace '${workspaceId}': ${errorMessage(cause)}`,
        );
      };

      void observeLiveSessions(liveScope, (envelope) => {
        if (isStaleRepoOperation()) {
          return;
        }
        try {
          applyEnvelope(envelope);
          recordHistoryEnvelope(envelope);
        } catch (error: unknown) {
          reportEnvelopeFailure(envelope, error);
        }
      })
        .then((stopObserving) => {
          if (isStaleRepoOperation()) {
            stopObserving();
            return;
          }
          unsubscribe = stopObserving;
        })
        .catch((error) => {
          failObservation(
            `Failed to observe live sessions for workspace '${workspaceId}': ${errorMessage(error)}`,
          );
        });
      return () => {
        cancelled = true;
        unsubscribe?.();
      };
    };

    for (const { runnerId, instanceId } of onlineRunners) {
      if (subscriptions.has(runnerId)) continue;
      subscriptions.set(runnerId, { instanceId, stop: observeRunner(runnerId) });
    }
  }, [
    commitSessionCollection,
    recordHistoryEnvelope,
    currentWorkspaceIdRef,
    feedback,
    messageQueues,
    queryClient,
    reloadGeneration,
    repoEpochRef,
    clearSessionFault,
    recordSessionFault,
    workspaceId,
    onlineRunners,
  ]);

  const loadStates = useMemo(() => {
    if (workspaceId && checkoutMissingMessage) {
      return {
        sessionReadModelLoadState: failedAgentSessionReadModelLoadState(
          workspaceId,
          checkoutMissingMessage,
          "live-stream",
        ),
      };
    }
    const records = currentAgentSessionReadModelLoadState({ workspaceId, state: recordsLoadState });
    // Applying a different task set cannot finish an explicit retry of a failed commit.
    const waitingForRetry =
      records.kind === "ready" && recordRetry?.workspaceId === records.workspaceId;
    return sessionReadModelLoadStates(
      waitingForRetry ? loadingAgentSessionReadModelLoadState(records.workspaceId) : records,
      runnerStreams,
    );
  }, [workspaceId, recordsLoadState, runnerStreams, checkoutMissingMessage, recordRetry]);
  return useMemo(
    () => ({
      ...loadStates,
      workspaceSessionRecordsError:
        workspaceId !== null
          ? workspaceRecords.records.error
            ? `Failed to load workspace session records: ${errorMessage(workspaceRecords.records.error)}`
            : workspaceRecords.subscriptionError
          : null,
      reloadSessionReadModel,
      getSessionFault,
    }),
    [
      loadStates,
      getSessionFault,
      reloadSessionReadModel,
      workspaceRecords.subscriptionError,
      workspaceRecords.records.error,
      workspaceId,
    ],
  );
};
