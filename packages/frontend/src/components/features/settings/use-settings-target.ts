import type { RunnerWorkspaceRef, WorkspaceRecord } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useRunners, useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { useSelectedWorkspaceAccess } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { readableCheckout } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useState } from "react";
import type { SettingsWorkspaceSelectionPolicy } from "./settings-workspace-selection";
import {
  useSettingsModalSnapshotState,
  useSettingsSnapshotReducer,
  withoutRunnerEdits,
} from "./use-settings-modal-snapshot-state";

type SettingsTarget = {
  open: boolean;
  workspaces: WorkspaceRecord[];
  policy: SettingsWorkspaceSelectionPolicy;
  readFiles: boolean;
};

/**
 * The runner of the pending runner edits, and the draft that an earlier opening kept. The server
 * deletes the settings of a forgotten runner, so the edits of them end too.
 */
function useDraftOwner(dispatch: ReturnType<typeof useSettingsSnapshotReducer>[1]) {
  const { drafts } = useClientConnection();
  const { data: list } = useRunners();
  const isForgotten = (id: string | null | undefined): boolean =>
    !!id && !!list && !list.runners.some((row) => row.runnerId === id);
  const { retained } = drafts.settings;
  const [owner, setOwner] = useState(retained?.runnerId ?? null);
  const forgotten = isForgotten(owner);
  if (forgotten) {
    setOwner(null);
    dispatch({ type: "runnerForgotten" });
  }
  return {
    owner: forgotten ? null : owner,
    setOwner,
    /** True for the one render in which the runner of the pending edits left the list. */
    forgotten,
    isForgotten,
    retained:
      retained && isForgotten(retained.runnerId)
        ? { ...retained, runnerId: null, draft: withoutRunnerEdits(retained) }
        : retained,
  };
}

/** A file source applies to Settings only. It must not move the next session to another computer. */
export function useSettingsTarget({ open, workspaces, policy, readFiles }: SettingsTarget) {
  const [source, setSource] = useState<RunnerWorkspaceRef | null>(null);
  const reducer = useSettingsSnapshotReducer();
  const { owner, setOwner, forgotten, isForgotten, retained } = useDraftOwner(reducer[1]);
  const workspaceId = reducer[0].selectedWorkspaceId ?? policy.workspaceId;
  const repository = readFiles
    ? workspaces.find((row) => row.workspaceId === workspaceId)
    : undefined;
  const selected =
    source && source.workspaceId === repository?.workspaceId && !isForgotten(source.runnerId)
      ? source.runnerId
      : null;
  const machine = useRunnerSelection(owner ? undefined : repository, null, owner ?? selected);
  const { runnerId } = machine;
  // An edit belongs to the settings of its runner. During an outage, a read without the runner has
  // no profiles, and the draft would lose their edits.
  const readable = machine.ready || owner !== null;
  const targetRunnerId =
    readable && machine.list?.runners.length !== 1 ? (runnerId ?? undefined) : undefined;
  const snapshotState = useSettingsModalSnapshotState(
    { open, owner, retained, targetRunnerId, workspaceSelectionPolicy: policy },
    reducer,
  );
  const selectedWorkspace =
    workspaces.find((row) => row.workspaceId === snapshotState.selectedWorkspaceId) ?? null;
  const selectedAccess = useSelectedWorkspaceAccess(selectedWorkspace, machine);
  const select = (id: string) => {
    if (repository) setSource({ workspaceId: repository.workspaceId, runnerId: id });
    else machine.select(id);
  };
  return {
    machine,
    runnerId,
    targetRunnerId,
    select,
    owner,
    setOwner,
    forgotten,
    snapshotState,
    selectedWorkspace,
    selectedAccess,
    selectedCheckout: readableCheckout(selectedAccess),
  };
}
