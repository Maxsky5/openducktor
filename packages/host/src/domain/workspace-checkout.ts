import type { RepoCheckoutConfig, RepoConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../effect/host-errors";

/** The error of a workspace without a checkout. */
export const missingCheckout = (workspaceId: string) =>
  new HostValidationError({
    field: "workspaceId",
    message: `Workspace ${workspaceId} has no checkout on its runner. Retry the workspace removal, or add the workspace again.`,
  });

/** The checkout of a workspace. A workspace without one is in an incomplete removal. */
export const requireCheckout = (
  repoConfig: Pick<RepoConfig, "workspaceId" | "checkout">,
): Effect.Effect<RepoCheckoutConfig, HostValidationError> =>
  repoConfig.checkout
    ? Effect.succeed(repoConfig.checkout)
    : Effect.fail(missingCheckout(repoConfig.workspaceId));

/** The checkout folder of a workspace, for code that runs inside `Effect.try`. */
export const checkoutRepoPath = (
  repoConfig: Pick<RepoConfig, "workspaceId" | "checkout">,
): string => {
  if (!repoConfig.checkout) throw missingCheckout(repoConfig.workspaceId);
  return repoConfig.checkout.repoPath;
};
