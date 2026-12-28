import type { RunnerWorkspaceRef, WorkspaceRecord } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { useSelectedCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { useState } from "react";
import type { SettingsWorkspaceSelectionPolicy } from "./settings-workspace-selection";
import {
  useSettingsModalSnapshotState,
  useSettingsSnapshotReducer,
} from "./use-settings-modal-snapshot-state";

type SettingsTarget = {
  open: boolean;
  workspaces: WorkspaceRecord[];
  policy: SettingsWorkspaceSelectionPolicy;
  readFiles: boolean;
};

/** A file source applies to Settings only. It must not move the next session to another computer. */
export function useSettingsTarget({ open, workspaces, policy, readFiles }: SettingsTarget) {
  const { drafts } = useClientConnection();
  const [owner, setOwner] = useState(drafts.settings.retained?.runnerId ?? null);
  const [source, setSource] = useState<RunnerWorkspaceRef | null>(null);
  const reducer = useSettingsSnapshotReducer();
  const workspaceId = reducer[0].selectedWorkspaceId ?? policy.workspaceId;
  const repository = readFiles
    ? workspaces.find((row) => row.workspaceId === workspaceId)
    : undefined;
  const selected =
    source && source.workspaceId === repository?.workspaceId ? source.runnerId : null;
  const machine = useRunnerSelection(owner ? undefined : repository, null, owner ?? selected);
  const { runnerId } = machine;
  // An edit belongs to the settings of its runner. During an outage, a read without the runner has
  // no profiles, and the draft would lose their edits.
  const readable = machine.ready || owner !== null;
  const targetRunnerId =
    readable && machine.list?.runners.length !== 1 ? (runnerId ?? undefined) : undefined;
  const snapshotState = useSettingsModalSnapshotState(
    { open, runnerId, targetRunnerId, workspaceSelectionPolicy: policy },
    reducer,
  );
  const selectedWorkspace =
    workspaces.find((row) => row.workspaceId === snapshotState.selectedWorkspaceId) ?? null;
  const selectedCheckout = useSelectedCheckout(selectedWorkspace, machine);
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
    snapshotState,
    selectedWorkspace,
    selectedCheckout,
  };
}
