import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentSessionLiveAttachInput,
  TaskCompletionObservation,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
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
  failedTaskRecordsLoadState,
  loadingAgentSessionReadModelLoadState,
  readyAgentSessionReadModelLoadState,
  unavailableAgentSessionReadModelLoadState,
} from "../../../types/agent-session-read-model";
import type { AgentSessionTransientFault } from "../../../types/agent-session-transient-fault";
import type { AgentSessionTranscriptEventConsumer } from "../events/session-transcript-events";
import { confirmsSessionActivity } from "../session-read-model/agent-session-live-activity";
import {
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
import { useWorkspaceCheckout } from "../../../workspaces/use-workspace-checkout";
import { workspaceCheckoutMissingMessage } from "../../../workspaces/workspace-runner";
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
  workspace: Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkout"> | null;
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

export type RepoSessionReadModelState = {
  sessionReadModelLoadState: AgentSessionReadModelLoadState;
  workspaceSessionRecordsError: string | null;
  reloadSessionReadModel: () => void;
  getSessionFault: (session: AgentSessionIdentity | null) => AgentSessionTransientFault | null;
};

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
  retryId: number;
  repoEpoch: number;
  taskIdsKey: string;
};

type RecordRetryResult = RecordRetryKey &
  ({ kind: "loaded" } | { kind: "failed"; message: string });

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

type LiveStreamFailure = { readonly workspaceId: string; readonly message: string };

const liveStreamFailureOf = (
  failure: MutableRefObject<LiveStreamFailure | null>,
  workspaceId: string,
): string | null => (failure.current?.workspaceId === workspaceId ? failure.current.message : null);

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
}: UseRepoSessionReadModelArgs): RepoSessionReadModelState => {
  const workspaceId = workspace?.workspaceId ?? null;
  const checkout = useWorkspaceCheckout(workspace);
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
  const [sessionReadModelLoadState, setSessionReadModelLoadState] =
    useState<AgentSessionReadModelLoadState>(unavailableAgentSessionReadModelLoadState);
  const [recordRetryResult, setRecordRetryResult] = useState<RecordRetryResult | null>(null);
  // The last live-stream failure stays until a snapshot confirms the live state again, also
  // through the loading window of a retry.
  const [unconfirmedLiveFailure, setUnconfirmedLiveFailure] = useState<LiveStreamFailure | null>(
    null,
  );
  const retryIdRef = useRef(0);
  useLayoutEffect(() => {
    retryIdRef.current += 1;
  }, [workspaceId]);
  const taskRecordApplyRef = useRef<TaskRecordApplyState | null>(null);
  // An unresolved live-stream failure survives task-record results and the restart of the
  // observation, so neither can report a broken stream as healthy. Only a fresh snapshot of the
  // same repository clears it.
  const liveStreamFailureRef = useRef<LiveStreamFailure | null>(null);
  // Marks a loading window created by demoting a stale-scope failure, so its
  // own success can end it without promoting unrelated loading windows.
  const demotedStaleFailureRef = useRef(false);
  // Marks a loading window created when a healthy snapshot clears a public
  // live failure before the current task-record scope finishes hydrating.
  const recoveredLiveFailureRef = useRef(false);
  // Marks a loading window where the initial snapshot arrived before the
  // current task-record scope hydrated, so that hydration ends it.
  const snapshotAwaitsRecordsRef = useRef(false);
  const initialLiveSnapshotReceivedRef = useRef(false);
  const taskIdsKey = taskIdsScopeKey(taskIds);
  const readReloadGeneration = useEffectEvent(() => reloadGeneration);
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
      setSessionReadModelLoadState(
        failedTaskRecordsLoadState({
          workspaceId: failedWorkspaceId,
          message,
          liveStreamFailure: liveStreamFailureOf(liveStreamFailureRef, failedWorkspaceId),
        }),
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
      return true;
    },
    [commitTaskRecords, failTaskRecordApply],
  );
  const reloadSessionReadModel = useCallback(() => {
    const retryId = retryIdRef.current + 1;
    retryIdRef.current = retryId;
    setRecordRetryResult(null);
    if (!workspaceId) {
      setReloadGeneration((current) => current + 1);
      return;
    }
    const repoEpoch = repoEpochRef.current;
    const retryTaskIds = normalizeAgentSessionTaskIds(taskIds);
    const retryKey: RecordRetryKey = {
      retryId,
      workspaceId,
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
    const retryFailureMessage = (cause: unknown): string =>
      `Failed to retry task session records for workspace '${workspaceId}': ${errorMessage(cause)}`;
    // While the live stream is down, its failure stays public during the retry. A successful
    // retry restarts the observation, which opens the loading window.
    if (!liveStreamFailureOf(liveStreamFailureRef, workspaceId)) {
      setSessionReadModelLoadState(loadingAgentSessionReadModelLoadState(workspaceId));
    }
    // Query exposes the chat error separately. Wait for its result before the new snapshot,
    // but do not classify a chat failure as a failed task-record retry.
    const workspaceRetry = queryClient
      .fetchQuery({
        ...workspaceSessionListQueryOptions(workspaceId),
        staleTime: 0,
      })
      .catch(() => undefined);
    if (retriesApplyFailure) {
      void Promise.all([
        workspaceRetry,
        loadAgentSessionListsFromQuery(queryClient, { workspaceId }, retryTaskIds, {
          forceFresh: true,
          readPort: sessionReadPort,
        }),
      ]).then(
        () => {
          if (!isCurrentRetry()) {
            return;
          }
          setRecordRetryResult({
            kind: "loaded",
            ...retryKey,
          });
        },
        (cause: unknown) => {
          if (!isCurrentRetry()) {
            return;
          }
          setRecordRetryResult({
            kind: "failed",
            ...retryKey,
            message: retryFailureMessage(cause),
          });
        },
      );
      return;
    }
    void Promise.all([
      workspaceRetry,
      retryAgentSessionListQueries(queryClient, { workspaceId }, retryTaskIds, sessionReadPort),
    ]).then(
      () => {
        if (isCurrentRetry()) {
          setReloadGeneration((current) => current + 1);
        }
      },
      (cause: unknown) => {
        if (!isCurrentRetry()) {
          return;
        }
        publishTaskRecordFailure(workspaceId, retryFailureMessage(cause));
      },
    );
  }, [
    currentWorkspaceIdRef,
    publishTaskRecordFailure,
    queryClient,
    repoEpochRef,
    sessionReadPort,
    taskIds,
    taskIdsKey,
    workspaceId,
  ]);
  // react-doctor-disable-next-line react-doctor/no-derived-state-effect
  useEffect(() => {
    if (!workspaceId) {
      clearSessionFaults();
    }
  }, [clearSessionFaults, workspaceId]);
  const currentSessionReadModelLoadState = useMemo(() => {
    const state = currentAgentSessionReadModelLoadState({
      workspaceId,
      state: sessionReadModelLoadState,
    });
    return state.kind === "loading" && unconfirmedLiveFailure?.workspaceId === state.workspaceId
      ? { ...state, liveStreamFailure: unconfirmedLiveFailure.message }
      : state;
  }, [sessionReadModelLoadState, unconfirmedLiveFailure, workspaceId]);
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
      // The observation effect opens the loading window of a new scope. A prior task set's
      // failure must not describe a hydrating one. Reload-driven loading windows keep their
      // own lifecycle.
      const appliedRecords = taskRecordApplyRef.current;
      const staleScopeFailure =
        !liveStreamFailureOf(liveStreamFailureRef, workspaceId) &&
        appliedRecords &&
        appliedRecords.workspaceId === workspaceId &&
        appliedRecords.kind === "failed" &&
        appliedRecords.taskIdsKey !== readCurrentTaskIdsKey();
      if (staleScopeFailure) {
        demotedStaleFailureRef.current = true;
        // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change, react-doctor/no-derived-state
        setSessionReadModelLoadState(loadingAgentSessionReadModelLoadState(workspaceId));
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
    const applied = applyTaskRecords(taskRecords.records);
    if (!applied) {
      return;
    }
    // Current-scope records loaded: a prior task-record failure no longer
    // describes this read model. An unresolved live-stream failure still does
    // until the stream itself recovers through a fresh snapshot. A loading
    // window created by a stale-scope or recovered live failure ends with this
    // success.
    const liveMessage = liveStreamFailureOf(liveStreamFailureRef, workspaceId);
    const staleFailureWasDemoted = demotedStaleFailureRef.current;
    const liveFailureWasRecovered = recoveredLiveFailureRef.current;
    const snapshotAwaitedRecords = snapshotAwaitsRecordsRef.current;
    demotedStaleFailureRef.current = false;
    recoveredLiveFailureRef.current = false;
    snapshotAwaitsRecordsRef.current = false;
    const recoveredLoadState = (): AgentSessionReadModelLoadState => {
      if (liveMessage) {
        return failedAgentSessionReadModelLoadState(workspaceId, liveMessage, "live-stream");
      }
      if (!initialLiveSnapshotReceivedRef.current) {
        return loadingAgentSessionReadModelLoadState(workspaceId);
      }
      return readyAgentSessionReadModelLoadState(workspaceId);
    };
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
    setSessionReadModelLoadState((currentLoadState) => {
      if (
        currentLoadState.kind === "failed" &&
        currentLoadState.source === "task-records" &&
        currentLoadState.workspaceId === workspaceId
      ) {
        return recoveredLoadState();
      }
      if (
        currentLoadState.kind === "loading" &&
        currentLoadState.workspaceId === workspaceId &&
        (staleFailureWasDemoted || liveFailureWasRecovered || snapshotAwaitedRecords)
      ) {
        // The failure this window replaced resolved; an unresolved live-stream
        // failure still surfaces here.
        return recoveredLoadState();
      }
      return currentLoadState;
    });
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
    if (!recordRetryResult) {
      return;
    }
    const retryIsCurrent =
      recordRetryResult.retryId === retryIdRef.current &&
      recordRetryResult.workspaceId === workspaceId &&
      recordRetryResult.repoEpoch === repoEpochRef.current;
    if (!retryIsCurrent) {
      // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
      setRecordRetryResult(null);
      return;
    }
    if (recordRetryResult.kind === "failed" && recordRetryResult.taskIdsKey === taskIdsKey) {
      // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
      setRecordRetryResult(null);
      taskRecordApplyRef.current = {
        kind: "failed",
        workspaceId: recordRetryResult.workspaceId,
        taskIdsKey: recordRetryResult.taskIdsKey,
        failedAt: "apply",
        message: recordRetryResult.message,
      };
      publishTaskRecordFailure(recordRetryResult.workspaceId, recordRetryResult.message);
      return;
    }
    if (taskRecords.kind === "loading") {
      return;
    }
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
    setRecordRetryResult(null);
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
      setReloadGeneration((current) => current + 1);
    }
  }, [
    applyTaskRecords,
    publishTaskRecordFailure,
    repoEpochRef,
    taskIdsKey,
    recordRetryResult,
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
    reloadGeneration,
    repoEpochRef,
    transcriptEvents,
    workspaceId,
  ]);

  // The effect reads the runner and the text, not the workspace, so a rename does not restart
  // the live stream.
  const workspaceRunnerId = checkout?.runnerId ?? null;
  const checkoutMissingMessage =
    workspace !== null && checkout === null
      ? workspaceCheckoutMissingMessage(workspace.workspaceName)
      : null;

  // Owns the async stream lifecycle; its loading state is not render-derived.
  // Observation starts without waiting for record reads, so live fields show as soon as the
  // snapshot arrives.
  // react-doctor-disable-next-line react-doctor/no-derived-state-effect
  useEffect(() => {
    if (!workspaceId) {
      return;
    }
    if (!workspaceRunnerId) {
      // A workspace without a checkout has no runner, so it has no live sessions to observe.
      if (checkoutMissingMessage !== null)
        setSessionReadModelLoadState(
          failedAgentSessionReadModelLoadState(workspaceId, checkoutMissingMessage, "live-stream"),
        );
      return;
    }

    const liveScope = { runnerId: workspaceRunnerId, workspaceId };
    clearSessionFaults();
    const isRepoStale = createRepoStaleGuard({
      workspaceId,
      repoEpochRef,
      currentWorkspaceIdRef,
    });
    const effectReloadGeneration = reloadGeneration;
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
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
    const isStaleRepoOperation = (): boolean =>
      cancelled || isRepoStale() || readReloadGeneration() !== effectReloadGeneration;
    // Snapshot and ownership changes can introduce approvals or target faults.
    const commitProjected = (
      project: (current: AgentSessionCollection) => AgentSessionCollection,
    ): void => {
      const committed = commitSessionCollection((current) => {
        const collection = project(current);
        return {
          collection,
          result: {
            collection,
          },
        };
      });
      updateWorkspaceTargetFaults(committed.collection);
    };
    const commitTranscriptActivity = (
      envelope: Extract<AgentSessionLiveEnvelope, { type: "transcript_event" }>,
    ): void => {
      commitSessionCollection((current) => ({
        collection: applyAgentSessionLiveDelta({ current, envelope }),
        result: undefined,
      }));
    };
    const failObservation = (message: string): void => {
      if (!isStaleRepoOperation()) {
        markHistories(markSessionHistoriesStale);
        liveStreamFailureRef.current = { workspaceId, message };
        setUnconfirmedLiveFailure(liveStreamFailureRef.current);
        setSessionReadModelLoadState(
          failedAgentSessionReadModelLoadState(workspaceId, message, "live-stream"),
        );
      }
    };
    // Stops the history reads of the workspace, so each transcript that read needs a new read.
    const markHistories = (
      mark: (collection: AgentSessionCollection) => AgentSessionCollection,
    ): void => {
      const filters = { queryKey: agentSessionHistoryQueryKeys.workspace(liveScope) };
      const cancelledReads = queryClient.cancelQueries(filters);
      commitSessionCollection((current) => ({
        collection: mark(current),
        result: undefined,
      }));
      runOrchestratorSideEffect(
        "session-history-invalidate",
        cancelledReads.then(() =>
          queryClient.invalidateQueries({ ...filters, refetchType: "active" }),
        ),
        { tags: { workspaceId } },
      );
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
        markHistories(markSessionHistoriesUnverified);
      commitProjected((current) => {
        const registered = applyWorkspaceRecords(applyLoadedRecords(current, current), current);
        const projected = buildAgentSessionLiveCollection({
          current: registered,
          snapshots: envelope.sessions,
        });
        return applyWorkspaceRecords(applyLoadedRecords(projected, current), current);
      });
      initialLiveSnapshotReceivedRef.current = true;
      if (isStaleRepoOperation()) {
        return;
      }
      // Any fresh authoritative snapshot proves the stream recovered.
      const recoveredLiveFailure = liveStreamFailureOf(liveStreamFailureRef, workspaceId) !== null;
      if (recoveredLiveFailure) liveStreamFailureRef.current = null;
      setUnconfirmedLiveFailure((current) =>
        current?.workspaceId === workspaceId ? null : current,
      );
      if (readLoadedWorkflowRecords()) {
        setSessionReadModelLoadState(readyAgentSessionReadModelLoadState(workspaceId));
        return;
      }
      // A healthy stream must not mask a failed task-record read, and a
      // failure from a prior task set must not describe the current one.
      const appliedRecords = taskRecordApplyRef.current;
      if (
        appliedRecords &&
        appliedRecords.workspaceId === workspaceId &&
        appliedRecords.kind === "failed" &&
        appliedRecords.taskIdsKey === readCurrentTaskIdsKey()
      ) {
        setSessionReadModelLoadState(
          failedAgentSessionReadModelLoadState(workspaceId, appliedRecords.message, "task-records"),
        );
        return;
      }
      if (recoveredLiveFailure) {
        recoveredLiveFailureRef.current = true;
        setSessionReadModelLoadState((currentLoadState) =>
          currentLoadState.kind === "failed" &&
          currentLoadState.source === "live-stream" &&
          currentLoadState.workspaceId === workspaceId
            ? loadingAgentSessionReadModelLoadState(workspaceId)
            : currentLoadState,
        );
      }
      // Hydration owns the public state until its own read resolves.
      snapshotAwaitsRecordsRef.current = true;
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
        const currentIds = new Set(completions.map(({ taskId }) => `${completionPrefix}${taskId}`));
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
      if (!initialLiveSnapshotReceivedRef.current) {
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
      if (envelope.type === "catalog_invalidated") {
        runOrchestratorSideEffect(
          "agent-session-live-invalidate-agent-assets",
          invalidateAgentAssetReadsOfRuntime(queryClient, envelope.scope.runtimeKind),
          {
            tags: {
              workspaceId: envelope.scope.workspaceId,
              runtimeKind: envelope.scope.runtimeKind,
            },
          },
        );
        runOrchestratorSideEffect(
          "agent-session-live-invalidate-catalog",
          queryClient.invalidateQueries({
            queryKey: runtimeCatalogQueryKeys.runtimeCatalogScope(envelope.scope),
          }),
          {
            tags: {
              workspaceId: envelope.scope.workspaceId,
              runtimeKind: envelope.scope.runtimeKind,
            },
          },
        );
        return;
      }
      if (envelope.type === "runtime_catalog_partial") {
        showPartialRuntimeCatalog(queryClient, envelope.scope, envelope.catalog);
        return;
      }
      if (envelope.type === "slash_command_catalog_updated") {
        // Claude derives skills from the same command list, so re-read the whole catalog.
        runOrchestratorSideEffect(
          "agent-session-live-invalidate-slash-command-catalog",
          invalidateReportedRuntimeCatalog(queryClient, envelope.scope),
          {
            tags: {
              workspaceId: envelope.scope.workspaceId,
              runtimeKind: envelope.scope.runtimeKind,
            },
          },
        );
        return;
      }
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

    demotedStaleFailureRef.current = false;
    recoveredLiveFailureRef.current = false;
    snapshotAwaitsRecordsRef.current = false;
    initialLiveSnapshotReceivedRef.current = false;
    // A task-record failure of this repository stays visible with its retry while observation
    // starts. A newer record result or a live-stream failure replaces it.
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change, react-doctor/no-derived-state
    setSessionReadModelLoadState((current) =>
      current.kind === "failed" &&
      current.source === "task-records" &&
      current.workspaceId === workspaceId
        ? current
        : loadingAgentSessionReadModelLoadState(workspaceId),
    );
    // The live scope names the checkout of the workspace prop. It is not state of this hook.
    // react-doctor-disable-next-line react-doctor/no-pass-live-state-to-parent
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
      demotedStaleFailureRef.current = false;
      recoveredLiveFailureRef.current = false;
      snapshotAwaitsRecordsRef.current = false;
      initialLiveSnapshotReceivedRef.current = false;
      unsubscribe?.();
    };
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
    clearSessionFaults,
    recordSessionFault,
    workspaceId,
    workspaceRunnerId,
    checkoutMissingMessage,
  ]);

  return useMemo(
    () => ({
      sessionReadModelLoadState: currentSessionReadModelLoadState,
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
      currentSessionReadModelLoadState,
      getSessionFault,
      reloadSessionReadModel,
      workspaceRecords.subscriptionError,
      workspaceRecords.records.error,
      workspaceId,
    ],
  );
};
