import { runnerWorkspaceKey } from "@openducktor/core";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import {
  REMOTE_SHARED_REPO_FILES_CAPABILITY,
  sharedSettingConfigValue,
  withSharedSettingConfigValue,
  withSharedSettingFileValue,
  type RepoSharedSettingsReview,
  type SettingsRepoConfig,
  type SharedRepoSettingsFile,
  type SharedSettingTarget,
  type SharedSettingValue,
} from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { runnerKeeps } from "@openducktor/frontend-core/queries/checkout-overrides";
import { useFolderReview } from "@openducktor/frontend-core/queries/checkout-review";
import {
  useSharedRepoSettingsWrites,
  useSharedRepoSettingsReviews,
} from "@openducktor/frontend-core/queries/shared-repo-files";
import { useState } from "react";
import {
  actionsAfterEdit,
  actionsViewOf,
  fileAfterEdit,
  followRepository,
  hasOverride,
  keptValueOf,
  localAfterEdit,
  modelDefaultsForReview,
  machineSetting,
  markServerEdits,
  repositoryEditedTargets,
  repositoryValueOf,
  reviewFileOf,
  sharingStatusOf,
  viewOf,
  withOverride,
  type SharingSource,
  type SharingStatus,
} from "./repository-sharing-model";
import {
  isDraftChanged,
  newSharedDraft,
  saveSharedDraft,
  type SharedDraft,
} from "./shared-draft-save";

type UpdateRepoConfig = (updater: (current: SettingsRepoConfig) => SettingsRepoConfig) => void;

/** The sharing of one setting and the actions that its menu offers. A null action is not offered. */
type SharedSettingState = {
  readonly status: SharingStatus;
  /** The value in the repository, or undefined when the file does not set it. */
  readonly repositoryValue: SharedSettingValue | undefined;
  /** Copies the local value, or the list that the runner keeps, into the shared file. */
  readonly share: (() => void) | null;
  /** Removes the setting from the shared file. A repository value that applied becomes local. */
  readonly removeFromRepository: (() => void) | null;
  /** Uses the local value. Without one, the local value starts as a copy of the repository value. */
  readonly overrideLocally: (() => void) | null;
  readonly followRepository: (() => void) | null;
  /** The value that this runner keeps while a saved server value replaces it. */
  readonly keptValue: SharedSettingValue | undefined;
  /** Clears the server value, so that the value that this runner keeps applies. Null without one. */
  readonly followKept: (() => void) | null;
};

/** The shared files of the selected repository, for its sharing controls and its trust banner. */
export type SelectedRepositorySharing = {
  readonly scope: WorkspaceCheckoutRef;
  /** The name of the workspace, for the trust review. */
  readonly workspaceName: string;
  /** The latest review. Undefined until the first read ends. */
  readonly review: RepoSharedSettingsReview | undefined;
  /** True until the first read ends. A later read shows the last review meanwhile. */
  readonly firstRead: boolean;
  readonly readError: Error | null;
  readonly retry: () => void;
  /** The sharing of one setting. Null until the review loads. */
  readonly setting: (target: SharedSettingTarget) => SharedSettingState | null;
};

export type RepositorySharing = {
  readonly modelDefaults: ReturnType<typeof modelDefaultsForReview>;
  /** The repository config that the repository sections show: a shared setting has its file value. */
  readonly view: SettingsRepoConfig | null;
  /** Applies an edit of `view`. A shared setting changes in the shared draft, any other locally. */
  readonly update: UpdateRepoConfig;
  /** Null on a host without shared files, or without a saved repository. */
  readonly selected: SelectedRepositorySharing | null;
  /** True when a shared draft has edits to save. */
  readonly dirty: boolean;
  /**
   * Saves each changed shared settings file, before the local settings. A failure throws an error
   * that tells the user what to do, and the drafts stay.
   */
  readonly save: () => Promise<void>;
  readonly discard: () => void;
};

type Drafts = Readonly<Record<string, SharedDraft>>;
const NO_DRAFTS: Drafts = {};

const settingState = (
  source: SharingSource,
  local: SettingsRepoConfig,
  target: SharedSettingTarget,
  edit: {
    readonly file: (change: (file: SharedRepoSettingsFile) => SharedRepoSettingsFile) => void;
    readonly local: UpdateRepoConfig;
  },
): SharedSettingState => {
  const status = sharingStatusOf(source, local, target);
  const repositoryValue = repositoryValueOf(source, target);
  const localValue = sharedSettingConfigValue(local, target);
  const keptValue =
    status === "local" || status === "untrusted" ? keptValueOf(source, target) : undefined;
  // A list that the runner keeps applies while its field is empty, so it is the value to share.
  const ownValue = Array.isArray(keptValue) && !hasOverride(local, target) ? keptValue : localValue;
  const clearOverride = () => edit.local((current) => followRepository(current, target));
  const editable = source.file !== null;
  const writeFile = (value: SharedSettingValue | undefined) =>
    edit.file((file) => withSharedSettingFileValue(file, source.workspaceId, target, value));
  const overrides = status === "shared" || (status === "blocked" && target.name !== "actions");
  return {
    status,
    repositoryValue,
    share:
      editable && status === "local" && ownValue !== undefined
        ? () => {
            writeFile(ownValue);
            clearOverride();
          }
        : null,
    removeFromRepository:
      editable && repositoryValue !== undefined
        ? () => {
            writeFile(undefined);
            edit.local((current) =>
              withOverride(
                status === "shared"
                  ? withSharedSettingConfigValue(current, target, repositoryValue)
                  : current,
                target,
                machineSetting(target) && (status === "shared" || status === "override"),
              ),
            );
          }
        : null,
    overrideLocally: overrides
      ? () =>
          edit.local((current) =>
            withOverride(
              localValue === undefined && repositoryValue !== undefined
                ? withSharedSettingConfigValue(current, target, repositoryValue)
                : current,
              target,
              true,
            ),
          )
      : null,
    followRepository: status === "override" ? clearOverride : null,
    // A kept value that applies shows with the other values of the runner.
    keptValue: runnerKeeps(source.review, target) ? undefined : keptValue,
    followKept: keptValue !== undefined && hasOverride(local, target) ? clearOverride : null,
  };
};

/**
 * The shared settings of the selected repository in Settings: the review of its shared files, the
 * draft of its settings file, and the sharing state of each setting. A shared setting shows its
 * repository value, and its editor edits the draft. The drafts of all repositories save with `save`. Closed
 * Settings drop the drafts.
 */
export const useRepositorySharing = ({
  open,
  readFiles,
  inspectModelDefaults,
  workspace,
  local,
  updateLocal,
}: {
  open: boolean;
  /** Read the selected checkout in Repository settings. */
  readFiles: boolean;
  /** Open checkouts affected by exclusions in Agent runtimes. */
  inspectModelDefaults?: readonly SettingsRepoConfig[];
  /** The saved workspace of `local`. Null for the draft of a workspace that is gone. */
  workspace: WorkspaceCheckoutRef | null;
  local: SettingsRepoConfig | null;
  updateLocal: UpdateRepoConfig;
}): RepositorySharing => {
  const available = useHostCapability(REMOTE_SHARED_REPO_FILES_CAPABILITY);
  const scope = available && open ? workspace : null;
  const review = useFolderReview(readFiles ? scope : null);
  const writes = useSharedRepoSettingsWrites();
  const [drafts, setDrafts] = useState(NO_DRAFTS);
  if (!open && drafts !== NO_DRAFTS) setDrafts(NO_DRAFTS);

  const discard = () => setDrafts(NO_DRAFTS);
  const dirty = Object.values(drafts).some(isDraftChanged);
  const checkouts = inspectModelDefaults ?? [];
  const reviews = useSharedRepoSettingsReviews(
    available && workspace
      ? checkouts.map(({ workspaceId }) => ({ workspaceId, runnerId: workspace.runnerId }))
      : [],
  );
  const modelDefaults = modelDefaultsForReview(checkouts, reviews, (workspaceId) =>
    workspace
      ? drafts[runnerWorkspaceKey({ workspaceId, runnerId: workspace.runnerId })]?.file
      : undefined,
  );
  const save = async () => {
    // Each checkout has its own file, so the saves run together. A saved draft leaves.
    await Promise.all(
      Object.values(drafts)
        .filter(isDraftChanged)
        .map(async (draft) => {
          await saveSharedDraft(writes, draft);
          setDrafts(({ [runnerWorkspaceKey(draft.scope)]: _saved, ...rest }) => rest);
        }),
    );
  };
  const state = { modelDefaults, dirty, save, discard };
  const data = review.data;
  const updateServer: UpdateRepoConfig = (updater) =>
    updateLocal((current) => markServerEdits(current, updater(current)));
  if (!scope || !local) return { view: local, update: updateServer, selected: null, ...state };

  const { workspaceId } = scope;
  const key = runnerWorkspaceKey(scope);
  const selected = {
    scope,
    workspaceName: local.workspaceName,
    review: data,
    firstRead: !review.isFetched,
    readError: review.error,
    retry: () => void review.refetch(),
  };
  if (!data)
    return {
      view: local,
      update: updateServer,
      selected: { ...selected, setting: () => null },
      ...state,
    };

  const source: SharingSource = {
    workspaceId,
    review: data,
    file: drafts[key]?.file ?? reviewFileOf(data),
  };
  const editFile = (change: (file: SharedRepoSettingsFile) => SharedRepoSettingsFile) =>
    setDrafts((current) => {
      const draft = current[key] ?? newSharedDraft(scope, data.settings);
      if (!draft) return current;
      const file = change(draft.file);
      return file === draft.file ? current : { ...current, [key]: { ...draft, file } };
    });
  const targets = repositoryEditedTargets(source, local);
  const sharedFile = source.file;
  if (!sharedFile)
    return {
      view: local,
      update: updateServer,
      selected: {
        ...selected,
        setting: (target) =>
          settingState(source, local, target, { file: editFile, local: updateLocal }),
      },
      ...state,
    };
  /** The config that the sections show: the repository values, and the actions view. */
  const showOf = (current: SettingsRepoConfig, file: SharedRepoSettingsFile) => ({
    ...viewOf(current, file, workspaceId, targets),
    actions: actionsViewOf({ ...source, file }, current),
  });
  const update: UpdateRepoConfig = (updater) => {
    updateServer((current) => {
      const shown = showOf(current, sharedFile);
      const edited = updater(shown);
      const next = localAfterEdit(current, edited, targets);
      if (edited.actions === shown.actions) return { ...next, actions: current.actions };
      return { ...next, actions: actionsAfterEdit(source, current, edited.actions).local };
    });
    editFile((file) => {
      const shown = showOf(local, file);
      const edited = updater(shown);
      const next = fileAfterEdit(file, workspaceId, shown, edited, targets);
      if (edited.actions === shown.actions) return next;
      return actionsAfterEdit({ ...source, file: next }, local, edited.actions).file ?? next;
    });
  };
  return {
    view: showOf(local, sharedFile),
    update,
    selected: {
      ...selected,
      setting: (target) =>
        settingState(source, local, target, { file: editFile, local: updateLocal }),
    },
    ...state,
  };
};
