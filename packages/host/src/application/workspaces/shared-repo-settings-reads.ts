import {
  ABSENT_FILE_REVISION,
  effectiveDefaultActionId,
  parseSharedSettingsText,
  repoConfigSchema,
  SHARED_KEYED_SETTING_NAMES,
  SHARED_SETTINGS_FILE_PATH,
  sharedSettingKey,
  type EffectiveRepoConfig,
  type ModelDefaultsLevel,
  type RepoConfig,
  type SharedSettingEntry,
  type SharedSettingField,
  type SharedSettingNeed,
  type SharedSettingsFileState,
  type WorkspaceRef,
  checkoutForRunner,
} from "@openducktor/contracts";
import { Effect, type Result } from "effect";
import { parseConfig } from "../../config/parse-config";
import { checkoutConfigOf, joinRepoConfig } from "../../config/server-settings";
import { workspaceMatchesScope, workspaceScopeMismatch } from "../../domain/workspace-scope";
import { HostValidationError } from "../../effect/host-errors";
import {
  type CheckoutFiles,
  problemOfFileError,
  type RepositoryFileError,
  type RepositoryFilesPort,
} from "../../ports/repository-files-port";
import type { SettingsConfigError, SettingsConfigPort } from "../../ports/settings-config-port";
import type {
  CheckoutInventory,
  WorkspaceCheckoutsPort,
} from "../../ports/workspace-checkouts-port";
import { sharedCommandsOf } from "./shared-commands";
import { readCheckoutTrust, sharedFilesTrustOf } from "./shared-files-trust";
import {
  resolveSharedRepoSettings,
  type CheckoutSharedSettings,
  type SharedSettingsResolution,
} from "./shared-repo-settings-resolver";

/** The saved identity and paths of a workspace, without the values that a shared file can supply. */
export type LocalRepoConfig = Omit<RepoConfig, SharedSettingField>;

/** The key of the resolved settings of a read. Only this module and the test doubles use it. */
export const repoSettingsResolution: unique symbol = Symbol("repoSettingsResolution");

/**
 * The settings of a workspace for one operation: the saved values and, for a trusted checkout, the
 * settings file over them. The operation reads shared values only through `requireShared`.
 */
export type RepoSettingsRead = {
  readonly local: LocalRepoConfig;
  readonly [repoSettingsResolution]: Pick<
    SharedSettingsResolution,
    "config" | "overrides" | "blocked"
  >;
};

/** The settings of a workspace with the default models that it inherits. */
export type RepoSettingsWithModels = RepoSettingsRead & {
  /** The defaults of the runner, then of all runners. */
  readonly inheritedModels: readonly ModelDefaultsLevel[];
};

type NeedName<Need extends SharedSettingNeed> = Need extends SharedSettingEntry
  ? Need["name"]
  : Need;

/** The settings that an operation with `Needs` can read. */
export type RepoConfigFor<Needs extends readonly SharedSettingNeed[]> = LocalRepoConfig &
  Pick<RepoConfig, SharedSettingField<NeedName<Needs[number]>>>;

/** The ports that a settings read uses: the checkout files and the trust of the workspace. */
export type RepoSettingsSources = {
  readonly files: RepositoryFilesPort;
  readonly checkouts: Pick<WorkspaceCheckoutsPort, "readTrust">;
};

/** A checkout that the host opened, or the failure to open it. */
export type OpenedCheckout = Result.Result<CheckoutFiles, RepositoryFileError>;

/** The error of a read of a workspace that the settings do not have. */
export const workspaceNotConfigured = (workspaceId: string) =>
  new HostValidationError({
    field: "workspaceId",
    message: `Workspace is not configured: ${workspaceId}`,
  });

/** The saved settings of the server and the checkouts of the runner of the workspaces. */
export type SavedRepoConfigSource = {
  readonly settingsConfig: Pick<SettingsConfigPort, "readRepoConfig">;
  readonly runnerId: string;
  readonly checkouts: Pick<WorkspaceCheckoutsPort, "read">;
};

/**
 * The saved settings of a workspace with its checkout, and the local values of the shared
 * settings: one server read and one runner read. With a scope, the read fails when the workspace
 * no longer matches it.
 */
export const readSavedCheckout = (
  { settingsConfig, runnerId, checkouts }: SavedRepoConfigSource,
  workspace: string | WorkspaceRef,
) =>
  Effect.gen(function* () {
    const workspaceId = workspace instanceof Object ? workspace.workspaceId : workspace;
    const [saved, checkout] = yield* Effect.all(
      [settingsConfig.readRepoConfig(workspaceId), checkouts.read(workspaceId)],
      { concurrency: 2 },
    );
    if (!saved) return yield* workspaceNotConfigured(workspaceId);
    const config = yield* parseConfig(
      repoConfigSchema,
      joinRepoConfig(saved, checkoutConfigOf(runnerId, checkout)),
    );
    if (workspace instanceof Object && !workspaceMatchesScope(workspace, config))
      return yield* workspaceScopeMismatch();
    return { config, machine: checkout };
  });

/**
 * The current settings file of a checkout and its commands. A checkout that the host cannot open
 * and a file that it cannot read are unreadable states, not errors.
 */
export const readCheckoutSharedSettings = (
  revisionOf: RepositoryFilesPort["revisionOf"],
  checkout: OpenedCheckout,
): Effect.Effect<CheckoutSharedSettings> =>
  (checkout._tag === "Failure"
    ? Effect.fail(checkout.failure)
    : checkout.success.readFile(SHARED_SETTINGS_FILE_PATH)
  ).pipe(
    Effect.map((read): SharedSettingsFileState => {
      if (read.state === "missing") return { state: "missing", revision: ABSENT_FILE_REVISION };
      const parsed = parseSharedSettingsText(read.text);
      return parsed.ok
        ? { state: "valid", revision: read.revision, values: parsed.values }
        : { state: "invalid", revision: read.revision, text: read.text, problem: parsed.problem };
    }),
    Effect.catchTag("RepositoryFileError", (error) =>
      Effect.succeed<SharedSettingsFileState>({
        state: "unreadable",
        problem: problemOfFileError(error),
      }),
    ),
    Effect.map((state) => ({ state, commands: sharedCommandsOf(revisionOf, state) })),
  );

/**
 * The settings of a checkout that has no trusted file, or of the server alone: the saved values.
 * The saved default can name a repository action, a runner action, or no action, so the default
 * follows `effectiveDefaultActionId`.
 */
export const localRepoSettingsRead = (saved: RepoConfig): RepoSettingsRead => {
  const { items, defaultActionId } = saved.actions;
  const config = {
    ...saved,
    actions: { items, defaultActionId: effectiveDefaultActionId(items, defaultActionId) },
  };
  return {
    local: saved,
    [repoSettingsResolution]: { config, overrides: new Set(), blocked: null },
  };
};

/**
 * Reads the settings of `saved` for one operation. Only a trusted checkout reads its settings file,
 * once. A file problem blocks settings; it does not fail the read.
 */
export const readRepoSettingsOf = (
  { files, checkouts }: RepoSettingsSources,
  saved: RepoConfig,
  machine?: CheckoutInventory | null,
): Effect.Effect<RepoSettingsRead, SettingsConfigError> =>
  Effect.gen(function* () {
    const trust = yield* readCheckoutTrust(checkouts, saved);
    const selected = checkoutForRunner(saved);
    const trusted = trust !== null && selected !== null;
    if (!trusted && !machine?.overrides && !machine?.local) return localRepoSettingsRead(saved);
    const missing = { state: "missing", revision: ABSENT_FILE_REVISION } as const;
    const file = trusted
      ? yield* readCheckoutSharedSettings(
          files.revisionOf,
          yield* files.openCheckout(selected.repoPath).pipe(Effect.result),
        )
      : { state: missing, commands: sharedCommandsOf(files.revisionOf, missing) };
    return {
      local: saved,
      [repoSettingsResolution]: resolveSharedRepoSettings(
        saved,
        file,
        sharedFilesTrustOf(trusted ? trust : null, file),
        undefined,
        machine ?? {},
      ),
    };
  });

/**
 * The effective settings of a read. A broken shared file does not fail it: blocked settings keep
 * their local values and `blockedSharedSettings` names them.
 */
export const effectiveRepoConfigOf = (read: RepoSettingsWithModels): EffectiveRepoConfig => {
  const { config, blocked } = read[repoSettingsResolution];
  return {
    ...config,
    blockedSharedSettings: blocked,
    inheritedModels: [...read.inheritedModels],
  };
};

const isEntryNeed = (need: SharedSettingNeed): need is SharedSettingEntry => need instanceof Object;

const needLabel = (need: SharedSettingNeed) =>
  isEntryNeed(need) ? `${need.name} ${need.entry}` : need;

const isWholeKeyedNeed = (need: SharedSettingNeed) =>
  !isEntryNeed(need) && SHARED_KEYED_SETTING_NAMES.some((name) => name === need);

/**
 * True when a broken trusted file blocks the need. A whole keyed setting is blocked, because the
 * file entries are unknown. One entry is usable with its local override.
 */
const isBlocked = (
  resolution: RepoSettingsRead[typeof repoSettingsResolution],
  need: SharedSettingNeed,
) => {
  const blocked = resolution.blocked;
  if (!blocked?.names.includes(isEntryNeed(need) ? need.name : need)) return false;
  return !isEntryNeed(need) || !resolution.overrides.has(sharedSettingKey(need));
};

/**
 * The settings of an operation that uses the shared settings `needs`. It fails when a broken
 * trusted file blocks one of them. Call it before the first side effect of the operation.
 */
export const requireShared = <const Needs extends readonly SharedSettingNeed[]>(
  read: RepoSettingsRead,
  needs: Needs,
): Effect.Effect<RepoConfigFor<Needs>, HostValidationError> => {
  const resolution = read[repoSettingsResolution];
  const blockedNeeds = needs.filter((need) => isBlocked(resolution, need));
  if (!resolution.blocked || blockedNeeds.length === 0) return Effect.succeed(resolution.config);
  const { problem } = resolution.blocked;
  const advice = blockedNeeds.some(isWholeKeyedNeed)
    ? "A local override replaces one entry, not a whole setting. To continue, fix the file or revoke trust under Runners."
    : "To continue without the file, set a local override for these settings or revoke trust under Runners.";
  return Effect.fail(
    new HostValidationError({
      field: problem.field ? `${problem.path}:${problem.field}` : problem.path,
      message: `${problem.message} ${problem.nextAction} This operation needs ${blockedNeeds.map(needLabel).join(", ")}. ${advice}`,
    }),
  );
};
