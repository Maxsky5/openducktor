import { useState } from "react";
import {
  REMOTE_CHECKOUTS_CAPABILITY,
  REMOTE_SHARED_REPO_FILES_CAPABILITY,
  type RepoSharedSettingsReview,
} from "@openducktor/contracts";
import { useHostCapability } from "../connection/use-host-capability";
import type { WorkspaceCheckoutRef } from "../workspaces/workspace-runner";
import { useSharedRepoSettingsReview } from "./shared-repo-files";

export const checkoutReviewNeeded = (review: RepoSharedSettingsReview) =>
  review.trust === "commands_changed" ||
  (review.trust === "untrusted" &&
    (review.settings.state !== "missing" || review.workflows.length > 0));

export function checkoutReviewProblems(review: RepoSharedSettingsReview) {
  const files = [review.settings, ...review.workflows];
  return files.flatMap((file) =>
    file.state === "unreadable" || file.state === "invalid" ? [file.problem] : [],
  );
}

/** Each open checks the files again. A cached revision cannot authorize a checkout. */
export function useCheckoutReviewOnOpen(scope: WorkspaceCheckoutRef) {
  const manages = useHostCapability(REMOTE_CHECKOUTS_CAPABILITY);
  const shared = useHostCapability(REMOTE_SHARED_REPO_FILES_CAPABILITY);
  const read = useSharedRepoSettingsReview(manages && shared ? scope : null);
  const [dismissedRevision, setDismissedRevision] = useState<string | null>(null);
  const { data } = read;
  const mismatch =
    data &&
    (data.runnerId !== scope.runnerId ||
      data.workspaceId !== scope.workspaceId ||
      data.repoPath !== scope.repoPath);
  const error =
    read.error ??
    (mismatch
      ? new Error("The checkout changed. Reopen this workspace to review its current folder.")
      : null);
  const review =
    data &&
    !mismatch &&
    read.isFetchedAfterMount &&
    data.reviewRevision !== dismissedRevision &&
    checkoutReviewNeeded(data)
      ? data
      : null;
  return {
    review,
    error,
    refreshing: read.isFetching,
    retry: () => void read.refetch(),
    dismiss: () => {
      if (review) setDismissedRevision(review.reviewRevision);
    },
  };
}
