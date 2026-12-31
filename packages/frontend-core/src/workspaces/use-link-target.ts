import type { RunnerSummary, WorkspaceRecord } from "@openducktor/contracts";
import { useState } from "react";
import { runnerUnavailable } from "../connection/runner-selection";
import { type RunnerChoice, useRunners } from "../queries/runners";
import { linkableRunners } from "./workspace-runner";

export type LinkTarget = ReturnType<typeof useLinkTarget>;

/**
 * The runner that gets a folder of a workspace that it does not have yet. The chosen runner stays
 * the target through status and link changes, until the user changes it.
 */
export function useLinkTarget(workspace: WorkspaceRecord, fixedRunner?: RunnerSummary) {
  const { data: list, error, isPending } = useRunners();
  const [chosenId, select] = useState<string | null>(null);
  const linkable = list ? linkableRunners(workspace, list.runners) : [];
  if (!fixedRunner && chosenId === null && linkable.length > 0)
    select((linkable.find(({ status }) => status === "online") ?? linkable[0]!).runnerId);

  const runnerId = fixedRunner?.runnerId ?? chosenId;
  const runner = fixedRunner ?? list?.runners.find((row) => row.runnerId === runnerId);
  const problem = linkProblem(workspace, runner, runnerId, error);
  const choice: RunnerChoice = {
    runnerId,
    runner: list?.runners.find((row) => row.runnerId === runnerId),
    list,
    select,
    // The dialog shows the problem under the field.
    reason: null,
    ready: problem === null && !!runner && runnerUnavailable(runner) === null,
    isStarting: false,
    showRunner: true,
    isPending: false,
    locked: false,
    options: fixedRunner ? [] : linkable,
  };
  return { runner, problem, choice, isPending: !fixedRunner && isPending };
}

function linkProblem(
  workspace: WorkspaceRecord,
  runner: RunnerSummary | undefined,
  runnerId: string | null,
  error: Error | null,
) {
  if (!runner) {
    if (error) return error.message;
    return runnerId
      ? "This runner is no longer registered. Select another runner."
      : "Every active runner has this workspace. Connect a new runner under Runners.";
  }
  if (workspace.checkouts.some((row) => row.runnerId === runnerId))
    return `${runner.displayName} already has this workspace. Review its folder under Runners.`;
  return null;
}
