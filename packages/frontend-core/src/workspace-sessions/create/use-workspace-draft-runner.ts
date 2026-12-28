import type { WorkspaceRecord } from "@openducktor/contracts";
import { useCallback, useEffect } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import type { WorkspaceSessionDraft } from "../../drafts/new-workspace-session-draft-store";
import { useRunnerSelection } from "../../queries/runners";
import { useWorkspaceCheckout } from "../../workspaces/use-workspace-checkout";

export function useWorkspaceDraftRunner(
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  draft: WorkspaceSessionDraft,
) {
  const { drafts, feedback } = useClientConnection();
  const choice = useRunnerSelection(workspace, null, draft.options.runnerId);
  const checkout = useWorkspaceCheckout(workspace, choice.runnerId);
  const { runnerId, select } = choice;
  const store = drafts.newWorkspaceSessions;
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
      const { removedReferenceCount } = store.switchRunner(draft.id, id);
      select(id);
      if (removedReferenceCount)
        feedback.show("warning", "Select the references for this runner", {
          description:
            "The draft kept your text and attachments. Add files, skills or subagents from the new checkout again.",
        });
    },
    [draft.id, draft.options.runnerId, store, feedback, runnerId, select],
  );
  return { choice, selectRunner, checkout: choice.ready ? checkout : null };
}
