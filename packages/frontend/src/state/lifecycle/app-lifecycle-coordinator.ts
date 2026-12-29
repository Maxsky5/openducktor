import type { RepoStoreHealth, TaskStoreCheck, WorkspaceRef } from "@openducktor/contracts";
import { isCancelledError } from "@tanstack/react-query";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { ScheduleTask } from "@openducktor/frontend-core/lib/scheduling";
import {
  getBlockingRepoStoreHealth,
  summarizeTaskLoadError,
} from "@openducktor/frontend-core/tasks/task-load-errors";

const TASK_STORE_PREPARATION_TOAST_DELAY_MS = 1_000;

type ToastId = string | number;

export type LifecycleNotificationPort = {
  error: (title: string, description: string) => void;
  loading: (title: string, description: string) => ToastId;
  success: (title: string, description: string) => void;
  dismiss: (id: ToastId) => void;
};

type RepositoryLoadInput = {
  workspaceId: string;
  isCurrent: () => boolean;
  refreshBranches: (force?: boolean) => Promise<void>;
  refreshTaskStoreCheckForRepo: (scope: WorkspaceRef, force?: boolean) => Promise<TaskStoreCheck>;
  loadWorkspaceTasks: (scope: WorkspaceRef) => Promise<void>;
  notifications: LifecycleNotificationPort;
  scheduleTask: ScheduleTask;
};

export const startRepositoryLoad = ({
  workspaceId,
  isCurrent,
  refreshBranches,
  refreshTaskStoreCheckForRepo,
  loadWorkspaceTasks,
  notifications,
  scheduleTask,
}: RepositoryLoadInput): (() => void) => {
  const scope = { workspaceId };
  let disposed = false;
  let taskStorePreparationToastId: ToastId | null = null;
  let hadTaskStorePreparationToast = false;
  let repoStoreHealth: RepoStoreHealth | null = null;
  const isActive = (): boolean => !disposed && isCurrent();

  const dismissTaskStorePreparationToast = (): void => {
    if (taskStorePreparationToastId !== null) {
      notifications.dismiss(taskStorePreparationToastId);
      taskStorePreparationToastId = null;
    }
  };

  const cancelPreparationTimer = scheduleTask(() => {
    if (!isActive()) {
      return;
    }
    hadTaskStorePreparationToast = true;
    taskStorePreparationToastId = notifications.loading(
      "Preparing task store",
      "OpenDucktor is opening the SQLite task store for this repository.",
    );
  }, TASK_STORE_PREPARATION_TOAST_DELAY_MS);

  const taskLoadPromise = (async () => {
    try {
      const taskStoreCheck = await refreshTaskStoreCheckForRepo(scope, false);
      repoStoreHealth = getBlockingRepoStoreHealth(taskStoreCheck);
      if (taskStoreCheck.repoStoreHealth.isReady) {
        cancelPreparationTimer();
        dismissTaskStorePreparationToast();
      }

      try {
        await loadWorkspaceTasks(scope);
      } finally {
        if (!taskStoreCheck.repoStoreHealth.isReady) {
          try {
            const refreshedTaskStoreCheck = await refreshTaskStoreCheckForRepo(scope, true);
            repoStoreHealth = getBlockingRepoStoreHealth(refreshedTaskStoreCheck);
          } catch {
            // The task load is the primary operation; a follow-up diagnostic must not replace its error.
          }
        }
      }

      if (!repoStoreHealth && hadTaskStorePreparationToast && isActive()) {
        dismissTaskStorePreparationToast();
        notifications.success("task store ready", "The task store is ready for this repository.");
      }
    } finally {
      cancelPreparationTimer();
      dismissTaskStorePreparationToast();
    }
  })();

  void refreshBranches(false).catch((cause: unknown) => {
    if (isActive()) {
      notifications.error("Repository branches unavailable", errorMessage(cause));
    }
  });
  void taskLoadPromise.catch((cause: unknown) => {
    if (isActive() && !isCancelledError(cause)) {
      notifications.error(
        "Repository tasks unavailable",
        summarizeTaskLoadError({ error: cause, repoStoreHealth }),
      );
    }
  });

  return () => {
    disposed = true;
    cancelPreparationTimer();
    dismissTaskStorePreparationToast();
  };
};
