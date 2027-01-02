import type { WorkspaceRecord } from "@openducktor/contracts";
import { useMemo } from "react";
import { useRunners, useRunnerSelection } from "../queries/runners";
import { useSelectedCheckout } from "../workspaces/use-workspace-checkout";
import type { WorkspaceRunnerRef } from "../workspaces/workspace-runner";
import type { SessionSubject } from "./session-work-folder";

/**
 * The runner that the user chose for new work in a workspace. A removed runner cannot start it, so
 * the default checkout replaces it.
 */
export function useChosenRunner(
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  chosen: string | null | undefined,
  session: Extract<SessionSubject, { kind: "session" }>["record"] | null = null,
) {
  const { data: list } = useRunners();
  const removed = !!chosen && !!list && !list.runners.some((row) => row.runnerId === chosen);
  const choice = useRunnerSelection(workspace, session, removed ? null : chosen);
  const checkout = useSelectedCheckout(workspace, choice);
  const { runnerId } = choice;
  const { workspaceId } = workspace;
  const target = useMemo<WorkspaceRunnerRef | null>(
    () => checkout ?? (runnerId ? { runnerId, workspaceId, repoPath: null } : null),
    [checkout, runnerId, workspaceId],
  );
  return {
    choice,
    checkout,
    /** The chosen runner, also while it is offline, so a draft keeps its last known options. */
    target,
    removed,
  };
}

/** The runner of a session, or the runner that a draft starts on. */
export const useSessionSubjectRunner = (
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">,
  subject: SessionSubject | null,
) =>
  useChosenRunner(
    workspace,
    subject?.kind === "draft" ? subject.draft.options.runnerId : null,
    subject?.kind === "session" ? subject.record : null,
  );
