import type { TaskAssetDescriptionMutation } from "@openducktor/contracts";
import { isOutcomeUnknown } from "../../lib/command-outcome";
import { errorMessage } from "../../lib/errors";
import { selectSubmittedTaskDescriptionAssets } from "../description/task-description-assets";
import type { HandedOffDescriptionAssets } from "../description/use-task-description-asset-draft";
import {
  formatTaskAssetFailure,
  taskAssetFailureFromError,
} from "../operations/task-asset-failure-recovery";
import type { RetainedTaskFields, TaskEditorDrafts, TaskSaveFailure } from "./task-editor-drafts";

/** Why the task fields cannot save now, or null. The open form shows it in its footer. */
export const taskSaveBlocker = ({
  destinationError,
  issueTypeChangeWaitsForTasks,
  isUploading,
  hasWorkspace,
  title,
}: {
  destinationError: string | null;
  issueTypeChangeWaitsForTasks: boolean;
  isUploading: boolean;
  hasWorkspace: boolean;
  title: string;
}): string | null => {
  if (destinationError) return destinationError;
  if (issueTypeChangeWaitsForTasks)
    return "Wait for tasks to finish loading before saving an issue type change.";
  if (isUploading) return "Wait for description image uploads to finish before saving.";
  if (!hasWorkspace) return "Select a workspace before saving the task.";
  if (!title.trim()) return "Title is required.";
  return null;
};

/** A task save that runs after its form closed. It owns its draft and its staged images. */
export type BackgroundTaskSave = {
  /** The key of the draft, or null when the draft has no key to come back to. */
  draftKey: string | null;
  drafts: TaskEditorDrafts;
  /** The draft that a failure parks for the next editor of the key. */
  draft: Omit<RetainedTaskFields, "failure">;
  referencedAssetIds: ReadonlySet<string>;
  staged: HandedOffDescriptionAssets;
  /** Sends the create or the update with the staged images that the description references. */
  send: (assets: TaskAssetDescriptionMutation | undefined) => Promise<void>;
  onCleanupFailure: (description: string) => void;
  onDiscardError: (cause: unknown) => void;
};

/**
 * Sends the save. A success discards the staged images that the description does not reference.
 * A failure parks the draft, its images, and the failure, so the next editor of the key shows
 * them. The task mutation commands report the failure to the user.
 */
export const runBackgroundTaskSave = async ({
  draftKey,
  drafts,
  draft,
  referencedAssetIds,
  staged,
  send,
  onCleanupFailure,
  onDiscardError,
}: BackgroundTaskSave): Promise<void> => {
  const suppliedAssetIds = selectSubmittedTaskDescriptionAssets(
    referencedAssetIds,
    Array.from(staged.assets.keys()),
  );
  try {
    await send(suppliedAssetIds.length > 0 ? { stagedAssetIds: suppliedAssetIds } : undefined);
  } catch (reason) {
    const taskAssetFailure = taskAssetFailureFromError(reason);
    const failure: TaskSaveFailure = {
      error: {
        message: taskAssetFailure ? formatTaskAssetFailure(taskAssetFailure) : errorMessage(reason),
        outcomeUnknown: isOutcomeUnknown(reason),
      },
      taskAssetFailure,
    };
    const parked =
      draftKey === null
        ? staged.release(new Set())
        : drafts.parkFailedSave(draftKey, { ...draft, failure }, staged.assets);
    await parked.catch(onDiscardError);
    return;
  }
  try {
    await staged.release(referencedAssetIds);
  } catch (reason) {
    onCleanupFailure(`${errorMessage(reason)} Refresh before you continue.`);
  }
};
