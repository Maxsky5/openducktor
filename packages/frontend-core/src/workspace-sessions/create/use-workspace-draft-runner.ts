import type { WorkspaceRecord } from "@openducktor/contracts";
import { useCallback, useEffect } from "react";
import type { ClientConnection } from "../../connection/client-connection";
import { useClientConnection } from "../../connection/client-connection-react";
import type { WorkspaceSessionDraft } from "../../drafts/new-workspace-session-draft-store";
import { useRunners, useRunnerSelection } from "../../queries/runners";
import { useSelectedCheckout } from "../../workspaces/use-workspace-checkout";

function moveDraft(
  store: ClientConnection["drafts"]["newWorkspaceSessions"],
  feedback: ClientConnection["feedback"],
  draftId: string,
  runnerId: string,
) {
  const { removedReferenceCount } = store.switchRunner(draftId, runnerId);
  if (removedReferenceCount)
    feedback.show("warning", "Select the references for this runner", {
      description:
        "The draft kept your text and attachments. Add files, skills or subagents from the new checkout again.",
    });
}

export function useWorkspaceDraftRunner(
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  draft: WorkspaceSessionDraft,
) {
  const { drafts, feedback } = useClientConnection();
  const { data: list } = useRunners();
  const saved = draft.options.runnerId;
  // A removed runner cannot start this draft, so the draft moves to the default checkout.
  const removed = !!saved && !!list && !list.runners.some((row) => row.runnerId === saved);
  const choice = useRunnerSelection(workspace, null, removed ? null : saved);
  const checkout = useSelectedCheckout(workspace, choice);
  const { runnerId, select } = choice;
  const store = drafts.newWorkspaceSessions;
  useEffect(() => {
    if (removed && runnerId) moveDraft(store, feedback, draft.id, runnerId);
  }, [store, feedback, draft.id, removed, runnerId]);
  useEffect(() => {
    // Pin the checkout when a default becomes part of a saved draft. Viewing an empty draft is transient.
    if (
      draft.lifecycle === "retained" &&
      !draft.options.runnerId &&
      runnerId &&
      store.getDraft(draft.id) === draft
    )
      store.updateOptions(draft.id, { runnerId });
  }, [store, draft, runnerId]);
  const selectRunner = useCallback(
    (id: string) => {
      if (id === draft.options.runnerId || store.isStarting(draft.id)) return;
      if (id === runnerId) {
        store.updateOptions(draft.id, { runnerId });
        return;
      }
      moveDraft(store, feedback, draft.id, id);
      select(id);
    },
    [draft.id, draft.options.runnerId, store, feedback, runnerId, select],
  );
  return { choice, selectRunner, checkout };
}
