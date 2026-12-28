import {
  checkoutForRunner,
  type RepoStoreHealth,
  type TaskStoreCheck,
} from "@openducktor/contracts";
import {
  getRepoStoreCategoryLabel,
  getRepoStoreDetail,
  getRepoStoreHealth,
  getRepoStoreStatusLabel,
  isRepoStoreReady,
} from "../lib/repo-store-health";
import type { ObservedCheck } from "../types/diagnostics";
import { hasTaskStoreCheckFailure } from "./check-diagnostics";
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
  // Never show results of another workspace under this workspace label.
  const checksMatch = input.checksWorkspaceId === workspace.workspaceId;
  const taskStoreRead: ObservedCheck<TaskStoreCheck> = checksMatch
    ? input.taskStoreCheck
    : { data: null, error: null, failureKind: null, observedAt: null };
  const taskStore = buildTaskStoreCheck(taskStoreRead, input.connectionLive);
  const checkout = input.runner?.reason
    ? null
    : checkoutForRunner(workspace, input.runner?.runnerId);
  const worktreePath = checkout?.effectiveWorktreeBasePath ?? null;
  const setupWarning = !checkout
    ? "Attach a checkout on this runner in repository settings."
    : worktreePath === null
      ? "Configure the worktree path in repository settings."
      : null;

  const reasons: string[] = [];
  // A failed refresh takes priority over a retained earlier result. Without a live connection,
  // every read fails, so the earlier result stays.
  const repoStoreHealth = getRepoStoreHealth(taskStoreRead.data);
  if (taskStoreRead.error !== null && input.connectionLive) {
    reasons.push(refreshFailureMessage(TASK_STORE_TITLE, taskStoreRead.error));
  } else if (repoStoreHealth !== null && hasTaskStoreCheckFailure(taskStoreRead.data)) {
    reasons.push(getRepoStoreDetail(repoStoreHealth));
  }
  return {
    model: {
      kind: "selected",
      name: workspace.workspaceName,
      path: checkout?.repoPath ?? null,
      checks: input.runner?.reason
        ? [taskStore]
        : [buildRepositorySetupCheck(worktreePath, setupWarning), taskStore],
    },
    reasons,
    isLoading: taskStore.status.health === "loading",
    setupWarning,
  };
};

const buildRepositorySetupCheck = (
  worktreePath: string | null,
  setupWarning: string | null,
): DiagnosticsCheckModel => {
  return {
    key: "repository-setup",
    title: "Repository setup",
    status:
      worktreePath !== null
        ? { health: "ok", label: "Configured" }
        : { health: "warning", label: "Needs setup" },
    value: null,
    details:
      worktreePath !== null ? [{ label: "Worktrees", value: worktreePath, isPath: true }] : [],
    notice: null,
    errors: setupWarning ? [setupWarning] : [],
  };
};

const buildTaskStoreCheck = (
  read: ObservedCheck<TaskStoreCheck>,
  connectionLive: boolean,
): DiagnosticsCheckModel => {
  const repoStoreHealth = getRepoStoreHealth(read.data);
  const base: DiagnosticsCheckBase = {
    key: "task-store",
    title: TASK_STORE_TITLE,
    value: null,
    details: repoStoreHealth === null ? [] : buildTaskStoreDetails(repoStoreHealth),
  };
  return buildObservedCheck(base, read, connectionLive, ({ repoStoreHealth: health }) => ({
    status: getTaskStoreStatus(health),
    errors: isRepoStoreReady(health) ? [] : [getRepoStoreDetail(health)],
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
  if (!isRepoStoreReady(repoStoreHealth)) {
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
