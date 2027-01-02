import {
  checkoutForRunner,
  type RepoStoreHealth,
  type TaskStoreCheck,
  type WorkspaceCheckout,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import {
  getRepoStoreCategoryLabel,
  getRepoStoreDetail,
  getRepoStoreStatusLabel,
} from "../lib/repo-store-health";
import type { ObservedCheck } from "../types/diagnostics";
import { hasRepository } from "../workspaces/workspace-functions";
import { buildObservedCheck, refreshFailureMessage } from "./diagnostics-check-section";
import type {
  BuildDiagnosticsPanelModelInput,
  DiagnosticsCheckBase,
  DiagnosticsCheckModel,
  DiagnosticsDetailModel,
  DiagnosticsStatus,
  DiagnosticsWorkspaceModel,
} from "./diagnostics-panel-model";

export const NO_WORKSPACE_MESSAGE = "Select a workspace to view workspace checks.";

const TASK_STORE_TITLE = "Task store";

export type WorkspaceDiagnosticsState = {
  model: DiagnosticsWorkspaceModel;
  reasons: string[];
  isLoading: boolean;
  setupWarning: string | null;
};

export const collectWorkspaceState = (
  input: BuildDiagnosticsPanelModelInput,
): WorkspaceDiagnosticsState => {
  const { workspace } = input;
  if (workspace === null) {
    return {
      model: { kind: "none", emptyMessage: NO_WORKSPACE_MESSAGE },
      reasons: [],
      isLoading: false,
      setupWarning: null,
    };
  }
  // No project has no repository setup and no task store check.
  if (!hasRepository(workspace)) {
    return {
      model: { kind: "selected", name: workspace.workspaceName, path: null, checks: [] },
      reasons: [],
      isLoading: false,
      setupWarning: null,
    };
  }
  // Never show results of another workspace under this workspace label.
  const checksMatch = input.checksWorkspaceId === workspace.workspaceId;
  const taskStoreRead: ObservedCheck<TaskStoreCheck> = checksMatch
    ? input.taskStoreCheck
    : { data: null, error: null, failureKind: null, observedAt: null };
  const taskStore = buildTaskStoreCheck(taskStoreRead, input.connectionLive);
  const runnerId = input.runner?.runnerId;
  const checkout = input.runner?.reason ? null : checkoutForRunner(workspace, runnerId);
  const setup = checkRepositorySetup(workspace, runnerId, checkout);

  const reasons: string[] = [];
  // A failed refresh takes priority over a retained earlier result. Without a live connection,
  // every read fails, so the earlier result stays.
  const repoStoreHealth = taskStoreRead.data?.repoStoreHealth ?? null;
  if (taskStoreRead.error !== null && input.connectionLive) {
    reasons.push(refreshFailureMessage(TASK_STORE_TITLE, taskStoreRead.error));
  } else if (repoStoreHealth !== null && !repoStoreHealth.isReady) {
    reasons.push(getRepoStoreDetail(repoStoreHealth));
  }
  return {
    model: {
      kind: "selected",
      name: workspace.workspaceName,
      path: checkout?.repoPath ?? null,
      checks: input.runner?.reason ? [taskStore] : [setup.check, taskStore],
    },
    reasons,
    isLoading: taskStore.status.health === "loading",
    setupWarning: setup.warning,
  };
};

type RepositorySetup = { check: DiagnosticsCheckModel; warning: string | null };

const checkRepositorySetup = (
  { checkouts }: WorkspaceRecord,
  runnerId: string | null | undefined,
  checkout: WorkspaceCheckout | null,
): RepositorySetup => {
  const worktreePath = checkout?.effectiveWorktreeBasePath ?? null;
  if (worktreePath !== null)
    return repositorySetup({ health: "ok", label: "Configured" }, { worktreePath });
  const linked = checkout !== null || checkouts.some((row) => row.runnerId === runnerId);
  // Diagnostics can show a runner that the workspace does not use. That is not a setup problem.
  if (!linked && checkouts.some((row) => row.checkout?.effectiveWorktreeBasePath))
    return repositorySetup(
      { health: "neutral", label: "Not linked" },
      { notice: "This workspace uses another runner." },
    );
  let warning = "This repository is not ready on its runner. Check it under Runners.";
  if (checkout) warning = "Open Runners and choose the worktree folder for this repository.";
  else if (linked)
    warning = "The repository folder is unavailable on this runner. Check it under Runners.";
  else if (checkouts.length === 0) warning = "Open Runners and set up this repository on a runner.";
  return repositorySetup({ health: "warning", label: "Needs setup" }, { warning });
};

const repositorySetup = (
  status: DiagnosticsStatus,
  {
    worktreePath,
    notice = null,
    warning = null,
  }: { worktreePath?: string; notice?: string | null; warning?: string | null },
): RepositorySetup => ({
  check: {
    key: "repository-setup",
    title: "Repository setup",
    status,
    value: null,
    details: worktreePath ? [{ label: "Worktrees", value: worktreePath, isPath: true }] : [],
    notice,
    errors: warning ? [warning] : [],
  },
  warning,
});

const buildTaskStoreCheck = (
  read: ObservedCheck<TaskStoreCheck>,
  connectionLive: boolean,
): DiagnosticsCheckModel => {
  const repoStoreHealth = read.data?.repoStoreHealth ?? null;
  const base: DiagnosticsCheckBase = {
    key: "task-store",
    title: TASK_STORE_TITLE,
    value: null,
    details: repoStoreHealth === null ? [] : buildTaskStoreDetails(repoStoreHealth),
  };
  return buildObservedCheck(base, read, connectionLive, ({ repoStoreHealth: health }) => ({
    status: getTaskStoreStatus(health),
    errors: health.isReady ? [] : [getRepoStoreDetail(health)],
  }));
};

const getTaskStoreStatus = (repoStoreHealth: RepoStoreHealth): DiagnosticsStatus => {
  const label = getRepoStoreStatusLabel(repoStoreHealth);
  switch (repoStoreHealth.status) {
    case "ready":
      return { health: "ok", label };
    case "degraded":
      return { health: "warning", label };
    case "blocking":
      return { health: "failed", label };
  }
};

const buildTaskStoreDetails = (repoStoreHealth: RepoStoreHealth): DiagnosticsDetailModel[] => {
  const details: DiagnosticsDetailModel[] = [];
  if (!repoStoreHealth.isReady) {
    details.push({
      label: "Health",
      value: getRepoStoreCategoryLabel(repoStoreHealth),
      isPath: false,
    });
  }
  details.push({
    label: "Database",
    value: repoStoreHealth.databasePath ?? "Unavailable",
    isPath: repoStoreHealth.databasePath !== null,
  });
  return details;
};
