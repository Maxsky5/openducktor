import {
  SHARED_WORKFLOWS_DIRECTORY,
  SHARED_WORKFLOW_FILE_SUFFIX,
  type SharedSettingsFileState,
} from "@openducktor/contracts";
import type { SharedFilesTrustChange } from "@openducktor/contracts/runner-link";
import { Effect, Result } from "effect";
import type { RepositoryFilesPort } from "../../ports/repository-files-port";
import { HostValidationError } from "../../effect/host-errors";
import { readCheckoutSharedSettings } from "./shared-repo-settings-reads";

type ReviewedFile = { path: string; revision: string } | { path: string; state: "unreadable" };

export const checkoutReviewRevision = (
  revisionOf: RepositoryFilesPort["revisionOf"],
  settings: SharedSettingsFileState,
  workflows: readonly ReviewedFile[],
) =>
  revisionOf(
    JSON.stringify({
      settings: settings.state === "unreadable" ? null : settings.revision,
      workflows: workflows.map((file) => [file.path, "revision" in file ? file.revision : null]),
    }),
  );

/** Check the exact file set again on the machine that saves the grant, after branch claims. */
export const verifyCheckoutGrant = (
  files: RepositoryFilesPort,
  repoPath: string | undefined,
  change: Extract<SharedFilesTrustChange, { kind: "trust" }>,
) =>
  Effect.gen(function* () {
    if (!repoPath || !change.reviewRevision)
      return yield* new HostValidationError({
        field: "reviewRevision",
        message: "Review the repository folder and its shared files before granting trust.",
      });
    const checkout = yield* files.openCheckout(repoPath);
    const { state, commands } = yield* readCheckoutSharedSettings(
      files.revisionOf,
      Result.succeed(checkout),
    );
    if (state.state === "unreadable")
      return yield* new HostValidationError({
        field: "reviewRevision",
        message: `${state.problem.message} ${state.problem.nextAction}`,
      });
    const paths = yield* checkout.listFiles(
      SHARED_WORKFLOWS_DIRECTORY,
      SHARED_WORKFLOW_FILE_SUFFIX,
    );
    const workflows: ReviewedFile[] = [];
    for (const path of paths) {
      const file = yield* checkout.readFile(path);
      if (file.state === "file") workflows.push({ path, revision: file.revision });
    }
    if (
      checkout.root !== repoPath ||
      change.commandsDigest !== commands.digest ||
      change.reviewRevision !== checkoutReviewRevision(files.revisionOf, state, workflows)
    )
      return yield* new HostValidationError({
        field: "reviewRevision",
        message:
          "The repository or its shared files changed. Review the current checkout before granting trust.",
      });
  });
