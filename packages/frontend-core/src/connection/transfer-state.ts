import type { TransferOwner, TransferSnapshot } from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { createStore } from "zustand/vanilla";
import { runnerQueryKeys } from "../queries/runner-keys";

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

      const committed = moves.some(
        (move) =>
          move.decision === "committed" &&
          previous?.moves.find((old) => old.moveId === move.moveId)?.decision !== "committed",
      );
      const cleaned = previous?.moves.some(
        (old) =>
          old.cleanup.length && !moves.find((move) => move.moveId === old.moveId)?.cleanup.length,
      );
      if (committed || cleaned)
        void client.resetQueries({
          queryKey: [...runnerQueryKeys.transferReviews, { workspaceId }],
        });
      if (committed)
        void client.invalidateQueries({
          predicate: (q) =>
            q.queryKey.includes(workspaceId) &&
            q.queryKey[0] !== runnerQueryKeys.transferBaseline[0],
        });
    },
  };
}
