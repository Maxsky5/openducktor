import type { PropsWithChildren, ReactElement } from "react";
import { useRuntimeCatalogBootstrap } from "@openducktor/frontend-core/queries/use-runtime-catalog-bootstrap";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useQueries } from "@tanstack/react-query";
import { useHostTaskStreamControllerFactory } from "@openducktor/frontend-core/tasks/use-host-task-stream";
import {
  useRequiredContext,
  useRuntimeDefinitionsContext,
  useTaskControlContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  useChecksOperationsContext,
  useWorkspaceOperationsContext,
  WorkspaceStateContext,
} from "../app-state-contexts";
import { useHostRuntimeStatusDirectory } from "@openducktor/frontend-core/sessions/session-contexts";
import { useAppLifecycle } from "../lifecycle/use-app-lifecycle";

export function AppLifecycleStateProvider({ children }: PropsWithChildren): ReactElement {
  const { activeWorkspace, workspaces } = useRequiredContext(
    WorkspaceStateContext,
    "AppLifecycleStateProvider",
  );
  const { refreshBranches, clearBranchData } = useWorkspaceOperationsContext();
  const { runtimeDefinitions, loadRepoRuntimeCatalog } = useRuntimeDefinitionsContext();
  const runtimeStatus = useHostRuntimeStatusDirectory();
  const { refreshTaskStoreCheckForRepo } = useChecksOperationsContext();
  const { loadWorkspaceTasks } = useTaskControlContext();
  const taskStreamControllerFactory = useHostTaskStreamControllerFactory();

  const { data: runners } = useRunners();
  // A single runner shares the snapshot that the shell already observes.
  useQueries({
    queries:
      runners && runners.runners.length > 1
        ? runners.runners
            .filter((runner) => runner.status === "online")
            .map(({ runnerId }) => settingsSnapshotQueryOptions(runnerId))
        : [],
    combine: () => null,
  });

  useRuntimeCatalogBootstrap({
    workspaces,
    activeWorkspace,
    runtimeDefinitions,
    statusForRunner: runtimeStatus.forRunner,
    loadRepoRuntimeCatalog,
  });

  useAppLifecycle({
    activeWorkspace,
    openWorkspaces: workspaces,
    refreshBranches,
    refreshTaskStoreCheckForRepo,
    loadWorkspaceTasks,
    clearBranchData,
    taskStreamControllerFactory,
  });

  return <>{children}</>;
}
