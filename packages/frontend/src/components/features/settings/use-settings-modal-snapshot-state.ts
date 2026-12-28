import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  applySettingsSnapshotPatch,
  jsonValuesEqual,
  retainSettingsSnapshotUpdateTargets,
  type SettingsRepoConfig,
  type SettingsSnapshot,
  type SettingsSnapshotSaveInput,
} from "@openducktor/contracts";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { rebaseSettingsDraft } from "./settings-draft-rebase";
import {
  chooseInitialSettingsWorkspaceId,
  type SettingsWorkspaceSelectionPolicy,
} from "./settings-workspace-selection";

type UseSettingsModalSnapshotStateArgs = {
  /** The runner of the pending runner settings or shared file edits, or null without them. */
  owner?: string | null;
  /** The draft that an earlier opening kept. */
  retained: RetainedSettingsDraft | null;
  targetRunnerId?: string | undefined;
  open: boolean;
  workspaceSelectionPolicy: SettingsWorkspaceSelectionPolicy;
};

type SettingsModalSnapshotState = {
  acknowledgeSave: (partial: boolean, submitted: SettingsSnapshotSaveInput) => void;
  retainDraft: () => void;
  discardDraft: () => void;
  draftBaseline: SettingsSnapshot | null;
  unavailableTargetError: string | null;
  loadedSnapshot: SettingsSnapshot | null;
  snapshotDraft: SettingsSnapshot | null;
  setSnapshotDraft: (updater: SettingsSnapshotDraftUpdater) => void;
  selectedWorkspaceId: string | null;
  setSelectedWorkspaceId: (next: string) => void;
  workspaceIds: string[];
  selectedRepoConfig: SettingsRepoConfig | null;
  isLoadingSettings: boolean;
  settingsError: string | null;
  retrySettings: () => void;
  requiredWorkspaceSelectionUnresolved: boolean;
  requiredWorkspaceId: string | null;
};

export type SettingsSnapshotDraftUpdater = (
  current: SettingsSnapshot | null,
) => SettingsSnapshot | null;

type RetainedSettingsDraft = NonNullable<ClientConnection["drafts"]["settings"]["retained"]>;

/** The draft with the saved runtimes and profiles, which are the settings of one runner. */
export const withoutRunnerEdits = ({
  baseline: { agentRuntimes, runtimeProfiles },
  draft,
}: Pick<RetainedSettingsDraft, "baseline" | "draft">): SettingsSnapshot => ({
  ...draft,
  agentRuntimes,
  runtimeProfiles,
});

type SettingsSnapshotState = {
  policy: SettingsWorkspaceSelectionPolicy | null;
  draftBaseline: SettingsSnapshot | null;
  loadedSnapshot: SettingsSnapshot | null;
  snapshotDraft: SettingsSnapshot | null;
  selectedWorkspaceId: string | null;
  readError: string | null;
};

type SettingsSnapshotAction =
  | { type: "acknowledged"; baseline: SettingsSnapshot; draft: SettingsSnapshot }
  | { type: "discarded" }
  | { type: "runnerForgotten" }
  | {
      type: "opened";
      snapshot: SettingsSnapshot | null;
      policy: SettingsWorkspaceSelectionPolicy;
      retained: RetainedSettingsDraft | null;
    }
  | { type: "received"; snapshot: SettingsSnapshot; retained: RetainedSettingsDraft | null }
  | { type: "readSettled"; error: string | null }
  | { type: "closed" }
  | { type: "draftUpdated"; updater: SettingsSnapshotDraftUpdater }
  | { type: "workspaceSelected"; workspaceId: string | null };

const CLOSED: SettingsSnapshotState = {
  policy: null,
  draftBaseline: null,
  loadedSnapshot: null,
  snapshotDraft: null,
  selectedWorkspaceId: null,
  readError: null,
};

export const useSettingsSnapshotReducer = () => useReducer(settingsSnapshotReducer, CLOSED);

/** Each opening gets a draft from the cached snapshot before its first visible render. */
export const useSettingsModalSnapshotState = (
  {
    open,
    owner = null,
    retained,
    targetRunnerId,
    workspaceSelectionPolicy,
  }: UseSettingsModalSnapshotStateArgs,
  [state, dispatch]: ReturnType<typeof useSettingsSnapshotReducer>,
): SettingsModalSnapshotState => {
  const connection = useClientConnection();
  // An offline runner cannot answer, so its draft opens on the settings that it started from.
  const kept = targetRunnerId && retained?.runnerId === targetRunnerId ? retained.baseline : null;
  const savedQuery = useQuery({
    ...settingsSnapshotQueryOptions(targetRunnerId),
    enabled: open,
    ...(kept && { initialData: kept, initialDataUpdatedAt: 0 }),
  });
  const read = readSettingsForWorkspace(
    savedQuery,
    state.selectedWorkspaceId ?? workspaceSelectionPolicy.workspaceId,
    state.loadedSnapshot,
  );
  const action = settingsReadAction(state, open, workspaceSelectionPolicy, read, retained);
  if (action) dispatch(action);
  const ownerRef = useRef(owner);
  const stateRef = useRef(state);
  useEffect(() => {
    ownerRef.current = owner;
    stateRef.current = state;
  }, [state, owner]);
  const retainDraft = useCallback(() => {
    const { draftBaseline, snapshotDraft } = stateRef.current;
    if (draftBaseline && snapshotDraft)
      connection.drafts.settings.retained = jsonValuesEqual(draftBaseline, snapshotDraft)
        ? null
        : { runnerId: ownerRef.current, baseline: draftBaseline, draft: snapshotDraft };
  }, [connection]);
  const discardDraft = useCallback(() => {
    connection.drafts.settings.retained = null;
    stateRef.current = {
      ...stateRef.current,
      draftBaseline: stateRef.current.loadedSnapshot,
      snapshotDraft: stateRef.current.loadedSnapshot,
    };
    dispatch({ type: "discarded" });
  }, [connection, dispatch]);
  useEffect(() => () => retainDraft(), [retainDraft]);
  const acknowledgeSave = useCallback(
    (partial: boolean, submitted: SettingsSnapshotSaveInput) => {
      const { draftBaseline } = stateRef.current;
      if (!draftBaseline) return;
      const draft = applySettingsSnapshotPatch(draftBaseline, submitted, { preferences: true });
      const baseline = partial
        ? applySettingsSnapshotPatch(draftBaseline, submitted, { preferences: false })
        : draft;
      connection.drafts.settings.retained = partial
        ? { runnerId: ownerRef.current, baseline, draft }
        : null;
      stateRef.current = { ...stateRef.current, draftBaseline: baseline, snapshotDraft: draft };
      dispatch({ type: "acknowledged", baseline, draft });
    },
    [connection, dispatch],
  );
  useEffect(() => {
    if (open && connection.drafts.settings.retained && state.draftBaseline && state.snapshotDraft)
      connection.drafts.settings.retained = {
        runnerId: ownerRef.current,
        baseline: state.draftBaseline,
        draft: state.snapshotDraft,
      };
  }, [connection, open, state.draftBaseline, state.snapshotDraft]);
  useEffect(() => {
    if (open) return;
    retainDraft();
    dispatch({ type: "closed" });
  }, [open, retainDraft, dispatch]);
  const { loadedSnapshot, draftBaseline, snapshotDraft, selectedWorkspaceId } = read.data
    ? state
    : CLOSED;
  const setSnapshotDraft = useCallback(
    (updater: SettingsSnapshotDraftUpdater) => dispatch({ type: "draftUpdated", updater }),
    [dispatch],
  );
  const setSelectedWorkspaceId = useCallback(
    (next: string): void => {
      dispatch({ type: "workspaceSelected", workspaceId: next });
    },
    [dispatch],
  );
  const { refetch } = savedQuery;
  const retrySettings = useCallback(() => {
    void refetch();
  }, [refetch]);
  const selection = useMemo(
    () => getWorkspaceSelection(snapshotDraft, selectedWorkspaceId, workspaceSelectionPolicy),
    [snapshotDraft, selectedWorkspaceId, workspaceSelectionPolicy],
  );
  if (snapshotDraft && !selection.selectedRepoConfig) {
    const workspaceId = chooseInitialSettingsWorkspaceId(snapshotDraft, workspaceSelectionPolicy);
    if (workspaceId !== selectedWorkspaceId) dispatch({ type: "workspaceSelected", workspaceId });
  }

  return {
    acknowledgeSave,
    retainDraft,
    discardDraft,
    draftBaseline,
    unavailableTargetError: getUnavailableTargetError(draftBaseline, snapshotDraft, loadedSnapshot),
    loadedSnapshot,
    snapshotDraft,
    setSnapshotDraft,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    ...selection,
    isLoadingSettings: open && read.isPending && state.readError === null,
    settingsError: open ? state.readError : null,
    retrySettings,
  };
};

function readSettingsForWorkspace(
  savedQuery: UseQueryResult<SettingsSnapshot>,
  selected: string | null,
  loadedSnapshot: SettingsSnapshot | null,
) {
  // A cached snapshot can predate the selected repository. Keep the selection until the read settles.
  if (
    selected &&
    savedQuery.data &&
    savedQuery.data !== loadedSnapshot &&
    !savedQuery.data.workspaces[selected] &&
    (savedQuery.isFetching || savedQuery.isError)
  ) {
    return { data: undefined, isPending: savedQuery.isFetching, error: savedQuery.error };
  }
  return savedQuery;
}

function settingsReadAction(
  state: SettingsSnapshotState,
  open: boolean,
  policy: SettingsWorkspaceSelectionPolicy,
  query: Pick<UseQueryResult<SettingsSnapshot>, "data" | "error" | "isPending">,
  retained: RetainedSettingsDraft | null,
): SettingsSnapshotAction | null {
  // The close effect keeps the draft before it resets the state.
  if (!open) return null;
  if (state.policy !== policy) {
    return { type: "opened", snapshot: query.data ?? null, policy, retained };
  }
  if (query.data !== undefined && query.data !== state.loadedSnapshot) {
    return { type: "received", snapshot: query.data, retained };
  }
  // A failed read stays visible while Retry has no result yet.
  const error = query.error ? errorMessage(query.error) : null;
  if (!query.isPending && state.readError !== error) return { type: "readSettled", error };
  return null;
}

function settingsSnapshotReducer(
  state: SettingsSnapshotState,
  action: SettingsSnapshotAction,
): SettingsSnapshotState {
  switch (action.type) {
    case "acknowledged":
      return { ...state, draftBaseline: action.baseline, snapshotDraft: action.draft };
    case "closed":
      return CLOSED;
    case "runnerForgotten": {
      const { draftBaseline: baseline, snapshotDraft: draft } = state;
      return baseline && draft
        ? { ...state, snapshotDraft: withoutRunnerEdits({ baseline, draft }) }
        : state;
    }
    case "discarded":
      return { ...state, draftBaseline: state.loadedSnapshot, snapshotDraft: state.loadedSnapshot };
    case "opened": {
      const opened = { ...state, policy: action.policy, selectedWorkspaceId: null };
      return action.snapshot ? receiveSnapshot(opened, action.snapshot, action.retained) : opened;
    }
    case "received":
      return receiveSnapshot(state, action.snapshot, action.retained);
    case "readSettled":
      return { ...state, readError: action.error };
    case "draftUpdated":
      return { ...state, snapshotDraft: action.updater(state.snapshotDraft) };
    case "workspaceSelected":
      return { ...state, selectedWorkspaceId: action.workspaceId };
  }
}

/** Rebase the open or retained draft on the received snapshot. */
function receiveSnapshot(
  state: SettingsSnapshotState,
  snapshot: SettingsSnapshot,
  retainedDraft: RetainedSettingsDraft | null,
): SettingsSnapshotState {
  const retained =
    state.draftBaseline && state.snapshotDraft
      ? { baseline: state.draftBaseline, draft: state.snapshotDraft }
      : retainedDraft;
  let snapshotDraft = snapshot;
  let draftBaseline = snapshot;
  if (retained) {
    snapshotDraft = rebaseSettingsDraft(retained.baseline, retained.draft, snapshot);
    draftBaseline = retainSettingsSnapshotUpdateTargets(
      retained.baseline,
      retained.draft,
      snapshot,
    );
  }
  return {
    ...state,
    loadedSnapshot: snapshot,
    draftBaseline,
    snapshotDraft,
    selectedWorkspaceId:
      state.selectedWorkspaceId && snapshotDraft.workspaces[state.selectedWorkspaceId]
        ? state.selectedWorkspaceId
        : state.policy
          ? chooseInitialSettingsWorkspaceId(snapshotDraft, state.policy)
          : null,
  };
}

function getWorkspaceSelection(
  draft: SettingsSnapshot | null,
  workspaceId: string | null,
  policy: SettingsWorkspaceSelectionPolicy,
) {
  const selectedRepoConfig: SettingsRepoConfig | null = workspaceId
    ? (draft?.workspaces[workspaceId] ?? null)
    : null;
  return {
    selectedRepoConfig,
    workspaceIds: draft ? Object.keys(draft.workspaces).sort() : [],
    requiredWorkspaceSelectionUnresolved:
      policy.kind === "required" && draft !== null && workspaceId === null,
    requiredWorkspaceId: policy.kind === "required" ? policy.workspaceId : null,
  };
}

const getUnavailableTargetError = (
  draftBaseline: SettingsSnapshot | null,
  snapshotDraft: SettingsSnapshot | null,
  loadedSnapshot: SettingsSnapshot | null,
): string | null => {
  const missingRole = snapshotDraft?.customAgentRoles.find((role) => {
    const original = draftBaseline?.customAgentRoles.find((saved) => saved.id === role.id);
    return (
      original !== undefined &&
      !loadedSnapshot?.customAgentRoles.some((saved) => saved.id === role.id) &&
      !jsonValuesEqual(original, role)
    );
  });
  if (missingRole)
    return `Custom role ${missingRole.name || missingRole.id} is no longer available. Copy your edits or discard them with Cancel.`;
  const missingWorkspace = Object.keys(snapshotDraft?.workspaces ?? {}).find(
    (id) =>
      !loadedSnapshot?.workspaces[id] &&
      draftBaseline?.workspaces[id] &&
      !jsonValuesEqual(draftBaseline.workspaces[id], snapshotDraft?.workspaces[id]),
  );
  if (missingWorkspace)
    return `Workspace ${missingWorkspace} is no longer available. Copy your edits or discard them with Cancel.`;
  return null;
};
