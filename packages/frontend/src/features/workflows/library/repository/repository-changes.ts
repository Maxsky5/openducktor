import {
  hasCopy,
  isChangedInRepository,
  lockReason,
  type RemovableWorkflowFile,
  removableFile,
  type WorkspaceWorkflowState,
  checkoutKey,
} from "./workflow-repository-model";

/**
 * A write that makes a workspace match its check box. A checked box asks for the latest published
 * version: a save without a file, an update of an older or invalid file, and a replacement of a
 * changed file only when the user asks for it. A clear box asks for no file: a removal.
 */
export type RepositoryChange =
  | { readonly kind: "save" | "update" | "replace"; readonly state: WorkspaceWorkflowState }
  | {
      readonly kind: "remove";
      readonly state: WorkspaceWorkflowState;
      readonly file: RemovableWorkflowFile;
    };

export type RepositoryChangeKind = RepositoryChange["kind"];

/**
 * The change that a check box asks for in a workspace. Null when the workspace already matches. A
 * checked changed file stays as it is, unless `replace` asks to write the latest version over it.
 */
export const changeOf = (
  state: WorkspaceWorkflowState,
  checked: boolean,
  replace = false,
): RepositoryChange | null => {
  if (lockReason(state) !== null) return null;
  const { copy } = state;
  if (!checked) {
    const file = removableFile(state);
    return file ? { kind: "remove", state, file } : null;
  }
  if (copy.kind === "absent") return { kind: "save", state };
  if (copy.kind === "problem") return { kind: "update", state };
  if (copy.kind !== "saved") return null;
  if (copy.standing?.kind === "older") return { kind: "update", state };
  if (copy.standing?.kind === "changed" && replace) return { kind: "replace", state };
  return null;
};

/** Whether a change deletes or overwrites a file that matches no published version. */
export const losesRepositoryChanges = ({ kind, state }: RepositoryChange): boolean =>
  kind === "replace" || (kind === "remove" && isChangedInRepository(state));

/** Whether Apply asks first: a removal or a replacement deletes what the repository has. */
export const needsConfirmation = (changes: readonly RepositoryChange[]): boolean =>
  changes.some(({ kind }) => kind === "remove" || kind === "replace");

/**
 * The check boxes that the user changed, the changed files that the user asked to replace, and
 * the result of the last write of each workspace.
 */
export type RepositorySelection = {
  readonly checked: ReadonlyMap<string, boolean>;
  readonly replaced: ReadonlySet<string>;
  readonly results: ReadonlyMap<string, RepositoryWriteResult>;
};

/** The write of one workspace after Apply. */
export type RepositoryWriteResult =
  | { readonly status: "pending"; readonly kind: RepositoryChangeKind }
  | { readonly status: "done"; readonly kind: RepositoryChangeKind }
  | { readonly status: "failed"; readonly kind: RepositoryChangeKind; readonly message: string };

export const EMPTY_SELECTION: RepositorySelection = {
  checked: new Map(),
  replaced: new Set(),
  results: new Map(),
};

/** The check box of a workspace. It starts checked when the workspace has the file. */
export const isChecked = (selection: RepositorySelection, state: WorkspaceWorkflowState) =>
  selection.checked.get(checkoutKey(state.workspace)) ?? hasCopy(state);

/** Whether the user asked to replace the changed file of the workspace. */
export const isReplaced = (selection: RepositorySelection, state: WorkspaceWorkflowState) =>
  selection.replaced.has(checkoutKey(state.workspace));

const withoutResult = (selection: RepositorySelection, workspaceId: string) => {
  const results = new Map(selection.results);
  results.delete(workspaceId);
  return results;
};

/** The selection after the user checks or clears a box. The row forgets the result of its last write. */
export const toggleRepository = (
  selection: RepositorySelection,
  workspaceId: string,
  checked: boolean,
): RepositorySelection => ({
  ...selection,
  checked: new Map(selection.checked).set(workspaceId, checked),
  results: withoutResult(selection, workspaceId),
});

/**
 * The selection after the user asks to replace a changed file, or to keep it. The row forgets the
 * result of its last write.
 */
export const toggleReplace = (
  selection: RepositorySelection,
  workspaceId: string,
  replace: boolean,
): RepositorySelection => {
  const replaced = new Set(selection.replaced);
  if (replace) replaced.add(workspaceId);
  else replaced.delete(workspaceId);
  return { ...selection, replaced, results: withoutResult(selection, workspaceId) };
};

/** The selection with the result of the write of each workspace. */
export const withResults = (
  selection: RepositorySelection,
  results: readonly (readonly [string, RepositoryWriteResult])[],
): RepositorySelection => ({ ...selection, results: new Map([...selection.results, ...results]) });

/**
 * The changes that Apply writes, in the order of `states`. A change that a write already did is not
 * pending again while the review of its workspace reads again.
 */
export const pendingChanges = (
  states: readonly WorkspaceWorkflowState[],
  selection: RepositorySelection,
): RepositoryChange[] =>
  states.flatMap((state) => {
    const change = changeOf(state, isChecked(selection, state), isReplaced(selection, state));
    if (!change) return [];
    const result = selection.results.get(checkoutKey(state.workspace));
    return result?.status === "done" && result.kind === change.kind ? [] : [change];
  });

/** The number of each kind of change, for the summary next to Apply. */
export type ChangeCounts = {
  readonly save: number;
  readonly update: number;
  readonly replace: number;
  readonly remove: number;
};

export const countChanges = (changes: readonly RepositoryChange[]): ChangeCounts => ({
  save: changes.filter(({ kind }) => kind === "save").length,
  update: changes.filter(({ kind }) => kind === "update").length,
  replace: changes.filter(({ kind }) => kind === "replace").length,
  remove: changes.filter(({ kind }) => kind === "remove").length,
});

/** The summary of the changes, such as "Save in 2 · Update 1 · Replace 1 · Remove 1". */
export const changeSummary = ({ save, update, replace, remove }: ChangeCounts): string => {
  const parts = [
    save > 0 ? `Save in ${save}` : null,
    update > 0 ? `Update ${update}` : null,
    replace > 0 ? `Replace ${replace}` : null,
    remove > 0 ? `Remove ${remove}` : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? "No changes" : parts.join(" · ");
};

/** What the confirmation of an Apply lists: workspace names in change order, and counts. */
export type ApplyConfirmation = {
  /** The workspaces that lose the file. */
  readonly removedFrom: readonly string[];
  /** The workspaces whose changed file the latest version replaces. */
  readonly replacedIn: readonly string[];
  /** The workspaces whose repository changes the Apply deletes or overwrites. */
  readonly lostIn: readonly string[];
  readonly saveCount: number;
  readonly updateCount: number;
};

export const confirmationOf = (changes: readonly RepositoryChange[]): ApplyConfirmation => {
  const namesOf = (keep: (change: RepositoryChange) => boolean) =>
    changes.filter(keep).map(({ state }) => state.workspace.workspaceName);
  const { save, update } = countChanges(changes);
  return {
    removedFrom: namesOf(({ kind }) => kind === "remove"),
    replacedIn: namesOf(({ kind }) => kind === "replace"),
    lostIn: namesOf(losesRepositoryChanges),
    saveCount: save,
    updateCount: update,
  };
};
