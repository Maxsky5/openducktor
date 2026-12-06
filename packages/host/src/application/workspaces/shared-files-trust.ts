import type { RepoConfig, SharedFilesTrust, WorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import type {
  SettingsConfigError,
  SettingsConfigPort,
  SharedFilesTrustRecord,
} from "../../ports/settings-config-port";
import { definesSharedCommands } from "./shared-commands";
import type { CheckoutSharedSettings } from "./shared-repo-settings-resolver";

/** The trust of the current checkout of a workspace: the commands that the user trusted. */
export type CheckoutTrust = { readonly commandsDigest: string | null };

/**
 * The trust of the current checkout of `config`, or null when the user did not trust it. Trust
 * covers one checkout path, so it ends when the workspace path changes.
 */
export const readCheckoutTrust = (
  settingsConfig: Pick<SettingsConfigPort, "readSharedFilesTrust">,
  config: Pick<RepoConfig, "workspaceId" | "repoPath">,
): Effect.Effect<CheckoutTrust | null, SettingsConfigError> =>
  settingsConfig
    .readSharedFilesTrust(config.workspaceId)
    .pipe(
      Effect.map((record) =>
        record?.repoPath === config.repoPath ? { commandsDigest: record.commandsDigest } : null,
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

/** A change of the trust of the shared files of a workspace. */
export type SharedFilesTrustChange =
  /** Trusts the current checkout and the reviewed commands. */
  | { readonly kind: "trust"; readonly commandsDigest: string | null }
  | { readonly kind: "revoke" }
  /** The user saved these commands, so a trusted checkout trusts them. Other trust stays. */
  | { readonly kind: "saved_commands"; readonly commandsDigest: string };

/** The trust record of the checkout at `repoPath` after `change`. */
export const changedTrustRecord = (
  current: SharedFilesTrustRecord | null,
  { repoPath }: WorkspaceRef,
  change: SharedFilesTrustChange,
): SharedFilesTrustRecord | null => {
  switch (change.kind) {
    case "trust":
      return { repoPath, commandsDigest: change.commandsDigest };
    case "revoke":
      return null;
    case "saved_commands":
      return current?.repoPath === repoPath
        ? { repoPath, commandsDigest: change.commandsDigest }
        : current;
  }
};
