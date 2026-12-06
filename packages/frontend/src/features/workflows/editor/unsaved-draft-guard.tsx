import { LogOut } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { useStore } from "zustand";
import {
  type RouteLeaveGuard,
  useRouteLeaveGuard,
} from "@/components/layout/workspace-preview-transition-guard";
import { ConfirmDialog } from "@/components/features/confirm/confirm-dialog";
import { workflowPath } from "../workflow-routes";
import type { SaveStatus } from "./model/draft-autosave";
import type { EditorStore } from "./model/editor-store";

/**
 * Holds a route change that leaves the editor while a draft save waits or runs, and lets it go
 * when the save ends. It asks only when a save failed or a newer host draft stopped the autosave,
 * because the change is only in the editor until the host saves it. The route change of a
 * draft-only workflow rename goes to the saved workflow ID, so it passes. A workflow that is no
 * longer on the host lets every route change pass, since nothing can save.
 */
/** What staying in the editor keeps: the conflict choice, a retry, or the unsaved change. */
const leaveWarning = (conflict: boolean, save: SaveStatus): string => {
  if (conflict) return "A newer draft is on the host. Stay to reload it or to keep your edits.";
  if (save.status === "failed") return `It did not save: ${save.message} Stay to retry it.`;
  return "Stay to keep it.";
};

export function UnsavedDraftGuard({ store }: { store: EditorStore }): ReactElement {
  const save = useStore(store, (state) => state.save);
  const conflict = useStore(store, (state) => state.syncNotice?.kind === "conflict");
  const [pending, setPending] = useState<{ proceed: () => void; reset: () => void } | null>(null);
  const guard = useMemo(
    (): RouteLeaveGuard => ({
      blocks: (current, next) => {
        const { save: status, workflowId, syncNotice } = store.getState();
        return (
          syncNotice?.kind !== "missing" &&
          status.status !== "saved" &&
          next.pathname !== current.pathname &&
          next.pathname !== workflowPath(workflowId)
        );
      },
      ask: (proceed, reset) => {
        const state = store.getState();
        // A save in a conflict would fail, so the editor asks at once.
        if (state.save.status === "failed" || state.syncNotice?.kind === "conflict") {
          setPending({ proceed, reset });
          return;
        }
        // The last edit saves now. The change of route waits for the save store event.
        state.flushSave();
        const unsubscribe = store.subscribe(({ save }) => {
          if (save.status === "saving") return;
          unsubscribe();
          if (save.status === "saved") proceed();
          else setPending({ proceed, reset });
        });
      },
    }),
    [store],
  );
  useRouteLeaveGuard(guard);
  return (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (open || !pending) return;
        pending.reset();
        setPending(null);
      }}
      title="Leave the editor"
      description="The last change did not save."
      icon={LogOut}
      impact={{
        changes: ["Lose the last change"],
        warning: leaveWarning(conflict, save),
      }}
      confirmLabel="Leave"
      variant="destructive"
      pending={false}
      error={null}
      onConfirm={() => {
        // The last edit saves now, so it does not wait for the autosave pause. A conflict keeps
        // the newer host draft.
        if (!conflict) store.getState().flushSave();
        pending?.proceed();
        setPending(null);
      }}
    />
  );
}
