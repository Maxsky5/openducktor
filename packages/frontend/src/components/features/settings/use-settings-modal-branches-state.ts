import { useCallback } from "react";
import type { GitBranch } from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { repoBranchesQueryOptions } from "@openducktor/frontend-core/queries/git";

type UseSettingsModalBranchesStateArgs = {
  open: boolean;
  selectedRepoPath: string | null;
};

type SettingsModalBranchesState = {
  selectedRepoBranches: GitBranch[];
  isLoadingSelectedRepoBranches: boolean;
  selectedRepoBranchesError: string | null;
  retrySelectedRepoBranchesLoad: () => void;
};

export const useSettingsModalBranchesState = ({
  open,
  selectedRepoPath,
}: UseSettingsModalBranchesStateArgs): SettingsModalBranchesState => {
  const queryClient = useQueryClient();
  const {
    data: selectedRepoBranches = [],
    error,
    isLoading,
  } = useQuery({
    ...(selectedRepoPath
      ? repoBranchesQueryOptions(selectedRepoPath)
      : repoBranchesQueryOptions("")),
    enabled: open && Boolean(selectedRepoPath),
  });

  // Stable, so the memoized branch fields of Settings skip the renders of other edits.
  const retrySelectedRepoBranchesLoad = useCallback((): void => {
    if (!selectedRepoPath) {
      return;
    }

    void queryClient.invalidateQueries({
      queryKey: repoBranchesQueryOptions(selectedRepoPath).queryKey,
    });
  }, [queryClient, selectedRepoPath]);

  return {
    selectedRepoBranches: open && selectedRepoPath ? selectedRepoBranches : [],
    isLoadingSelectedRepoBranches: open && selectedRepoPath ? isLoading : false,
    selectedRepoBranchesError:
      open && selectedRepoPath && error instanceof Error ? error.message : null,
    retrySelectedRepoBranchesLoad,
  };
};
