import type { TaskAssetFailure } from "@openducktor/contracts";
import type { WorkflowIssueTypeId as IssueType } from "@openducktor/workflows";
import type { ComposerState, ComposerStep } from "./task-composer-types";
import {
  type DraftDescriptionAssets,
  discardStagedDescriptionAssets,
} from "../description/task-description-assets";
import type { RetainedDescriptionAssets } from "../description/use-task-description-asset-draft";

/** The workspace that the user picked for a New task draft. */
export type RetainedTaskWorkspace = { workspaceId: string; workspaceName: string };
/** A form error. `outcomeUnknown` is true when the connection lost the result of the save. */
export type TaskCreateModalError = { message: string; outcomeUnknown: boolean };
/** Why the background save of a draft failed. */
export type TaskSaveFailure = {
  error: TaskCreateModalError;
  taskAssetFailure: TaskAssetFailure | null;
};
/** The step, the type, and the workflow of a New task draft that chose its type. */
export type RetainedCreateChoice = {
  step: ComposerStep;
  issueType: IssueType;
  workflowId: string | null;
  /** The checkout that the user chose for repository workflows, or null without a choice. */
  workflowRunnerId: string | null;
};
export type RetainedTaskFields = {
  composer: ComposerState;
  baseline: ComposerState;
  /** The picked workspace of a New task draft, or null for the workspace that it opened in. */
  workspacePick: RetainedTaskWorkspace | null;
  /** The save failure that the form shows, until the form clears it. */
  failure: TaskSaveFailure | null;
  /** The choice of a New task draft, so it opens on its step. Null for Edit task or no type. */
  createChoice: RetainedCreateChoice | null;
};
/** The parts of a retained draft besides its fields. */
export type RetainedDraftExtras = Omit<RetainedTaskFields, "composer" | "baseline">;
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
  /** Releases the previews of the images, and discards the images that are not in `kept`. */
  const release = (
    assets: DraftDescriptionAssets,
    kept: ReadonlySet<string> = new Set(),
  ): Promise<void> => {
    for (const asset of assets.values()) asset.revokePreviewUrl(asset.previewUrl);
    return discardStagedDescriptionAssets(
      Array.from(assets).filter(([assetId]) => !kept.has(assetId)),
      discardStaged,
    );
  };
  return {
    fields,
    documents,
    descriptionAssets,
    release,
    /**
     * Keeps the draft and the images of a failed save for the next editor of `key`. It discards the
     * images of an earlier failed save of the key, and resolves when they are discarded.
     */
    parkFailedSave(
      key: string,
      saved: RetainedTaskFields,
      assets: DraftDescriptionAssets,
    ): Promise<void> {
      const replaced = failedSaves.get(key);
      failedSaves.set(key, { fields: saved, assets });
      return replaced ? release(replaced.assets) : Promise.resolve();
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
      const assets: DraftDescriptionAssets = new Map(
        [
          ...descriptionAssets.values(),
          ...Array.from(failedSaves.values(), (failed) => failed.assets),
        ].flatMap((set) => Array.from(set)),
      );
      fields.clear();
      documents.clear();
      descriptionAssets.clear();
      failedSaves.clear();
      await release(assets);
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

export const isSameComposerField = (
  left: ComposerState,
  right: ComposerState,
  field: (typeof COMPOSER_STATE_FIELDS)[number],
): boolean =>
  left[field] === right[field] || JSON.stringify(left[field]) === JSON.stringify(right[field]);

export const rebaseTaskComposer = (
  draft: ComposerState,
  baseline: ComposerState,
  saved: ComposerState,
): ComposerState => {
  const next = { ...saved };
  for (const field of COMPOSER_STATE_FIELDS) {
    if (isSameComposerField(draft, baseline, field)) continue;
    Object.assign(next, { [field]: draft[field] });
  }
  return next;
};
