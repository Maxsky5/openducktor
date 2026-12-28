import {
  ABSENT_FILE_REVISION,
  formatSharedSettingsFile,
  parseSharedSettingsText,
  SHARED_SETTINGS_FILE_PATH,
  type RepoSharedSettingsReview,
  type SharedFileSaveResult,
  type SharedRepoSettingsFile,
  type SharedRepoSettingsSaveInput,
  type SharedSettingsFileState,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { isOutcomeUnknown } from "@openducktor/frontend-core/lib/command-outcome";
import { dropBlankLines } from "@/state/read-models/settings-read-model";
import { EMPTY_SHARED_SETTINGS } from "./repository-sharing-model";
import { rebaseSharedDraft } from "./shared-draft-merge";
import { sharedFieldLabel } from "./shared-setting-text";

/** The edits of the shared settings file of one checkout, and the file that they started from. */
export type SharedDraft = {
  readonly scope: RunnerWorkspaceRef;
  readonly baseRevision: string;
  readonly baseText: string;
  readonly file: SharedRepoSettingsFile;
};

/** The host writes that a save uses. */
export type SharedDraftWrites = {
  readonly save: (input: SharedRepoSettingsSaveInput) => Promise<SharedFileSaveResult>;
  readonly readReview: (scope: RunnerWorkspaceRef) => Promise<RepoSharedSettingsReview>;
};

export const isDraftChanged = (draft: SharedDraft): boolean =>
  formatSharedSettingsFile(draft.file) !== draft.baseText;

/** The values of a draft text. A draft with an invalid value stops the save with its fix. */
const valuesOf = (text: string): SharedRepoSettingsFile => {
  const parsed = parseSharedSettingsText(text);
  if (!parsed.ok) throw new Error(`${parsed.problem.message} ${parsed.problem.nextAction}`);
  return parsed.values;
};

const revisionOf = (state: SharedSettingsFileState) =>
  state.state === "unreadable" ? null : state.revision;

const latestTextOf = (state: Exclude<SharedSettingsFileState, { state: "unreadable" }>) => {
  if (state.state === "valid") return formatSharedSettingsFile(state.values);
  if (state.state === "invalid") return state.text;
  return formatSharedSettingsFile(EMPTY_SHARED_SETTINGS);
};

/** The setting name of a conflicting file field, such as `Files copied to worktrees`. */
const conflictFieldText = (field: string) => {
  const [name = field] = field.split(".");
  return sharedFieldLabel(name) ?? field;
};

const conflictError = (fields: readonly string[]) =>
  new Error(
    `Someone changed ${SHARED_SETTINGS_FILE_PATH} while you edited it, and these settings conflict: ${[...new Set(fields.map(conflictFieldText))].join(", ")}. Close and open Settings again to see the repository values, then make your changes again.`,
  );

/**
 * The file that a save writes. The editors keep blank lines while the user types, and a save
 * drops them, as a local save does.
 */
const savedFileOf = (file: SharedRepoSettingsFile): SharedRepoSettingsFile => ({
  ...file,
  ...(file.beforeWorktreeRemoval && {
    beforeWorktreeRemoval: dropBlankLines(file.beforeWorktreeRemoval),
  }),
  ...(file.worktreeCopyPaths && { worktreeCopyPaths: dropBlankLines(file.worktreeCopyPaths) }),
});

/**
 * Saves a draft. When the file changed in the repository since the draft started, the edits of the
 * draft move onto the latest file, and the save runs once more. Settings that both sides changed
 * stop the save with an error that names them.
 */
export const saveSharedDraft = async (
  writes: SharedDraftWrites,
  draft: SharedDraft,
): Promise<void> => {
  const text = formatSharedSettingsFile(savedFileOf(draft.file));
  const { workspaceId, runnerId } = draft.scope;
  const scope = { workspaceId };
  try {
    await writes.save({
      scope,
      runnerId,
      expectedRevision: draft.baseRevision,
      file: valuesOf(text),
    });
    return;
  } catch (error: unknown) {
    if (isOutcomeUnknown(error)) throw error;
    const latest = (await writes.readReview(draft.scope)).settings;
    // The file did not change, so the save failed for another cause.
    if (revisionOf(latest) === draft.baseRevision) throw error;
    if (latest.state === "unreadable")
      throw new Error(`${latest.problem.message} ${latest.problem.nextAction}`);
    const rebase = rebaseSharedDraft(draft.baseText, text, latestTextOf(latest));
    if (rebase.kind === "conflict") throw conflictError(rebase.fields);
    await writes.save({
      scope,
      runnerId,
      expectedRevision: latest.revision,
      file: valuesOf(rebase.text),
    });
  }
};

/** A draft of the file of a review: the file values, or an empty file when the checkout has none. */
export const newSharedDraft = (
  scope: RunnerWorkspaceRef,
  settings: SharedSettingsFileState,
): SharedDraft | null => {
  if (settings.state === "valid") {
    const baseText = formatSharedSettingsFile(settings.values);
    return { scope, baseRevision: settings.revision, baseText, file: settings.values };
  }
  if (settings.state === "missing")
    return {
      scope,
      baseRevision: ABSENT_FILE_REVISION,
      baseText: formatSharedSettingsFile(EMPTY_SHARED_SETTINGS),
      file: EMPTY_SHARED_SETTINGS,
    };
  return null;
};
