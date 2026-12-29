import {
  checkoutForRunner,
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

/** Require a checkout for operations that use files on the selected runner. */
export const requireCheckout = (
  repoConfig: Pick<RepoConfig, "workspaceId" | "checkouts">,
  runnerId?: string,
): Effect.Effect<RepoCheckoutConfig, HostValidationError> =>
  Effect.fromNullishOr(checkoutForRunner(repoConfig, runnerId)).pipe(
    Effect.mapError(() => missingCheckout(repoConfig.workspaceId)),
  );
