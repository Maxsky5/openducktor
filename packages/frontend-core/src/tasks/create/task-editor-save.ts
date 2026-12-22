import type { TaskAssetDescriptionMutation } from "@openducktor/contracts";
import { isOutcomeUnknown } from "../../lib/command-outcome";
import { errorMessage } from "../../lib/errors";
import { selectSubmittedTaskDescriptionAssets } from "../description/task-description-assets";
import type { DraftDescriptionAssets } from "../description/task-description-assets";
import {
  taskAssetFailureFromError,
  taskMutationErrorMessage,
} from "../operations/task-asset-failure-recovery";
import type { RetainedTaskFields, TaskEditorDrafts, TaskSaveFailure } from "./task-editor-drafts";

/** A task save that runs after its form closed. It owns its draft and its staged images. */
export type BackgroundTaskSave = {
  /** The key of the draft, or null when the draft has no key to come back to. */
  draftKey: string | null;
  drafts: TaskEditorDrafts;
  /** The draft that a failure parks, with the failure, for the next editor of the key. */
  draft: RetainedTaskFields;
  referencedAssetIds: ReadonlySet<string>;
  /** The staged images that the save took from its draft. */
  staged: DraftDescriptionAssets;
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
    Array.from(staged.keys()),
  );
  try {
    await send(suppliedAssetIds.length > 0 ? { stagedAssetIds: suppliedAssetIds } : undefined);
  } catch (reason) {
    const failure: TaskSaveFailure = {
      error: {
        message: taskMutationErrorMessage(reason),
        outcomeUnknown: isOutcomeUnknown(reason),
      },
      taskAssetFailure: taskAssetFailureFromError(reason),
    };
    if (draftKey === null) {
      // Without a key the draft cannot come back, so its images go.
      await drafts.release(staged).catch(onDiscardError);
    } else {
      await drafts.parkFailedSave(draftKey, { ...draft, failure }, staged).catch(onDiscardError);
    }
    return;
  }
  try {
    await drafts.release(staged, referencedAssetIds);
  } catch (reason) {
    onCleanupFailure(`${errorMessage(reason)} Refresh before you continue.`);
  }
};
