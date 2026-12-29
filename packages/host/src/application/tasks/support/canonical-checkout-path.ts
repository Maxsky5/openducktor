import type { RepoConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import { requireCheckout } from "../../../domain/workspace-checkout";
import type { GitPort } from "../../../ports/git-port";

/** The canonical checkout folder of a workspace, as Git reports repository paths. */
export const canonicalCheckoutPath = (
  gitPort: Pick<GitPort, "canonicalizePath">,
  repoConfig: Pick<RepoConfig, "workspaceId" | "checkouts">,
) =>
  requireCheckout(repoConfig).pipe(
    Effect.flatMap(({ repoPath }) => gitPort.canonicalizePath(repoPath)),
  );
