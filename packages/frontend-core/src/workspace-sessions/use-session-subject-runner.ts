import type { WorkspaceRecord } from "@openducktor/contracts";
import { useMemo } from "react";
import { useRunners, useRunnerSelection } from "../queries/runners";
import { useSelectedWorkspaceAccess } from "../workspaces/use-workspace-checkout";
import { readableCheckout, type WorkspaceRunnerRef } from "../workspaces/workspace-runner";
import type { SessionSubject } from "./session-work-folder";

/**
 * The runner of a session, or the runner that a draft starts on. A removed runner cannot start a
 * draft, so the default checkout replaces it.
 */
export function useSessionSubjectRunner(
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  subject: SessionSubject | null,
) {
  const { data: list } = useRunners();
  const saved = subject?.kind === "draft" ? subject.draft.options.runnerId : null;
  const removed = !!saved && !!list && !list.runners.some((row) => row.runnerId === saved);
  const choice = useRunnerSelection(
    workspace,
    subject?.kind === "session" ? subject.record : null,
    removed ? null : saved,
  );
  const access = useSelectedWorkspaceAccess(workspace, choice);
  const { runnerId } = choice;
  const { workspaceId } = workspace;
  const target = useMemo<WorkspaceRunnerRef | null>(
    () => access ?? (runnerId ? { runnerId, workspaceId, repoPath: null } : null),
    [access, runnerId, workspaceId],
  );
  return {
    choice,
    /** The checkout for Git work. No project has none. */
    checkout: readableCheckout(access),
    /** The workspace on its ready runner, for work that needs no repository. */
    access,
    /** The chosen runner, also while it is offline, so a draft keeps its last known options. */
    target,
    removed,
  };
}
