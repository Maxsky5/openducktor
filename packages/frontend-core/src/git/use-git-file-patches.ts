import {
  GIT_FILE_PATCH_CAPABILITY,
  type GitFileDiff,
  type GitFilePatch,
  type GitFilePatchRequest,
} from "@openducktor/contracts";
import { queryOptions, useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useMemo } from "react";
import { connectionHost } from "../connection/client-connection";
import { useHostCapability } from "../connection/use-host-capability";
import { gitQueryKeys } from "../queries/git";
import type { DiffDataState, DiffScope } from "./contracts";

type PatchGroup = Exclude<GitFilePatchRequest["scope"], "uncommitted">;
type PatchSource = Pick<
  DiffDataState,
  "repo" | "worktreePath" | "comparisonReference" | "scopeStatesByScope"
>;
type PatchRow = {
  group: PatchGroup;
  row: GitFileDiff;
  patch: NonNullable<GitFileDiff["deferredPatch"]>;
};

/** Only the view holds this state. List queries and write snapshots keep the original Git rows. */
export type GitFileDiffView = GitFileDiff & {
  patchRead?:
    | { kind: "loading" }
    | { kind: "error"; message: string; retry: () => void }
    | { kind: "ready"; truncated: boolean };
};

export const gitPatchIdentity = (row: GitFileDiff) => row.deferredPatch?.hash ?? row.diff;

const patchOptions = (
  { repo, worktreePath, comparisonReference }: PatchSource,
  { row, patch, group }: PatchRow,
  supported: boolean,
) => {
  const directory = worktreePath ?? repo?.repoPath;
  const targetBranch = group === "target" ? comparisonReference : undefined;
  return queryOptions({
    queryKey: [
      ...gitQueryKeys.all,
      "file-patch",
      repo?.runnerId,
      repo?.workspaceId,
      directory,
      group,
      targetBranch,
      row.file,
      patch.hash,
    ],
    queryFn: async ({ client, signal }) => {
      if (!repo || !directory) throw new Error("Open the checkout to read this patch.");
      if (!supported) throw new Error("Update the host to read individual Git patches.");
      const result = await connectionHost(client).gitGetFilePatch(
        {
          runnerId: repo.runnerId,
          workspaceId: repo.workspaceId,
          workingDir: worktreePath ?? undefined,
          scope: group,
          file: row.file,
          originalPath: patch.originalPath,
          untracked: patch.untracked,
          targetBranch: targetBranch ?? undefined,
        },
        signal,
      );
      if (result.hash !== patch.hash) {
        await client.invalidateQueries({
          queryKey: gitQueryKeys.directory(
            group === "target" ? "worktree-status" : "local-changes",
            repo,
            directory,
          ),
        });
        throw new Error("This file changed. Refresh the changes and review the file again.");
      }
      return result;
    },
    staleTime: Infinity,
    gcTime: 0,
  });
};

const combineReads = (results: UseQueryResult<GitFilePatch>[]) =>
  results.map(({ data, error, refetch, isFetching }) => ({ data, error, refetch, isFetching }));

/** Read only expanded files. A new hash replaces the query, so a late reply cannot enter another row. */
export function useGitFilePatches(
  source: PatchSource,
  scope: DiffScope | "history",
  expanded: (group: PatchGroup, path: string) => boolean,
) {
  const supported = useHostCapability(GIT_FILE_PATCH_CAPABILITY);
  const states = source.scopeStatesByScope;
  const selected = useMemo(() => {
    const entries: PatchRow[] = [];
    const add = (group: PatchGroup, rows: GitFileDiff[]) => {
      for (const row of rows) {
        if (row.deferredPatch && expanded(group, row.file))
          entries.push({ group, row, patch: row.deferredPatch });
      }
    };
    const local = states.uncommitted.localChanges;
    if (scope === "target") add("target", states.target.fileDiffs);
    if (scope === "uncommitted" && local) {
      for (const group of ["unstaged", "staged", "conflicted"] as const)
        add(group, local[group].fileDiffs);
    }
    return entries;
  }, [expanded, scope, states]);
  const reads = useQueries({
    queries: selected.map((row) => patchOptions(source, row, supported)),
    combine: combineReads,
  });
  return useMemo(() => {
    if (!selected.length) return states;
    const views = new Map<GitFileDiff, GitFileDiffView>();
    for (const [index, { row }] of selected.entries()) {
      const result = reads[index];
      if (result?.data) {
        views.set(row, {
          ...row,
          diff: result.data.diff,
          patchRead: { kind: "ready", truncated: result.data.truncated },
        });
      } else if (result?.error && !result.isFetching) {
        views.set(row, {
          ...row,
          patchRead: {
            kind: "error",
            message: result.error.message,
            retry: () => void result.refetch(),
          },
        });
      } else views.set(row, { ...row, patchRead: { kind: "loading" } });
    }
    const project = <T extends { fileDiffs: GitFileDiff[] }>(group: T) => ({
      ...group,
      fileDiffs: group.fileDiffs.map((row) => views.get(row) ?? row),
    });
    if (scope === "target") return { ...states, target: project(states.target) };
    const local = states.uncommitted.localChanges;
    if (!local) return states;
    return {
      ...states,
      uncommitted: {
        ...project(states.uncommitted),
        localChanges: {
          ...local,
          staged: project(local.staged),
          unstaged: project(local.unstaged),
          conflicted: project(local.conflicted),
        },
      },
    };
  }, [reads, scope, selected, states]);
}
