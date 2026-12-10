import type { TerminalLifecycle, TerminalSummary } from "@openducktor/contracts";

type ReadyTerminalTab = {
  tabId: string;
  terminalId: string;
  summary: TerminalSummary;
  awaitingLifecycleSync: boolean;
  error: null;
  requestState: "ready";
};

type PendingTerminalTab = {
  tabId: string;
  terminalId: null;
  summary: null;
  label: string;
  /** The repository action that this tab runs, so a retry runs the same action. */
  actionId: string | null;
  error: string | null;
  /**
   * True when the host result of the last start was lost. The host may run the terminal, so a
   * client reads the terminal list before it offers another start.
   */
  outcomeUnknown: boolean;
  requestState: "creating" | "creation_failed" | "unsupported_runtime";
};

type LostTerminalTab = {
  tabId: string;
  terminalId: null;
  summary: null;
  label: string;
  error: string;
  requestState: "lost";
  sourceTerminalId: string;
  sourceHostInstanceId: string | null;
};

export type TerminalTab = ReadyTerminalTab | PendingTerminalTab | LostTerminalTab;

/** A tab whose terminal start failed. */
export type FailedTerminalTab = PendingTerminalTab & {
  requestState: "creation_failed" | "unsupported_runtime";
};

const isPendingTab = (tab: TerminalTab): tab is PendingTerminalTab =>
  tab.requestState !== "ready" && tab.requestState !== "lost";

/**
 * A failed start can run again. A start with a lost result cannot: the host may run that
 * terminal or action, so a retry could start it twice.
 */
export const canRetryTerminalCreation = (tab: TerminalTab): tab is FailedTerminalTab =>
  (tab.requestState === "creation_failed" || tab.requestState === "unsupported_runtime") &&
  !tab.outcomeUnknown;

/**
 * Host-started terminals, such as worktree-creation actions, wait in the tab list. They do not open
 * the bottom panel.
 */
export const isUserStartedTab = (tab: TerminalTab): boolean =>
  tab.requestState !== "ready" || tab.summary.startedBy === "user";

/** The terminal that a tab stands for: its own, or the source terminal of a lost tab. */
export const tabTerminalId = (tab: TerminalTab): string | null =>
  tab.requestState === "lost" ? tab.sourceTerminalId : tab.terminalId;

/** True while a terminal start of the scope waits for its host reply. */
export const hasPendingStart = (tabs: readonly TerminalTab[]): boolean =>
  tabs.some((tab) => tab.requestState === "creating");

/**
 * The listed terminals that need a tab of their own. The host lists a new terminal before it
 * answers the start of that terminal, so while a start waits, its pending tab stands for each new
 * user terminal. The reply binds the tab, and a user terminal of another start gets its own tab
 * when no start waits.
 */
export const summariesWithoutTab = (
  tabs: readonly TerminalTab[],
  summaries: readonly TerminalSummary[],
): TerminalSummary[] => {
  const knownTerminalIds = new Set(tabs.map(tabTerminalId));
  const holdsUserTerminals = hasPendingStart(tabs);
  return summaries.filter(
    (summary) =>
      !knownTerminalIds.has(summary.terminalId) &&
      !(holdsUserTerminals && summary.startedBy === "user"),
  );
};

export const terminalTabLabel = (tab: TerminalTab): string =>
  tab.requestState === "ready" ? tab.summary.label : tab.label;

export const terminalTabLifecycle = (tab: TerminalTab): TerminalLifecycle | null =>
  tab.requestState === "ready" ? tab.summary.lifecycle : null;

const terminalContextsEqual = (
  left: TerminalSummary["context"],
  right: TerminalSummary["context"],
): boolean => {
  if ("taskId" in left || "taskId" in right) {
    return (
      "taskId" in left &&
      "taskId" in right &&
      left.repoPath === right.repoPath &&
      left.taskId === right.taskId
    );
  }
  if ("kind" in left || "kind" in right) {
    return (
      "kind" in left &&
      "kind" in right &&
      left.workspaceId === right.workspaceId &&
      left.sessionId === right.sessionId &&
      left.repoPath === right.repoPath
    );
  }
  return true;
};

const terminalExitsEqual = (
  left: TerminalSummary["exit"],
  right: TerminalSummary["exit"],
): boolean => {
  if (!left || !right) return left === right;
  return (
    left.exitCode === right.exitCode &&
    left.signal === right.signal &&
    left.finalSequence === right.finalSequence &&
    left.exitedAt === right.exitedAt
  );
};

type TerminalSummaryComparator = (left: TerminalSummary, right: TerminalSummary) => boolean;

const terminalSummaryComparators = {
  terminalId: (left, right) => left.terminalId === right.terminalId,
  label: (left, right) => left.label === right.label,
  context: (left, right) => terminalContextsEqual(left.context, right.context),
  initialWorkingDir: (left, right) => left.initialWorkingDir === right.initialWorkingDir,
  createdAt: (left, right) => left.createdAt === right.createdAt,
  lifecycle: (left, right) => left.lifecycle === right.lifecycle,
  exit: (left, right) => terminalExitsEqual(left.exit, right.exit),
  startedBy: (left, right) => left.startedBy === right.startedBy,
  // Only older hosts send this field, and no view reads it.
  initialCommandResult: () => true,
} satisfies Record<keyof TerminalSummary, TerminalSummaryComparator>;

const terminalSummaryFieldComparators = Object.values<TerminalSummaryComparator>(
  terminalSummaryComparators,
);

const terminalSummariesEqual = (left: TerminalSummary, right: TerminalSummary): boolean =>
  terminalSummaryFieldComparators.every((compare) => compare(left, right));

const arraysEqualByIdentity = <Value>(left: readonly Value[], right: readonly Value[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

export type TerminalScopePresentation = {
  hostInstanceId: string | null;
  tabs: TerminalTab[];
  closingTabIds: string[];
};

export type TerminalPresentationState = {
  scopes: Record<string, TerminalScopePresentation>;
};

export type TerminalPresentationEvent =
  | {
      type: "hostSynced";
      scopeKey: string;
      hostInstanceId: string;
      summaries: TerminalSummary[];
    }
  | {
      type: "creationStarted";
      scopeKey: string;
      tabId: string;
      label: string;
      actionId: string | null;
      retry: boolean;
    }
  | {
      type: "creationFailed";
      scopeKey: string;
      tabId: string;
      requestState: "creation_failed" | "unsupported_runtime";
      error: string;
      outcomeUnknown: boolean;
    }
  | { type: "creationCompleted"; scopeKey: string; tabId: string; summary: TerminalSummary }
  | { type: "closeStarted"; scopeKey: string; tabId: string }
  | { type: "closeRejected"; scopeKey: string; tabId: string }
  | { type: "closeCompleted"; scopeKey: string; tabId: string }
  | { type: "titleChanged"; scopeKey: string; terminalId: string; title: string }
  | { type: "lifecycleChanged"; scopeKey: string; terminalId: string; lifecycle: TerminalLifecycle }
  | { type: "terminalForgotten"; scopeKey: string; terminalId: string; message: string };

export const emptyTerminalScopePresentation = (): TerminalScopePresentation => ({
  hostInstanceId: null,
  tabs: [],
  closingTabIds: [],
});

export const createTerminalPresentationState = (): TerminalPresentationState => ({ scopes: {} });

const toHostTab = (summary: TerminalSummary, previous?: TerminalTab): ReadyTerminalTab => {
  const previousSummary = previous?.requestState === "ready" ? previous.summary : null;
  const preserveLiveLifecycle =
    previous?.requestState === "ready" &&
    previous.awaitingLifecycleSync &&
    previous.summary.lifecycle !== summary.lifecycle;
  const nextSummary = previousSummary
    ? {
        ...summary,
        lifecycle: preserveLiveLifecycle ? previousSummary.lifecycle : summary.lifecycle,
      }
    : { ...summary };
  if (
    previous?.requestState === "ready" &&
    previous.awaitingLifecycleSync === preserveLiveLifecycle &&
    terminalSummariesEqual(previous.summary, nextSummary)
  ) {
    return previous;
  }
  return {
    tabId: previous?.tabId ?? `tab:${summary.terminalId}`,
    terminalId: summary.terminalId,
    summary: nextSummary,
    awaitingLifecycleSync: preserveLiveLifecycle,
    error: null,
    requestState: "ready",
  };
};

const toLostTab = (
  tab: ReadyTerminalTab,
  sourceHostInstanceId: string | null,
  message: string,
): LostTerminalTab => ({
  tabId: tab.tabId,
  terminalId: null,
  summary: null,
  label: tab.summary.label,
  error: `${message} It cannot be recovered or recreated automatically.`,
  requestState: "lost",
  sourceTerminalId: tab.terminalId,
  sourceHostInstanceId,
});

const updateScope = (
  state: TerminalPresentationState,
  scopeKey: string,
  update: (scope: TerminalScopePresentation) => TerminalScopePresentation,
): TerminalPresentationState => {
  const currentScope = state.scopes[scopeKey] ?? emptyTerminalScopePresentation();
  const nextScope = update(currentScope);
  if (state.scopes[scopeKey] === currentScope && nextScope === currentScope) return state;
  return {
    ...state,
    scopes: {
      ...state.scopes,
      [scopeKey]: nextScope,
    },
  };
};

/** Keeps the scope when the update returns each ready tab of the terminal as it is. */
const updateReadyTab = (
  scope: TerminalScopePresentation,
  terminalId: string,
  update: (tab: ReadyTerminalTab) => ReadyTerminalTab,
): TerminalScopePresentation => {
  const tabs = scope.tabs.map((tab) =>
    tab.terminalId === terminalId && tab.requestState === "ready" ? update(tab) : tab,
  );
  return arraysEqualByIdentity(scope.tabs, tabs) ? scope : { ...scope, tabs };
};

const reconcileHostTabs = (
  scope: TerminalScopePresentation,
  hostInstanceId: string,
  summaries: TerminalSummary[],
): TerminalScopePresentation => {
  const previousHostInstanceId = scope.hostInstanceId;
  if (previousHostInstanceId !== null && previousHostInstanceId !== hostInstanceId) {
    const previousHostTabs = scope.tabs.map((tab) =>
      tab.requestState === "ready"
        ? toLostTab(tab, previousHostInstanceId, "The terminal host restarted.")
        : tab,
    );
    const tabs = [
      ...previousHostTabs,
      ...summariesWithoutTab(previousHostTabs, summaries).map((summary) => toHostTab(summary)),
    ];
    const closingTabIds = scope.closingTabIds.filter((tabId) =>
      tabs.some((tab) => tab.tabId === tabId),
    );
    return { ...scope, hostInstanceId, tabs, closingTabIds };
  }
  const summariesByTerminalId = new Map(
    summaries.map((summary) => [summary.terminalId, summary] as const),
  );
  const localTabs = scope.tabs.filter((tab) => {
    if (tab.requestState !== "lost") return tab.requestState !== "ready";
    // A same-host list confirms a close even when the viewport saw it before the list observer.
    return (
      tab.sourceHostInstanceId !== hostInstanceId || summariesByTerminalId.has(tab.sourceTerminalId)
    );
  });
  const hostTabs = scope.tabs.flatMap((tab) => {
    if (!tab.terminalId) return [];
    const summary = summariesByTerminalId.get(tab.terminalId);
    return summary ? [toHostTab(summary, tab)] : [];
  });
  const tabs = [
    ...hostTabs,
    ...summariesWithoutTab(scope.tabs, summaries).map((summary) => toHostTab(summary)),
    ...localTabs,
  ];
  const closingTabIds = scope.closingTabIds.filter((tabId) =>
    tabs.some((tab) => tab.tabId === tabId),
  );
  if (
    previousHostInstanceId === hostInstanceId &&
    arraysEqualByIdentity(scope.tabs, tabs) &&
    arraysEqualByIdentity(scope.closingTabIds, closingTabIds)
  ) {
    return scope;
  }
  return { ...scope, hostInstanceId, tabs, closingTabIds };
};

export const terminalPresentationReducer = (
  state: TerminalPresentationState,
  event: TerminalPresentationEvent,
): TerminalPresentationState => {
  return updateScope(state, event.scopeKey, (scope) => {
    if (event.type === "hostSynced")
      return reconcileHostTabs(scope, event.hostInstanceId, event.summaries);
    if (event.type === "creationStarted") {
      const tabs = event.retry
        ? scope.tabs.map((tab) => {
            if (tab.tabId !== event.tabId || !isPendingTab(tab)) return tab;
            return {
              ...tab,
              requestState: "creating" as const,
              error: null,
              outcomeUnknown: false,
            };
          })
        : [
            ...scope.tabs,
            {
              tabId: event.tabId,
              terminalId: null,
              summary: null,
              label: event.label,
              actionId: event.actionId,
              error: null,
              outcomeUnknown: false,
              requestState: "creating" as const,
            },
          ];
      return { ...scope, tabs };
    }
    if (event.type === "creationFailed") {
      return {
        ...scope,
        tabs: scope.tabs.map((tab) => {
          if (tab.tabId !== event.tabId || !isPendingTab(tab)) return tab;
          return {
            ...tab,
            requestState: event.requestState,
            error: event.error,
            outcomeUnknown: event.outcomeUnknown,
          };
        }),
      };
    }
    if (event.type === "creationCompleted") {
      if (!scope.tabs.some((tab) => tab.tabId === event.tabId)) return scope;
      return {
        ...scope,
        tabs: scope.tabs.flatMap((tab) => {
          if (tab.tabId === event.tabId) return [toHostTab(event.summary, tab)];
          if (tab.terminalId === event.summary.terminalId) return [];
          return [tab];
        }),
      };
    }
    if (event.type === "closeStarted") {
      if (scope.closingTabIds.includes(event.tabId)) return scope;
      return { ...scope, closingTabIds: [...scope.closingTabIds, event.tabId] };
    }
    if (event.type === "closeRejected") {
      return {
        ...scope,
        closingTabIds: scope.closingTabIds.filter((tabId) => tabId !== event.tabId),
      };
    }
    if (event.type === "closeCompleted") {
      return {
        ...scope,
        tabs: scope.tabs.filter((tab) => tab.tabId !== event.tabId),
        closingTabIds: scope.closingTabIds.filter((tabId) => tabId !== event.tabId),
      };
    }
    if (event.type === "titleChanged") {
      return updateReadyTab(scope, event.terminalId, (tab) =>
        tab.summary.label === event.title
          ? tab
          : { ...tab, summary: { ...tab.summary, label: event.title } },
      );
    }
    if (event.type === "lifecycleChanged") {
      return updateReadyTab(scope, event.terminalId, (tab) =>
        tab.summary.lifecycle === event.lifecycle
          ? tab
          : {
              ...tab,
              summary: { ...tab.summary, lifecycle: event.lifecycle },
              awaitingLifecycleSync: true,
            },
      );
    }
    const forgottenTab = scope.tabs.find((tab) => tab.terminalId === event.terminalId);
    if (!forgottenTab) return scope;
    if (scope.closingTabIds.includes(forgottenTab.tabId)) return scope;
    return {
      ...scope,
      tabs: scope.tabs.map((tab) =>
        tab.terminalId === event.terminalId && tab.requestState === "ready"
          ? toLostTab(tab, scope.hostInstanceId, event.message)
          : tab,
      ),
    };
  });
};
