import type { AgentModelDefault, GitTargetBranch, RepoConfig } from "@openducktor/contracts";
import { resolveModelDefault, resolveNamingModel } from "@openducktor/core";
import { NAMING_PROMPT_KEYS } from "@openducktor/workflows";
import { Effect } from "effect";
import {
  requireShared,
  type RepoConfigFor,
  type RepoSettingsWithModels,
} from "./shared-repo-settings-reads";
import type { WorkspaceSessionDestination } from "./workspace-session-target";

/**
 * The shared settings that each kind of operation reads. An operation asks only for the settings
 * that it uses, so a broken shared file stops only the operations that need it. A local override
 * of a needed setting keeps the operation usable. Each list keeps its literal type, so
 * `requireShared` gives the operation only these fields.
 */

/** A task, a session, or a merge with a target branch. Without its own target, it inherits one. */
export type TargetBranchOwner = { readonly targetBranch?: GitTargetBranch | null | undefined };

/** The repository default target, for an owner without a target of its own. */
export const DEFAULT_TARGET_SETTINGS = ["defaultTargetBranch"] as const;

/** The repository default target, when one of `owners` has no target of its own. */
export const targetBranchSettings = (owners: readonly TargetBranchOwner[]) =>
  owners.some(({ targetBranch }) => !targetBranch) ? DEFAULT_TARGET_SETTINGS : [];

/** The prefix of new task and chat branches, which the ownership rule also reads. */
export const BRANCH_PREFIX_SETTINGS = ["branchPrefix"] as const;

/** The override and the append of each prompt that an operation builds. */
export const promptSettings = (promptKeys: Iterable<string>) =>
  [...promptKeys].flatMap((entry) => [
    { name: "promptOverrides", entry } as const,
    { name: "promptAppends", entry } as const,
  ]);

/** The model default of one role. A role without one falls back to `REPOSITORY_MODEL_SETTINGS`. */
const roleModelSettings = (role: string) => [{ name: "agentDefaults", entry: role } as const];

/** The repository model default. */
const REPOSITORY_MODEL_SETTINGS = ["defaultModel"] as const;

/** The naming model and the prompts of branch and title naming. */
export const NAMING_SETTINGS = ["namingModel" as const, ...promptSettings(NAMING_PROMPT_KEYS)];

/** The rule of which local branches `tasks` own: the prefix and the target of each task. */
export const branchOwnershipSettings = (tasks: readonly TargetBranchOwner[]) => [
  ...BRANCH_PREFIX_SETTINGS,
  ...targetBranchSettings(tasks),
];

/** The cleanup of `tasks`: branch ownership and the commands before a worktree removal. */
export const cleanupSettings = (tasks: readonly TargetBranchOwner[]) => [
  ...branchOwnershipSettings(tasks),
  "beforeWorktreeRemoval" as const,
  "environment" as const,
];

/** The settings of the cleanup of a task. */
export type CleanupConfig = RepoConfigFor<ReturnType<typeof cleanupSettings>>;

/**
 * The settings of a close. A close that keeps the worktree runs no cleanup command and deletes no
 * branch, so it needs no shared setting. `owner` is the task, or the merge whose target the cleanup
 * protects.
 */
export const closeSettings = (removeWorktree: boolean, owner: TargetBranchOwner) =>
  removeWorktree ? cleanupSettings([owner]) : [];

/** The commands before a worktree removal, for a cleanup that knows its branches already. */
export const CLEANUP_COMMAND_SETTINGS = ["beforeWorktreeRemoval", "environment"] as const;

/**
 * The new worktree of a task: its branch name, which the naming model can write and which must
 * differ from the target, and its copies and actions.
 */
export const taskWorktreeSetupSettings = (task: TargetBranchOwner) => [
  "branchPrefix" as const,
  ...targetBranchSettings([task]),
  ...NAMING_SETTINGS,
  "worktreeCopyPaths" as const,
  "actions" as const,
  "environment" as const,
];

/**
 * The destination of a new chat. A new worktree, from a new or an existing branch, reads its
 * copies and actions. Only a missing branch name reads the naming settings and the prefix, because
 * the naming model then names the branch and the prefix gives the fallback name.
 */
export const workspaceSessionDestinationSettings = (
  input: WorkspaceSessionDestination | { location: "session_folder" },
) => {
  if (input.location !== "local_worktree") return [];
  const { worktree } = input;
  return [
    "worktreeCopyPaths" as const,
    "actions" as const,
    "environment" as const,
    ...(worktree.branchName === null ? ["branchPrefix" as const, ...NAMING_SETTINGS] : []),
  ];
};

/**
 * A chat worktree that a restore creates again: its copies and actions, and the default target. A
 * session without a target branches from it, and a failed restore never deletes it.
 */
export const WORKSPACE_SESSION_WORKTREE_SETTINGS = [
  "defaultTargetBranch",
  "worktreeCopyPaths",
  "actions",
  "environment",
] as const;

/**
 * The settings of an operation that names a chat or a branch. Without a naming model of the
 * repository, the one of the runner applies, else the one of all runners.
 */
export const withNamingModel = <Config extends Pick<RepoConfig, "namingModel">>(
  { inheritedModels }: RepoSettingsWithModels,
  config: Config,
): Config => ({
  ...config,
  namingModel: config.namingModel ?? resolveNamingModel(inheritedModels)?.model,
});

/** A default model and the settings page that holds it, for a message about the model. */
export type SavedModelDefault = {
  readonly model: AgentModelDefault;
  readonly settings: "Settings > Repositories > Agents" | "Settings > Models";
};

/**
 * The model default of a session: of the repository, else of the runner, else of all runners. In
 * each level, the role default wins over the default model. Each repository step needs only its own
 * setting, so a local role default keeps the read usable when the shared file is broken. A session
 * without a role reads only the default models.
 */
export const readModelDefault = (read: RepoSettingsWithModels, role: string | null) =>
  Effect.gen(function* () {
    const ofRepository = (model: AgentModelDefault): SavedModelDefault => ({
      model,
      settings: "Settings > Repositories > Agents",
    });
    if (role !== null) {
      const roleDefault = (yield* requireShared(read, roleModelSettings(role))).agentDefaults[role];
      if (roleDefault) return ofRepository(roleDefault);
    }
    const { defaultModel } = yield* requireShared(read, REPOSITORY_MODEL_SETTINGS);
    if (defaultModel) return ofRepository(defaultModel);
    const inherited = resolveModelDefault(read.inheritedModels, role);
    return (
      inherited &&
      ({ model: inherited.model, settings: "Settings > Models" } satisfies SavedModelDefault)
    );
  });
