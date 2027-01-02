import type { WorkspaceRecord } from "@openducktor/contracts";
import { useCallback, useEffect } from "react";
import type { ClientConnection } from "../../connection/client-connection";
import { useClientConnection } from "../../connection/client-connection-react";
import type { WorkspaceSessionDraft } from "../../drafts/new-workspace-session-draft-store";
import { useSessionSubjectRunner } from "../use-session-subject-runner";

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
  const { choice, checkout, access, target, removed } = useSessionSubjectRunner(workspace, {
    kind: "draft",
    draft,
  });
  const { runnerId, select } = choice;
  const store = drafts.newWorkspaceSessions;
  const { workspaceId } = workspace;
  useEffect(() => {
    if (removed && runnerId) moveDraft(store, feedback, draft.id, runnerId);
  }, [store, feedback, draft.id, removed, runnerId]);
  useEffect(() => {
    // Pin the checkout when a default becomes part of a saved draft. Viewing an empty draft is transient.
    // A draft that moved to another workspace can render before its view has that workspace.
    if (
      draft.lifecycle === "retained" &&
      draft.workspaceId === workspaceId &&
      !draft.options.runnerId &&
      runnerId &&
      store.getDraft(draft.id) === draft
    )
      store.updateOptions(draft.id, { runnerId });
  }, [store, draft, runnerId, workspaceId]);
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
  return {
    choice,
    selectRunner,
    checkout,
    access,
    target,
  };
}
