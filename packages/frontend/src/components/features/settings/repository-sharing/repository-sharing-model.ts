import {
  effectiveRepoActions,
  SHARED_SCALAR_SETTING_NAMES,
  sharedFileEntries,
  sharedSettingConfigValue,
  sharedSettingFileValue,
  sharedSettingKey,
  withSharedSettingConfigValue,
  withSharedSettingFileValue,
  withLocalAction,
  type RepoAction,
  type RepoActions,
  type RepoSharedSettingsReview,
  type SettingsRepoConfig,
  type SettingsSnapshot,
  type SharedRepoSettingsFile,
  type SharedSettingTarget,
  type SharedSettingValue,
} from "@openducktor/contracts";
import type { SharedRepoSettingsReviewRead } from "@openducktor/frontend-core/queries/shared-repo-files";

/**
 * Where a setting takes its value from, as the sharing control of the setting shows it.
 * - `local`: the settings file does not set it.
 * - `shared`: the repository value applies, and the editor of the setting edits it.
 * - `override`: the file sets it, and the local value applies.
 * - `untrusted`: the file sets it, but the checkout is not trusted, so the local value applies.
 * - `blocked`: operations cannot use the setting until the user fixes the cause.
 */
export type SharingStatus = "local" | "shared" | "override" | "untrusted" | "blocked";

/** What the status of a setting depends on. */
export type SharingSource = {
  readonly workspaceId: string;
  readonly review: RepoSharedSettingsReview;
  /** The shared draft, or the values of the file. Null when the file is invalid or unreadable. */
  readonly file: SharedRepoSettingsFile | null;
};

/** A file without settings, the base of a draft when the checkout has no file. */
export const EMPTY_SHARED_SETTINGS: SharedRepoSettingsFile = { version: 1 };

/** The values of the file of a review, or null when the file is invalid or unreadable. */
export const reviewFileOf = (review: RepoSharedSettingsReview): SharedRepoSettingsFile | null => {
  if (review.settings.state === "valid") return review.settings.values;
  if (review.settings.state === "missing") return EMPTY_SHARED_SETTINGS;
  return null;
};

export const hasOverride = (local: SettingsRepoConfig, target: SharedSettingTarget): boolean =>
  (local.sharedSettingOverrides ?? []).includes(sharedSettingKey(target));

/** The config with the local value of a setting on or off. */
export const withOverride = (
  local: SettingsRepoConfig,
  target: SharedSettingTarget,
  override: boolean,
): SettingsRepoConfig => {
  const key = sharedSettingKey(target);
  const keys = new Set(local.sharedSettingOverrides ?? []);
  if (override) keys.add(key);
  else keys.delete(key);
  const { sharedSettingOverrides: _keys, ...rest } = local;
  return keys.size === 0 ? rest : { ...rest, sharedSettingOverrides: [...keys].sort() };
};

/** Mark only server edits. The shared draft and inherited checkout values stay independent. */
export function markServerEdits(previous: SettingsRepoConfig, edited: SettingsRepoConfig) {
  let next = edited;
  if (previous.hooks.beforeWorktreeRemoval !== edited.hooks.beforeWorktreeRemoval)
    next = withOverride(next, { name: "beforeWorktreeRemoval" }, true);
  if (previous.worktreeCopyPaths !== edited.worktreeCopyPaths)
    next = withOverride(next, { name: "worktreeCopyPaths" }, true);
  if (previous.actions !== edited.actions) {
    const existing = new Map(previous.actions.items.map((action) => [action.id, action]));
    for (const action of edited.actions.items) {
      if (existing.get(action.id) !== action)
        next = withOverride(next, { name: "actions", entry: action.id }, true);
      existing.delete(action.id);
    }
    for (const entry of existing.keys())
      next = withOverride(next, { name: "actions", entry }, false);
  }
  return next;
}

export const machineSetting = ({ name }: SharedSettingTarget) =>
  name === "actions" || name === "beforeWorktreeRemoval" || name === "worktreeCopyPaths";

/**
 * The value that the upgrade kept on this checkout. A server override replaces it, and it applies
 * again without the override. Undefined when the runner has its own override of the setting.
 */
export const keptValueOf = (
  { review: { local, overrides } }: SharingSource,
  target: SharedSettingTarget,
): SharedSettingValue | undefined => {
  if (target.name === "actions") {
    if (overrides.actions?.some(({ id }) => id === target.entry)) return undefined;
    return local.actions?.find(({ action }) => action.id === target.entry)?.action;
  }
  if (target.name !== "beforeWorktreeRemoval" && target.name !== "worktreeCopyPaths")
    return undefined;
  if (overrides[target.name]) return undefined;
  // The upgrade keeps an empty list for a setting without a value.
  return local[target.name]?.length ? local[target.name] : undefined;
};

/** Clearing a server override must not leave a value active on other runners. */
export function followRepository(local: SettingsRepoConfig, target: SharedSettingTarget) {
  const next = withOverride(local, target, false);
  if (!machineSetting(target)) return next;
  return withSharedSettingConfigValue(next, target, target.name === "actions" ? undefined : []);
}

export const repositoryValueOf = (source: SharingSource, target: SharedSettingTarget) =>
  source.file ? sharedSettingFileValue(source.file, source.workspaceId, target) : undefined;

export const sharingStatusOf = (
  source: SharingSource,
  local: SettingsRepoConfig,
  target: SharedSettingTarget,
): SharingStatus => {
  const override = hasOverride(local, target);
  const inRepository = repositoryValueOf(source, target) !== undefined;
  // The review names the settings that the saved file blocks. An override unblocks a setting, but
  // not an action: operations need all actions, so a block of the actions holds for each of them.
  if (source.review.blocked?.names.includes(target.name)) {
    if (target.name === "actions") return inRepository ? "blocked" : "local";
    return override ? "override" : "blocked";
  }
  if (!inRepository) return "local";
  if (source.review.trust === "untrusted" || source.review.trust === "declined") return "untrusted";
  return override ? "override" : "shared";
};

/**
 * The settings whose editors edit the repository value: each setting of the file in `shared`
 * status. The actions list edits its actions with `actionsAfterEdit`.
 */
export const repositoryEditedTargets = (
  source: SharingSource,
  local: SettingsRepoConfig,
): SharedSettingTarget[] => {
  if (!source.file) return [];
  const targets: SharedSettingTarget[] = [
    ...SHARED_SCALAR_SETTING_NAMES.map((name) => ({ name })),
    ...sharedFileEntries(source.workspaceId, source.file).entries.map(({ name, entry }) => ({
      name,
      entry,
    })),
  ];
  return targets.filter((target) => sharingStatusOf(source, local, target) === "shared");
};

/** The config that the editors show: each repository-edited setting has its repository value. */
export const viewOf = (
  local: SettingsRepoConfig,
  file: SharedRepoSettingsFile,
  workspaceId: string,
  targets: readonly SharedSettingTarget[],
): SettingsRepoConfig =>
  targets.reduce(
    (config, target) =>
      withSharedSettingConfigValue(
        config,
        target,
        sharedSettingFileValue(file, workspaceId, target),
      ),
    local,
  );

/**
 * The local config after an edit of the view. A repository-edited setting keeps its local value,
 * unless the edit removes the value, such as a delete or a clear: then the setting leaves the
 * repository and the local config, so no hidden local value applies after it. Remove from
 * repository is not an edit of the view, and it keeps the local value.
 */
export const localAfterEdit = (
  local: SettingsRepoConfig,
  edited: SettingsRepoConfig,
  targets: readonly SharedSettingTarget[],
): SettingsRepoConfig =>
  targets.reduce(
    (config, target) =>
      withSharedSettingConfigValue(
        config,
        target,
        sharedSettingConfigValue(edited, target) === undefined
          ? undefined
          : sharedSettingConfigValue(local, target),
      ),
    edited,
  );

/** The file after an edit of the view: each repository-edited setting that changed takes its value. */
export const fileAfterEdit = (
  file: SharedRepoSettingsFile,
  workspaceId: string,
  view: SettingsRepoConfig,
  edited: SettingsRepoConfig,
  targets: readonly SharedSettingTarget[],
): SharedRepoSettingsFile =>
  targets.reduce((current, target) => {
    const value = sharedSettingConfigValue(edited, target);
    return Object.is(value, sharedSettingConfigValue(view, target))
      ? current
      : withSharedSettingFileValue(current, workspaceId, target, value);
  }, file);

const actionTarget = (entry: string) => ({ name: "actions", entry }) as const;

const editsRepositoryAction = (source: SharingSource, local: SettingsRepoConfig, id: string) =>
  sharingStatusOf(source, local, actionTarget(id)) === "shared";

/**
 * The actions that the actions list shows: the repository actions in file order, then the local
 * actions. A repository action in `shared` status shows its repository value, any other its local
 * action when it has one.
 */
export const actionsViewOf = (source: SharingSource, local: SettingsRepoConfig): RepoActions => ({
  items: effectiveRepoActions(
    local.actions.items,
    source.file?.actions ?? [],
    (id) => !editsRepositoryAction(source, local, id),
  ),
  // The choice can name an action that only the runner has, so the view does not replace it.
  defaultActionId: local.actions.defaultActionId,
});

/** The file with `actions` as its repository actions. */
const withFileActions = (
  file: SharedRepoSettingsFile,
  actions: RepoAction[],
): SharedRepoSettingsFile => {
  const { actions: _actions, ...rest } = file;
  return actions.length > 0 ? { ...rest, actions } : rest;
};

/**
 * The local actions and the file after an edit of the actions view. An edit of an action in
 * `shared` status changes the file, and any other edit the local actions. The order of each group
 * follows the edit: the repository actions in the file, the others in the local list. A removed
 * action leaves the file and the local actions, as `localAfterEdit` removes a removed value. A new
 * default can name any action, local or repository.
 */
export const actionsAfterEdit = (
  source: SharingSource,
  local: SettingsRepoConfig,
  edited: RepoActions,
) => {
  const view = actionsViewOf(source, local);
  const shown = new Map(view.items.map((action) => [action.id, action]));
  const editedIds = new Set(edited.items.map(({ id }) => id));
  const fileActions = source.file?.actions ?? [];
  const fileById = new Map(fileActions.map((action) => [action.id, action]));

  let actions = local.actions;
  for (const { id } of view.items)
    if (!editedIds.has(id)) actions = withLocalAction(actions, id, undefined);
  for (const action of edited.items) {
    const changed = shown.get(action.id) !== action;
    if (changed && !editsRepositoryAction(source, local, action.id))
      actions = withLocalAction(actions, action.id, action);
  }
  const order = edited.items.map(({ id }) => id);
  const rank = (id: string) => (editedIds.has(id) ? order.indexOf(id) : order.length);
  const items = [...actions.items].sort((a, b) => rank(a.id) - rank(b.id));

  const file = source.file
    ? withFileActions(
        source.file,
        edited.items.flatMap((action) => {
          const saved = fileById.get(action.id);
          if (!saved) return [];
          return [editsRepositoryAction(source, local, action.id) ? action : saved];
        }),
      )
    : null;
  return { local: { items, defaultActionId: edited.defaultActionId }, file };
};

/** A read-only view for warnings. Never copy a shared default into the local draft. */
export function modelDefaultsForReview(
  local: readonly SettingsRepoConfig[],
  reviews: readonly Pick<SharedRepoSettingsReviewRead, "data" | "error">[],
  draftFile: (workspaceId: string) => SharedRepoSettingsFile | undefined,
) {
  const workspaces: SettingsSnapshot["workspaces"] = {};
  const failed: string[] = [];
  let loading = false;
  for (const [index, config] of local.entries()) {
    const { workspaceId, workspaceName } = config;
    const read = reviews[index];
    if (!read) {
      workspaces[workspaceId] = config;
      continue;
    }
    const review = read.data;
    if (
      read.error ||
      review?.blocked?.names.some(
        (name) => name === "defaultModel" || name === "namingModel" || name === "agentDefaults",
      )
    ) {
      failed.push(workspaceName);
      continue;
    }
    if (!review) {
      loading = true;
      continue;
    }
    const file = draftFile(workspaceId) ?? reviewFileOf(review);
    const targets = repositoryEditedTargets({ workspaceId, review, file }, config).filter(
      (target) =>
        target.name === "defaultModel" ||
        target.name === "namingModel" ||
        target.name === "agentDefaults",
    );
    workspaces[workspaceId] = file ? viewOf(config, file, workspaceId, targets) : config;
  }
  const notice = failed.length
    ? `Cannot check model defaults for ${failed.join(", ")}. Check the shared files in Repository settings.`
    : loading
      ? "Checking shared model defaults…"
      : null;
  return { workspaces, notice };
}
