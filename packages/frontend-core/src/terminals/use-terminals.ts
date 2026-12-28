import type {
  AppPlatform,
  RepoAction,
  TerminalCloseResponse,
  TerminalCreateResponse,
  TerminalLifecycle,
  TerminalListFilter,
  TerminalListResponse,
  TerminalOwnedContext,
  TerminalOwnedLaunchSpec,
  RunnerId,
} from "@openducktor/contracts";
import { type HostClient, HostTerminalClientError } from "@openducktor/host-client";
import { isOutcomeUnknown } from "../lib/command-outcome";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useHostClient } from "../connection/client-connection-react";
import { platformQueryOptions } from "../queries/system";
import {
  invalidateTerminalList,
  terminalListByFilterQueryOptions,
  cacheTerminalList,
  watchTerminalList,
  terminalQueryKeys,
} from "../queries/terminals";
import {
  EMPTY_TERMINAL_ACTIVITY,
  terminalActivityOwnerKey,
  type TerminalActivityState,
} from "./terminal-activity-store";
import {
  canRetryTerminalCreation,
  hasPendingStart,
  summariesWithoutTab,
  tabTerminalId,
  type TerminalTab,
} from "./terminal-presentation-state";
import type { TerminalTransportController } from "./terminal-transport-controller";
import type { TerminalBridge } from "./terminal-bridge";
import { useTerminalTransport } from "./use-terminal-transport";
import { useTerminalPresentation } from "./use-terminal-presentation";
import { useDismissibleNotice } from "../lib/use-dismissible-notice";

export type { TerminalTab } from "./terminal-presentation-state";

export type TerminalHostClient = Pick<
  HostClient,
  "terminalClose" | "terminalCreate" | "terminalRunAction"
>;

type TerminalCloseResult = TerminalCloseResponse | { closed: true };

export type TerminalDependencies = {
  /** The terminal transport of the connection. One controller serves each bridge. */
  terminalBridge: TerminalBridge;
  /** The host commands. The default is the host client of the connection. */
  hostClient?: TerminalHostClient | undefined;
};

export type TerminalScope = {
  key: string;
  /** The runner that runs the terminals of the scope. */
  runnerId: RunnerId;
  context: TerminalOwnedContext;
  workingDirectory: string | null;
  workingDirectoryError: string;
  /** The scope is a session draft, whose session has no saved record yet. */
  draft?: true;
};

export type TerminalSessionsModel = {
  scopeKey: string | null;
  /** The runner of the scope, or null when no scope is selected. */
  runnerId: RunnerId | null;
  isAvailable: boolean;
  /** Why a new terminal or action run cannot start now, or null when it can. */
  startBlockedReason: string | null;
  /** All terminal tabs of the scope, also the tabs that are closing. */
  tabs: TerminalTab[];
  closingTabIds: ReadonlySet<string>;
  activityStatus: TerminalActivityState["status"];
  /**
   * The terminals of the scope that run a command, from the live activity stream. The host asks
   * for a confirmation before it closes them.
   */
  runningCommandTerminalIds: ReadonlySet<string>;
  /** True when `tabs` include each terminal of the latest host list for the scope. */
  isSynced: boolean;
  mountedTabs: MountedTab[];
  isLoading: boolean;
  /** The failed list read. It blocks new terminals until a discovery read succeeds. */
  discoveryError: string | null;
  /** The discovery failure notice, or null after the user dismissed it. */
  discoveryNotice: string | null;
  onDismissDiscoveryError: () => void;
  /**
   * The terminal socket failure, or null after the user dismissed it. The connection recovers
   * alone, so the notice offers no Retry.
   */
  transportNotice: string | null;
  onDismissTransportError: () => void;
  platform: AppPlatform | undefined;
  platformError: string | null;
  controller: TerminalTransportController | null;
  /** Starts a terminal, or runs the action in one. Returns its tab ID, or null when start is blocked. */
  createTerminal: (action?: RepoAction) => string | null;
  onRetryDiscovery: () => void;
  onRetryCreate: (scopeKey: string, tabId: string, actionId: string | null) => void;
  onTitleChange: (scopeKey: string, terminalId: string, title: string) => void;
  onClose: (tab: TerminalTab, confirmTerminate: boolean) => Promise<TerminalCloseResult>;
  onLifecycle: (scopeKey: string, terminalId: string, lifecycle: TerminalLifecycle) => void;
  onForgotten: (scopeKey: string, terminalId: string, message: string) => void;
};

/** Watches the command snapshot and its readiness for this scope. */
const useTerminalActivity = (
  controller: TerminalTransportController | null,
  scope: TerminalScope | null,
): TerminalActivityState => {
  const activityKey = scope ? terminalActivityOwnerKey(scope.context) : null;
  const subscribe = useCallback(
    (listener: () => void): (() => void) => controller?.subscribeActivity(listener) ?? (() => {}),
    [controller],
  );
  const readActivity = useCallback(
    (): TerminalActivityState =>
      controller && activityKey !== null
        ? controller.readActivity(activityKey)
        : EMPTY_TERMINAL_ACTIVITY,
    [activityKey, controller],
  );
  return useSyncExternalStore(subscribe, readActivity, readActivity);
};

export const useTerminals = (
  {
    scope,
    isScopeLoading,
    scopeError = null,
    retryScope,
  }: {
    scope: TerminalScope | null;
    isScopeLoading: boolean;
    /** Why the scope could not load, or null. Discovery shows it, and its retry loads the scope. */
    scopeError?: string | null;
    retryScope?: () => void;
  },
  { terminalBridge, hostClient: suppliedHostClient }: TerminalDependencies,
): TerminalSessionsModel => {
  const connectionHostClient = useHostClient();
  const hostClient = suppliedHostClient ?? connectionHostClient;
  const scopeKey = scope?.key ?? null;
  const scopeRunnerId = scope?.runnerId ?? null;
  const queryClient = useQueryClient();
  const { visibleState, readState, dispatch, cancelledCreates } = useTerminalPresentation(
    scopeKey,
    scopeRunnerId,
  );
  const { controller, transportError } = useTerminalTransport(terminalBridge);
  const activity = useTerminalActivity(controller, scope);
  const runningCommandTerminalIds = useMemo(
    () => new Set(activity.commands.map((command) => command.summary.terminalId)),
    [activity.commands],
  );
  const listFilter = useMemo(() => filterForContext(scope?.context ?? null), [scope?.context]);
  const terminalOptions = terminalListByFilterQueryOptions({
    runnerId: scopeRunnerId,
    filter: scope === null ? null : listFilter,
  });
  const terminalQuery = useQuery<TerminalListResponse>(terminalOptions);
  const platformQuery = useQuery(platformQueryOptions(scopeRunnerId));

  useEffect(() => {
    if (scopeKey === null || scopeRunnerId === null || controller === null) return;
    return watchTerminalList(queryClient, controller, scopeRunnerId, listFilter, (terminalId) => {
      for (const tab of readState().tabs) {
        if (tabTerminalId(tab) === terminalId)
          dispatch({ type: "closeCompleted", scopeKey, tabId: tab.tabId });
      }
    });
  }, [controller, dispatch, listFilter, queryClient, readState, scopeKey, scopeRunnerId]);

  const isStarting = hasPendingStart(visibleState.tabs);
  // A settled start syncs again, so the new user terminals that its pending tab held back get tabs.
  useEffect(() => {
    if (!scopeKey || !terminalQuery.data) return;
    dispatch({
      type: "hostSynced",
      scopeKey,
      hostInstanceId: terminalQuery.data.hostInstanceId,
      summaries: terminalQuery.data.terminals,
    });
  }, [dispatch, isStarting, scopeKey, terminalQuery.data]);

  const closingTabIds = useMemo(
    () => new Set(visibleState.closingTabIds),
    [visibleState.closingTabIds],
  );
  const mountedTabs = useMemo(
    () =>
      scopeKey === null || scopeRunnerId === null
        ? []
        : visibleState.tabs.map((tab) => ({ scopeKey, runnerId: scopeRunnerId, tab })),
    [scopeKey, scopeRunnerId, visibleState.tabs],
  );
  const isSynced = useMemo(() => {
    const list = terminalQuery.data;
    if (!list || visibleState.hostInstanceId !== list.hostInstanceId) return false;
    return summariesWithoutTab(visibleState.tabs, list.terminals).length === 0;
  }, [terminalQuery.data, visibleState.hostInstanceId, visibleState.tabs]);

  const startTerminal = useCallback(
    async ({ tabId, retry, actionId, label }: TerminalCreation): Promise<void> => {
      if (!scope || !scopeKey) return;
      const workingDir = scope.workingDirectory;
      dispatch({
        type: "creationStarted",
        scopeKey,
        tabId,
        retry,
        label: label ?? workingDir ?? "Terminal",
        actionId,
      });
      if (!workingDir) {
        dispatch({
          type: "creationFailed",
          scopeKey,
          tabId,
          requestState: "creation_failed",
          error: scope.workingDirectoryError,
          outcomeUnknown: false,
        });
        return;
      }
      try {
        const created = await startHostTerminal(hostClient, {
          runnerId: scope.runnerId,
          workingDir,
          context: scope.context,
          actionId,
          draft: scope.draft,
        });
        cacheTerminalList(queryClient, scope.runnerId, listFilter, created.list);
        const summary = queryClient
          .getQueryData<TerminalListResponse>(terminalQueryKeys.list(scope.runnerId, listFilter))
          ?.terminals.find((known) => known.terminalId === created.ref.terminalId);
        if (!summary) {
          cancelledCreates.delete(tabId);
          dispatch({ type: "closeCompleted", scopeKey, tabId });
          return;
        }
        if (cancelledCreates.delete(tabId)) {
          dispatch({ type: "creationCompleted", scopeKey, tabId, summary });
          let closed = false;
          try {
            const closeResult = await hostClient.terminalClose({
              runnerId: scope.runnerId,
              terminalId: created.ref.terminalId,
              confirmTerminate: true,
            });
            closed = closeResult.closed;
            if (closeResult.closed)
              cacheTerminalList(queryClient, scope.runnerId, listFilter, closeResult.list);
          } finally {
            dispatch({ type: closed ? "closeCompleted" : "closeRejected", scopeKey, tabId });
          }
          return;
        }
        dispatch({ type: "creationCompleted", scopeKey, tabId, summary });
      } catch (cause) {
        if (cancelledCreates.delete(tabId)) {
          dispatch({ type: "closeCompleted", scopeKey, tabId });
          return;
        }
        const message = cause instanceof Error ? cause.message : String(cause);
        const requestState =
          cause instanceof HostTerminalClientError && cause.code === "unsupported_runtime"
            ? "unsupported_runtime"
            : "creation_failed";
        const outcomeUnknown = isOutcomeUnknown(cause);
        dispatch({
          type: "creationFailed",
          scopeKey,
          tabId,
          requestState,
          error: message,
          outcomeUnknown,
        });
        // The host may have started the terminal. The list shows it if it did.
        if (outcomeUnknown) await invalidateTerminalList(queryClient, listFilter);
      }
    },
    [cancelledCreates, dispatch, hostClient, listFilter, queryClient, scope, scopeKey],
  );

  const { refetch } = terminalQuery;
  const retryDiscovery = useCallback((): void => {
    if (!scopeKey) return;
    void refetch();
    if (scopeError !== null) retryScope?.();
  }, [refetch, retryScope, scopeError, scopeKey]);
  const retryCreate = useCallback(
    (ownerScopeKey: string, tabId: string, actionId: string | null): void => {
      if (ownerScopeKey !== scopeKey) return;
      const tab = readState().tabs.find((candidate) => candidate.tabId === tabId);
      if (!tab || !canRetryTerminalCreation(tab)) return;
      void startTerminal({ tabId, retry: true, actionId, label: null });
    },
    [readState, scopeKey, startTerminal],
  );
  const changeTitle = useCallback(
    (ownerScopeKey: string, terminalId: string, title: string): void => {
      dispatch({ type: "titleChanged", scopeKey: ownerScopeKey, terminalId, title });
    },
    [dispatch],
  );
  const closeTerminal = useCallback(
    async (tab: TerminalTab, confirmTerminate: boolean): Promise<TerminalCloseResult> => {
      if (!scopeKey || !scopeRunnerId) throw new Error("Terminal scope is unavailable.");
      if (!tab.terminalId) {
        if (tab.requestState === "creating") {
          cancelledCreates.add(tab.tabId);
          dispatch({ type: "closeStarted", scopeKey, tabId: tab.tabId });
        } else {
          dispatch({ type: "closeCompleted", scopeKey, tabId: tab.tabId });
        }
        return { closed: true };
      }
      const terminalId = tab.terminalId;
      if (!controller) {
        throw new Error("Terminal transport is unavailable.");
      }
      dispatch({ type: "closeStarted", scopeKey, tabId: tab.tabId });
      let closeResult: TerminalCloseResponse;
      try {
        closeResult = await controller.closeTerminal({ runnerId: scopeRunnerId, terminalId }, () =>
          hostClient.terminalClose({
            runnerId: scopeRunnerId,
            terminalId,
            confirmTerminate,
          }),
        );
      } catch (cause) {
        dispatch({ type: "closeRejected", scopeKey, tabId: tab.tabId });
        throw cause;
      }
      if (!closeResult.closed) {
        dispatch({ type: "closeRejected", scopeKey, tabId: tab.tabId });
        return closeResult;
      }
      cacheTerminalList(queryClient, scopeRunnerId, listFilter, closeResult.list);
      dispatch({ type: "closeCompleted", scopeKey, tabId: tab.tabId });
      return closeResult;
    },
    [
      cancelledCreates,
      dispatch,
      controller,
      hostClient,
      listFilter,
      queryClient,
      scopeKey,
      scopeRunnerId,
    ],
  );
  const changeLifecycle = useCallback(
    (ownerScopeKey: string, terminalId: string, lifecycle: TerminalLifecycle): void => {
      dispatch({ type: "lifecycleChanged", scopeKey: ownerScopeKey, terminalId, lifecycle });
    },
    [dispatch],
  );
  const forgetTerminal = useCallback(
    (ownerScopeKey: string, terminalId: string, message: string): void => {
      dispatch({ type: "terminalForgotten", scopeKey: ownerScopeKey, terminalId, message });
    },
    [dispatch],
  );
  const isLoading = terminalQuery.isLoading || isScopeLoading;
  const openTabs = visibleState.tabs.filter((tab) => !closingTabIds.has(tab.tabId));
  const discoveryError = terminalQuery.isError ? terminalQuery.error.message : scopeError;
  const discoveryNotice = useDismissibleNotice(discoveryError);
  const transportNotice = useDismissibleNotice(transportError);
  const startBlockedReason = terminalStartBlockedReason({
    scope,
    isLoading,
    discoveryError,
    isCreating: openTabs.some((tab) => tab.requestState === "creating"),
    tabCount: openTabs.length,
  });
  const createTerminal = useCallback(
    (action?: RepoAction): string | null => {
      if (startBlockedReason !== null) return null;
      const current = readState();
      const closing = new Set(current.closingTabIds);
      if (current.tabs.some((tab) => tab.requestState === "creating" && !closing.has(tab.tabId)))
        return null;
      const tabId = `creating:${globalThis.crypto.randomUUID()}`;
      void startTerminal({
        tabId,
        retry: false,
        actionId: action?.id ?? null,
        label: action?.name ?? null,
      });
      return tabId;
    },
    [readState, startBlockedReason, startTerminal],
  );

  return useMemo(
    () => ({
      scopeKey,
      runnerId: scopeRunnerId,
      isAvailable: scope !== null,
      startBlockedReason,
      tabs: visibleState.tabs,
      closingTabIds,
      activityStatus: activity.status,
      runningCommandTerminalIds,
      isSynced,
      mountedTabs,
      isLoading,
      discoveryError,
      discoveryNotice: discoveryNotice.visible,
      onDismissDiscoveryError: discoveryNotice.dismiss,
      transportNotice: transportNotice.visible,
      onDismissTransportError: transportNotice.dismiss,
      platform: platformQuery.data,
      platformError: platformQuery.isError ? platformQuery.error.message : null,
      controller,
      createTerminal,
      onRetryDiscovery: retryDiscovery,
      onRetryCreate: retryCreate,
      onTitleChange: changeTitle,
      onClose: closeTerminal,
      onLifecycle: changeLifecycle,
      onForgotten: forgetTerminal,
    }),
    [
      activity.status,
      changeLifecycle,
      changeTitle,
      closeTerminal,
      closingTabIds,
      controller,
      createTerminal,
      discoveryError,
      discoveryNotice.dismiss,
      discoveryNotice.visible,
      forgetTerminal,
      isLoading,
      isSynced,
      mountedTabs,
      platformQuery.data,
      platformQuery.error,
      platformQuery.isError,
      runningCommandTerminalIds,
      retryCreate,
      retryDiscovery,
      scope,
      scopeKey,
      scopeRunnerId,
      startBlockedReason,
      transportNotice.dismiss,
      transportNotice.visible,
      visibleState.tabs,
    ],
  );
};

type MountedTab = {
  scopeKey: string;
  runnerId: RunnerId;
  tab: TerminalTab;
};

type TerminalCreation = {
  tabId: string;
  /** Restarts creation in the failed tab `tabId` instead of a new tab. */
  retry: boolean;
  /** The repository action that the new terminal runs. */
  actionId: string | null;
  label: string | null;
};

const startHostTerminal = (
  hostClient: TerminalHostClient,
  {
    runnerId,
    workingDir,
    context,
    actionId,
    draft,
  }: TerminalOwnedLaunchSpec & { actionId: string | null; draft: true | undefined },
): Promise<TerminalCreateResponse> =>
  actionId === null
    ? hostClient.terminalCreate({ runnerId, workingDir, context, ...(draft && { draft }) })
    : hostClient.terminalRunAction({ runnerId, workingDir, context, actionId });

/** The host starts at most this many terminals for one task or chat. */
export const MAX_SCOPE_TERMINALS = 8;

// A start during discovery or another start could duplicate a terminal or run a command twice.
const terminalStartBlockedReason = ({
  scope,
  isLoading,
  discoveryError,
  isCreating,
  tabCount,
}: {
  scope: TerminalScope | null;
  isLoading: boolean;
  discoveryError: string | null;
  isCreating: boolean;
  tabCount: number;
}): string | null => {
  if (scope === null) return "Select a task or session to use terminals.";
  if (scope.workingDirectory === null) return scope.workingDirectoryError;
  if (isLoading) return "Terminals are loading.";
  if (discoveryError !== null) return "Terminal discovery failed. Retry terminal discovery.";
  if (isCreating) return "A terminal is starting.";
  if (tabCount >= MAX_SCOPE_TERMINALS) {
    return `Close a terminal to start another. The limit is ${MAX_SCOPE_TERMINALS} terminals.`;
  }
  return null;
};

const filterForContext = (context: TerminalOwnedContext | null): TerminalListFilter => {
  if (context === null) return { kind: "all" };
  if ("taskId" in context) {
    return {
      kind: "task",
      workspaceId: context.workspaceId,
      taskId: context.taskId,
    };
  }
  return {
    kind: "workspace_session",
    workspaceId: context.workspaceId,
    sessionId: context.sessionId,
  };
};
