import type { TaskAssetFailure } from "@openducktor/contracts";
import type { WorkflowIssueTypeId as IssueType } from "@openducktor/workflows";
import type { ComposerState, ComposerStep } from "./task-composer-types";
import type {
  DraftDescriptionAssets,
  RetainedDescriptionAssets,
} from "../description/use-task-description-asset-draft";

/** The workspace that the user picked for a New task draft. */
export type RetainedTaskWorkspace = { workspaceId: string; workspaceName: string };
/** A form error. `outcomeUnknown` is true when the connection lost the result of the save. */
export type TaskCreateModalError = { message: string; outcomeUnknown: boolean };
/** Why the background save of a draft failed. */
export type TaskSaveFailure = {
  error: TaskCreateModalError;
  taskAssetFailure: TaskAssetFailure | null;
};
/** The type step, the type, and the workflow that a New task draft chose. */
export type RetainedCreateChoice = {
  step: ComposerStep;
  issueType: IssueType | null;
  workflowId: string | null;
};
export type RetainedTaskFields = {
  composer: ComposerState;
  baseline: ComposerState;
  /** The picked workspace of a New task draft, or null for the workspace that it opened in. */
  workspacePick: RetainedTaskWorkspace | null;
  /** The save failure that the form shows, until the form clears it. */
  failure: TaskSaveFailure | null;
  /** The choice of a New task draft, so it opens again on its step. Null for Edit task. */
  createChoice: RetainedCreateChoice | null;
};
export type RetainedTaskDocument = {
  draftMarkdown: string;
  serverMarkdown: string;
  updatedAt: string | null;
};

export const createTaskEditorDraftState = (
  discardStaged: (workspaceId: string, assetIds: string[]) => Promise<void>,
) => {
  const descriptionAssets: RetainedDescriptionAssets = new Map();
  const fields = new Map<string, RetainedTaskFields>();
  const documents = new Map<string, RetainedTaskDocument>();
  // Failed background saves wait here, apart from the drafts, so a newer editor of the key cannot
  // change or drop them. The next editor of a key without a draft adopts the failed save.
  const failedSaves = new Map<
    string,
    { fields: RetainedTaskFields; assets: DraftDescriptionAssets }
  >();
  const discard = async (assetSets: Iterable<DraftDescriptionAssets>): Promise<void> => {
    const stagedByWorkspace = new Map<string, Set<string>>();
    for (const assets of assetSets)
      for (const [id, asset] of assets) {
        asset.revokePreviewUrl(asset.previewUrl);
        const ids = stagedByWorkspace.get(asset.workspaceId) ?? new Set<string>();
        ids.add(id);
        stagedByWorkspace.set(asset.workspaceId, ids);
      }
    await Promise.all(
      Array.from(stagedByWorkspace, ([workspaceId, ids]) => discardStaged(workspaceId, [...ids])),
    );
  };
  return {
    fields,
    documents,
    descriptionAssets,
    /**
     * Keeps the draft and the images of a failed save for the next editor of `key`. It discards the
     * images of an earlier failed save of the key, and resolves when they are discarded.
     */
    parkFailedSave(key: string, saved: RetainedTaskFields, assets: DraftDescriptionAssets) {
      const replaced = failedSaves.get(key);
      failedSaves.set(key, { fields: saved, assets });
      return replaced ? discard([replaced.assets]) : Promise.resolve();
    },
    /** Moves the failed save of `key` to its draft when the key has no draft, and returns it. */
    adoptFailedSave(key: string): RetainedTaskFields | undefined {
      const failed = failedSaves.get(key);
      if (!failed || fields.has(key) || descriptionAssets.has(key)) return undefined;
      failedSaves.delete(key);
      fields.set(key, failed.fields);
      if (failed.assets.size > 0) descriptionAssets.set(key, failed.assets);
      return failed.fields;
    },
    async dispose(): Promise<void> {
      const assetSets = [
        ...descriptionAssets.values(),
        ...Array.from(failedSaves.values(), ({ assets }) => assets),
      ];
      fields.clear();
      documents.clear();
      descriptionAssets.clear();
      failedSaves.clear();
      await discard(assetSets);
    },
  };
};

/** The task editor drafts of one host connection. They outlive each editor. */
export type TaskEditorDrafts = ReturnType<typeof createTaskEditorDraftState>;

export const taskEditorDraftKey = (
  workspaceId: string,
  taskId: string | null,
  artifactCode?: string,
): string => JSON.stringify([workspaceId, taskId, artifactCode ?? null]);

export const COMPOSER_STATE_FIELDS = [
  "issueType",
  "removeWorktreeOnClose",
  "title",
  "priority",
  "description",
  "labels",
] as const;

export const rebaseTaskComposer = (
  draft: ComposerState,
  baseline: ComposerState,
  saved: ComposerState,
): ComposerState => {
  const next = { ...saved };
  for (const field of COMPOSER_STATE_FIELDS) {
    if (JSON.stringify(draft[field]) === JSON.stringify(baseline[field])) continue;
    Object.assign(next, { [field]: draft[field] });
  }
  return next;
};
