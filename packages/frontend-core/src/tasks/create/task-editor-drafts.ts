import type { TaskAssetFailure } from "@openducktor/contracts";
import type { ComposerState } from "./task-composer-types";
import type { RetainedDescriptionAssets } from "../description/use-task-description-asset-draft";

/** The workspace that the user picked for a New task draft. */
export type RetainedTaskWorkspace = { workspaceId: string; workspaceName: string };
/**
 * Why the save of a draft failed. `outcomeUnknown` is true when the connection lost the result of
 * the save, so the host may have saved the change.
 */
export type TaskSaveFailure = {
  error: { message: string; outcomeUnknown: boolean };
  taskAssetFailure: TaskAssetFailure | null;
};
export type RetainedTaskFields = {
  composer: ComposerState;
  baseline: ComposerState;
  /** The picked workspace of a New task draft, or null for the workspace that it opened in. */
  workspacePick: RetainedTaskWorkspace | null;
  /** The failure of a background save. The next editor of the draft shows it. */
  failure?: TaskSaveFailure;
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
  return {
    fields,
    documents,
    descriptionAssets,
    async dispose(): Promise<void> {
      const stagedByWorkspace = new Map<string, Set<string>>();
      for (const assets of descriptionAssets.values())
        for (const [id, asset] of assets) {
          asset.revokePreviewUrl(asset.previewUrl);
          const ids = stagedByWorkspace.get(asset.workspaceId) ?? new Set<string>();
          ids.add(id);
          stagedByWorkspace.set(asset.workspaceId, ids);
        }
      fields.clear();
      documents.clear();
      descriptionAssets.clear();
      await Promise.all(
        Array.from(stagedByWorkspace, ([workspaceId, ids]) => discardStaged(workspaceId, [...ids])),
      );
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
