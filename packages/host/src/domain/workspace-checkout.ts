import {
  checkoutForRunner,
  isNoProjectWorkspace,
  type RepoCheckoutConfig,
  type RepoConfig,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../effect/host-errors";

/** The error of a workspace without a checkout. */
export const missingCheckout = (workspaceId: string) =>
  new HostValidationError({
    field: "workspaceId",
    message: `Workspace ${workspaceId} has no checkout on the selected runner. Set up the repository under Runners before continuing.`,
  });

/** The error of work that needs a repository in No project. */
export const noRepository = () =>
  new HostValidationError({
    field: "workspaceId",
    message: "No project has no repository. Select a repository workspace for this action.",
  });

/** Require a checkout for operations that use files on the selected runner. */
export const requireCheckout = (
  repoConfig: Pick<RepoConfig, "workspaceId" | "checkouts">,
  runnerId?: string,
): Effect.Effect<RepoCheckoutConfig, HostValidationError> =>
  Effect.fromNullishOr(checkoutForRunner(repoConfig, runnerId)).pipe(
    Effect.mapError(() =>
      isNoProjectWorkspace(repoConfig.workspaceId)
        ? noRepository()
        : missingCheckout(repoConfig.workspaceId),
    ),
  );
