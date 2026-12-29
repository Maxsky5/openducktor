import { checkoutForRunner, type RepoConfig, type SharedFilesTrust } from "@openducktor/contracts";
import type { SharedFilesTrustChange } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { SettingsConfigError, SharedFilesTrustRecord } from "../../ports/settings-config-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import { definesSharedCommands } from "./shared-commands";
import type { CheckoutSharedSettings } from "./shared-repo-settings-resolver";

/** The trust of the current checkout of a workspace: the commands that the user trusted. */
export type CheckoutTrust = { readonly commandsDigest: string | null };

/**
 * The trust of the current checkout of `config`, or null when the user did not trust it. Trust
 * covers one checkout path, so it ends when the workspace path changes.
 */
export const readCheckoutTrust = (
  checkouts: Pick<WorkspaceCheckoutsPort, "readTrust">,
  config: Pick<RepoConfig, "workspaceId" | "checkouts">,
): Effect.Effect<CheckoutTrust | null, SettingsConfigError> =>
  checkouts
    .readTrust(config.workspaceId)
    .pipe(
      Effect.map((record) =>
        record !== null && record.repoPath === checkoutForRunner(config)?.repoPath
          ? { commandsDigest: record.commandsDigest }
          : null,
      ),
    );

/**
 * The trust state of a checkout with its settings file. A valid file whose commands differ from
 * the trusted commands needs a new trust. A file without commands needs none.
 */
export const sharedFilesTrustOf = (
  trust: CheckoutTrust | null,
  file: CheckoutSharedSettings,
): SharedFilesTrust => {
  if (!trust) return "untrusted";
  return file.state.state === "valid" &&
    definesSharedCommands(file.state.values) &&
    file.commands.digest !== trust.commandsDigest
    ? "commands_changed"
    : "trusted";
};

export type { SharedFilesTrustChange };

/**
 * The trust record of the checkout at `repoPath` after `change`. The runner store applies it in
 * the transaction that changes the record.
 */
export const changedTrustRecord = (
  current: SharedFilesTrustRecord | null,
  repoPath: string,
  change: SharedFilesTrustChange,
): SharedFilesTrustRecord | null => {
  switch (change.kind) {
    case "trust":
      return { repoPath, commandsDigest: change.commandsDigest };
    case "decline":
    case "revoke":
      return null;
    case "saved_commands":
      return current?.repoPath === repoPath
        ? { repoPath, commandsDigest: change.commandsDigest }
        : current;
  }
};
