import type { RunnerSummary, WorkspaceRecord } from "@openducktor/contracts";
import { runnerCandidates } from "@openducktor/core";
import type { CatalogWorkflow } from "@openducktor/workflows";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { runnerBlockReason, runnerStatusLabel } from "../../connection/runner-selection";
import { useRunners } from "../../queries/runners";
import type { TaskWorkflowSource } from "../../queries/use-task-form-workflow";
import { workspaceWorkflowQueryOptions, type WorkspaceWorkflows } from "../../queries/workflows";

const NO_WORKFLOWS: readonly CatalogWorkflow[] = [];

/** One of the several checkouts of a workspace that can supply repository workflows. */
export type WorkflowCheckout = {
  readonly runner: RunnerSummary;
  /** The workflows that a new task can use with this checkout, also those of the server. */
  readonly workflows: readonly CatalogWorkflow[];
  /** In a few words, why the checkout supplies no repository workflow now, or null. */
  readonly problem: string | null;
  readonly error: string | null;
};

const checkoutProblem = (
  runner: RunnerSummary,
  blocked: boolean,
  { data, error }: UseQueryResult<WorkspaceWorkflows>,
): string | null => {
  if (runner.status !== "online") return runnerStatusLabel(runner);
  if (blocked) return "Folder not found";
  if (error) return "Unavailable";
  const { repositoryIssues, repositorySources } = data?.context ?? {};
  if (!repositoryIssues) return null;
  // The host names sources only for a trusted checkout.
  if (!repositorySources) return "Not trusted";
  return Object.keys(repositorySources).length > 0 ? null : "Invalid workflows";
};

/**
 * The checkout that supplies the repository workflows of a new task. An only checkout is the
 * source without a question. Several checkouts are read while the form is open, so the form knows
 * which ones have workflows before it asks.
 */
export function useTaskWorkflowCheckouts(
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts"> | undefined,
  open: boolean,
  chosenRunnerId: string | null,
) {
  const { data: list, error } = useRunners();
  const candidates = workspace ? runnerCandidates(list?.runners ?? [], workspace.checkouts) : [];
  const blocker = (runnerId: string | null) => runnerBlockReason(list, runnerId, workspace);
  const asked = workspace && candidates.length > 1 ? candidates : [];
  const reads = useQueries({
    queries: asked.map(({ runnerId }) => ({
      ...workspaceWorkflowQueryOptions(workspace!, runnerId),
      enabled: open && blocker(runnerId) === null,
      staleTime: 0,
    })),
  });
  if (!workspace) return { source: null, checkouts: [] };
  const [only] = candidates;
  const chosen = asked.some(({ runnerId }) => runnerId === chosenRunnerId) ? chosenRunnerId : null;
  const runnerId = asked.length > 0 ? chosen : (only?.runnerId ?? null);
  const source: TaskWorkflowSource = {
    runnerId,
    reason:
      asked.length > 0 && !chosen
        ? "Choose the runner of this repository workflow, or pick another workflow."
        : (error?.message ?? blocker(runnerId)),
    included: asked.length === 0 && only?.kind === "embedded",
  };
  const checkouts = asked.map((runner, index): WorkflowCheckout => {
    const read = reads[index]!;
    return {
      runner,
      workflows: read.data?.newTaskWorkflows ?? NO_WORKFLOWS,
      problem: checkoutProblem(runner, blocker(runner.runnerId) !== null, read),
      error: read.error?.message ?? null,
    };
  });
  return { source, checkouts };
}
