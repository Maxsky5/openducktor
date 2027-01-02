import { useState } from "react";
import {
  REMOTE_CHECKOUTS_CAPABILITY,
  REMOTE_SHARED_REPO_FILES_CAPABILITY,
  type RepoSharedSettingsReview,
  type RunnerSummary,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { runnerUnavailable } from "../connection/runner-selection";
import { useHostCapability } from "../connection/use-host-capability";
import type { WorkspaceCheckoutRef } from "../workspaces/workspace-runner";
import { useReviewWithWorkspaceActions } from "./checkout-overrides";
import { useSharedRepoSettingsReview } from "./shared-repo-files";

export const hasRepositoryTrustSettings = (review: RepoSharedSettingsReview) =>
  review.settings.state !== "missing" ||
  review.workflows.length > 0 ||
  review.trust === "trusted" ||
  review.trust === "commands_changed";

/** The review cache is keyed by workspace and runner. A folder change invalidates its contents. */
export function useFolderReview(scope: WorkspaceCheckoutRef | null, enabled = true) {
  const { data, error, isPending, isFetched, isFetching, isFetchedAfterMount, refetch } =
    useSharedRepoSettingsReview(scope, enabled);
  const mismatch =
    scope &&
    data &&
    (data.runnerId !== scope.runnerId ||
      data.workspaceId !== scope.workspaceId ||
      data.repoPath !== scope.repoPath);
  return {
    data: error || mismatch ? undefined : data,
    error:
      error ??
      (mismatch ? new Error("The repository folder changed. Read the folder again.") : null),
    isPending,
    isFetched,
    isFetching,
    isFetchedAfterMount,
    refetch,
  };
}

/** An offline binding loses its path. Keep a mounted editor tied to the last folder until the runner reports it again. */
export function useRunnerFolderSettings(workspace: WorkspaceRecord, runner: RunnerSummary) {
  const { workspaceId } = workspace;
  const { runnerId } = runner;
  const binding = workspace.checkouts.find((item) => item.runnerId === runnerId);
  const current = binding?.checkout;
  const [opened, setOpened] = useState({ workspaceId, runnerId, current });
  const same = workspaceId === opened.workspaceId && runnerId === opened.runnerId;
  if (!same || (current && current !== opened.current)) {
    setOpened({ workspaceId, runnerId, current });
  }
  const details = current ?? (same ? opened.current : null);
  const folder =
    binding && details && runner.status !== "revoked" ? { ...details, runnerId } : null;
  const scope = folder && { workspaceId, runnerId, repoPath: folder.repoPath };
  const unavailable =
    runnerUnavailable(runner) ??
    (binding && !current ? `Check the repository folder on ${runner.displayName}.` : undefined);
  const review = useFolderReview(scope, !unavailable);
  const read = { ...review, data: useReviewWithWorkspaceActions(review.data, workspaceId) };
  return { binding, folder, scope, read, unavailable };
}

const checkoutReviewNeeded = (review: RepoSharedSettingsReview) =>
  review.trust === "commands_changed" ||
  (review.trust === "untrusted" && hasRepositoryTrustSettings(review));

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
  const read = useFolderReview(manages && shared ? scope : null);
  const [dismissedRevision, setDismissedRevision] = useState<string | null>(null);
  const { data, error } = read;
  const review =
    data &&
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
