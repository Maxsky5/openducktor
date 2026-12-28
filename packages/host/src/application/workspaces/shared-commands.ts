import {
  SHARED_COMMAND_SETTINGS,
  type RepoAction,
  type SharedCommand,
  type SharedCommandSettingName,
  type SharedCommandsReview,
  type SharedRepoSettingsFile,
  type SharedSettingsFileState,
} from "@openducktor/contracts";
import type { RepositoryFilesPort } from "../../ports/repository-files-port";

/** The settings of the file that run commands on this host. Trust covers their exact values. */
type SharedCommandValues = Pick<SharedRepoSettingsFile, SharedCommandSettingName>;

/** True when the file defines a setting that runs commands. */
export const definesSharedCommands = (values: SharedCommandValues): boolean =>
  SHARED_COMMAND_SETTINGS.some((name) => values[name] !== undefined);

/** An action with its fields in a fixed order. `satisfies` fails when the action gets a new field. */
const canonicalAction = (action: RepoAction) =>
  ({
    command: action.command,
    icon: action.icon,
    id: action.id,
    name: action.name,
    runOnWorktreeCreate: action.runOnWorktreeCreate,
    waitBeforeAgentStart: action.waitBeforeAgentStart,
  }) satisfies RepoAction;

/** The digest of `values`. An absent setting has its own value, so added commands change it. */
export const commandsDigestOf = (
  revisionOf: RepositoryFilesPort["revisionOf"],
  { actions, beforeWorktreeRemoval, environment }: SharedCommandValues,
): string =>
  revisionOf(
    JSON.stringify({
      actions: actions ? actions.map(canonicalAction) : null,
      beforeWorktreeRemoval: beforeWorktreeRemoval ?? null,
      ...(environment && {
        environment: Object.fromEntries(
          Object.keys(environment)
            .sort()
            .map((key) => [key, environment[key]]),
        ),
      }),
    }),
  );

/** The commands of `values` as the trust review shows them. */
const commandItemsOf = ({
  actions,
  beforeWorktreeRemoval,
  environment,
}: SharedCommandValues): SharedCommand[] => [
  ...(environment ? [{ setting: "environment" as const, values: environment }] : []),
  ...(actions ?? []).map(({ id, name, command, runOnWorktreeCreate }): SharedCommand => ({
    setting: "actions",
    id,
    name,
    command,
    runOnWorktreeCreate,
  })),
  ...(beforeWorktreeRemoval?.length
    ? [{ setting: "beforeWorktreeRemoval" as const, commands: [...beforeWorktreeRemoval] }]
    : []),
];

/** The commands of a settings file and their digest. A file without readable values has none. */
export const sharedCommandsOf = (
  revisionOf: RepositoryFilesPort["revisionOf"],
  state: SharedSettingsFileState,
): SharedCommandsReview => {
  if (state.state === "invalid" || state.state === "unreadable") return { digest: null, items: [] };
  const values = state.state === "valid" ? state.values : {};
  return { digest: commandsDigestOf(revisionOf, values), items: commandItemsOf(values) };
};
