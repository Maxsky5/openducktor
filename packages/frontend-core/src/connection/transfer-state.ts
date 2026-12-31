import type { TransferOwner, TransferSnapshot } from "@openducktor/contracts";
import { partialMatchKey, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { createStore } from "zustand/vanilla";
import { runnerQueryKeys } from "../queries/runner-keys";

import { agentSessionQueryKeys } from "../queries/agent-sessions";
import { taskQueryKeys } from "../queries/tasks";
import { workspaceSessionQueryKeys } from "../queries/workspace-sessions";
import { sideChatQueryKeys } from "../queries/side-chats";
import { subagentQueryKeys } from "../queries/subagents";
import { sessionSnoozeQueryKeys } from "../queries/session-snoozes";
import { sessionDirectoryQueryKeys } from "../queries/session-directory";
import { gitQueryKeys } from "../queries/git";

function invalidateTransfers(
  client: QueryClient,
  workspaceId: string,
  moves: TransferSnapshot["moves"],
) {
  const keys: QueryKey[] = [
    sessionDirectoryQueryKeys.workspace(workspaceId),
    [...sideChatQueryKeys.all, workspaceId],
    [...subagentQueryKeys.all, workspaceId],
    [...sessionSnoozeQueryKeys.all, workspaceId],
  ];
  const runners = new Set<unknown>();
  for (const move of moves) {
    runners.add(move.sourceRunnerId);
    runners.add(move.targetRunnerId);
    if (move.kind === "task") {
      keys.push(taskQueryKeys.repoDataPrefix(move), agentSessionQueryKeys.list(move, move.taskId));
    } else keys.push([...workspaceSessionQueryKeys.all, workspaceId]);
  }
  void client.invalidateQueries({
    predicate: ({ queryKey }) =>
      keys.some((key) => partialMatchKey(queryKey, key)) ||
      (queryKey[0] === gitQueryKeys.all[0] &&
        queryKey[1] !== "canonical-path" &&
        runners.has(queryKey[2]) &&
        queryKey[3] === workspaceId),
  });
}

export function createTransferState(client: QueryClient) {
  const store = createStore<{
    dialog: { owner: TransferOwner; visible: boolean } | null;
    snapshots: Record<string, TransferSnapshot>;
  }>(() => ({ dialog: null, snapshots: {} }));
  return {
    store,
    open: (owner: TransferOwner) => store.setState({ dialog: { owner, visible: true } }),
    close() {
      const { dialog } = store.getState();
      if (dialog) store.setState({ dialog: { ...dialog, visible: false } });
    },
    dismiss() {
      if (!store.getState().dialog?.visible) store.setState({ dialog: null });
    },
    reset() {
      store.setState({ snapshots: {} });
      void client.resetQueries({ queryKey: runnerQueryKeys.transferReviews });
      return client.resetQueries({ queryKey: runnerQueryKeys.transferBaseline });
    },
    apply(snapshot: TransferSnapshot) {
      const { workspaceId, moves, revision } = snapshot;
      const { snapshots } = store.getState();
      const previous = snapshots[workspaceId];
      if (previous && previous.revision >= revision) return;
      store.setState({ snapshots: { ...snapshots, [workspaceId]: snapshot } });

      const committed = moves.filter(
        (move) =>
          move.decision === "committed" &&
          previous?.moves.find((old) => old.moveId === move.moveId)?.decision !== "committed",
      );
      const cleaned = previous?.moves.some(
        (old) =>
          old.cleanup.length && !moves.find((move) => move.moveId === old.moveId)?.cleanup.length,
      );
      if (committed.length || cleaned)
        void client.resetQueries({
          queryKey: [...runnerQueryKeys.transferReviews, { workspaceId }],
        });
      if (committed.length) invalidateTransfers(client, workspaceId, committed);
    },
  };
}
