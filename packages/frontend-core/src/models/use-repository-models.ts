import type { EffectiveRepoConfig, RunnerSummary, WorkspaceRecord } from "@openducktor/contracts";
import { type RepositoryModels, repositoryReadTargets } from "@openducktor/core";
import { type UseQueryResult, useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { repoConfigQueryOptions } from "../queries/workspace";

/** The config reads of every open repository, each with the runners that use its answer. */
const repositoryReads = (
  workspaces: readonly WorkspaceRecord[],
  runners: readonly RunnerSummary[],
) => {
  const online = new Set(
    runners.filter(({ status }) => status === "online").map(({ runnerId }) => runnerId),
  );
  return workspaces.flatMap(({ workspaceId, workspaceName, checkouts }) => {
    const known = new Set(
      checkouts.filter(({ checkout }) => checkout).map(({ runnerId }) => runnerId),
    );
    return repositoryReadTargets(
      checkouts.map(({ runnerId }) => runnerId),
      (runnerId) => known.has(runnerId) && online.has(runnerId),
    ).map(({ readBy, runnerIds }) => ({
      workspaceId,
      workspaceName,
      runnerIds,
      options: repoConfigQueryOptions(workspaceId, readBy ?? undefined),
    }));
  });
};

const repositoryConfigs = (results: UseQueryResult<EffectiveRepoConfig, Error>[]) =>
  results.map(({ data }) => data);

/**
 * The default models of every open repository, to show which ones use a model. A repository that did
 * not load shows none. The host reads them again when it checks an edit, and names one that it
 * cannot read, so old or missing data here never decides a save.
 */
export function useRepositoryModels(
  workspaces: readonly WorkspaceRecord[],
  runners: readonly RunnerSummary[],
): RepositoryModels[] {
  const reads = useMemo(() => repositoryReads(workspaces, runners), [runners, workspaces]);
  const configs = useQueries({
    queries: reads.map(({ options }) => options),
    combine: repositoryConfigs,
  });
  return useMemo(
    () =>
      reads.flatMap(({ workspaceId, workspaceName, runnerIds }, index): RepositoryModels[] => {
        const config = configs[index];
        if (!config) return [];
        const { defaultModel, namingModel, agentDefaults } = config;
        return [
          { workspaceId, workspaceName, runnerIds, defaultModel, namingModel, agentDefaults },
        ];
      }),
    [configs, reads],
  );
}
