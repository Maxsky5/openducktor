import { useCallback } from "react";
import type { GitBranch } from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { repoBranchesQueryOptions } from "@openducktor/frontend-core/queries/git";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";

type UseSettingsModalBranchesStateArgs = {
  open: boolean;
  selectedCheckout: WorkspaceCheckoutRef | null;
};

type SettingsModalBranchesState = {
  selectedRepoBranches: GitBranch[];
  isLoadingSelectedRepoBranches: boolean;
  selectedRepoBranchesError: string | null;
  retrySelectedRepoBranchesLoad: () => void;
};

export const useSettingsModalBranchesState = ({
  open,
  selectedCheckout,
}: UseSettingsModalBranchesStateArgs): SettingsModalBranchesState => {
  const queryClient = useQueryClient();
  const {
    data: selectedRepoBranches = [],
    error,
    isLoading,
  } = useQuery({
    ...repoBranchesQueryOptions(selectedCheckout),
    enabled: open,
  });

  // Stable, so the memoized branch fields of Settings skip the renders of other edits.
  const retrySelectedRepoBranchesLoad = useCallback((): void => {
    if (!selectedCheckout) {
      return;
    }

    void queryClient.invalidateQueries({
      queryKey: repoBranchesQueryOptions(selectedCheckout).queryKey,
    });
  }, [queryClient, selectedCheckout]);

  return {
    selectedRepoBranches: open && selectedCheckout ? selectedRepoBranches : [],
    isLoadingSelectedRepoBranches: open && selectedCheckout ? isLoading : false,
    selectedRepoBranchesError:
      open && selectedCheckout && error instanceof Error ? error.message : null,
    retrySelectedRepoBranchesLoad,
  };
};
