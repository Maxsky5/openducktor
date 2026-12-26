import type { WorkspaceSessionRefInput } from "@openducktor/contracts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { sessionCommentOwnerKey } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { hostRunsDraftTools } from "@openducktor/frontend-core/drafts/session-draft-tools";
import { loadEmbeddedRunnerId } from "@openducktor/frontend-core/queries/runners";
import { browserAnnotationStoreOf } from "@/features/browser-annotations/browser-annotation-store";
import { fileTabRegistryOf, unsavedFileStates } from "@/features/file-tabs/file-tab-registry";
import { sessionPanelOwnerKey } from "@/features/session-panels/session-panel-layout";
import { sessionDraftPanelOwner } from "./end-session-draft";

/** What the user loses when a draft ends or moves to another workspace. */
export type SessionDraftLosses = {
  /** The user changed the text or an option of the draft. */
  isEdited: boolean;
  unsavedFiles: number;
  runningCommands: number;
  comments: number;
  annotations: number;
};

/**
 * Reads what a draft holds now. The host checks each terminal for running processes, because a
 * shell without shell integration reports no command. It rejects when that check fails.
 */
export const readSessionDraftLosses = async (
  connection: ClientConnection,
  draft: WorkspaceSessionRefInput,
): Promise<SessionDraftLosses> => {
  const runningCommands = await countRunningCommands(connection, draft);
  const { inlineComments, newWorkspaceSessions } = connection.drafts;
  return {
    isEdited: newWorkspaceSessions.isEdited(draft.sessionId),
    unsavedFiles: unsavedFileStates(
      fileTabRegistryOf(connection).states(sessionPanelOwnerKey(sessionDraftPanelOwner(draft))),
    ).length,
    runningCommands,
    comments: inlineComments.getState().readOwner(sessionCommentOwnerKey(draft)).length,
    annotations: countDraftAnnotations(connection, draft),
  };
};

/** The page annotations of a draft that no message carried yet. */
export const countDraftAnnotations = (
  connection: ClientConnection,
  draft: WorkspaceSessionRefInput,
): number =>
  // Annotations and diff comments have the same owner keys.
  browserAnnotationStoreOf(connection).getState().annotationsByOwner[sessionCommentOwnerKey(draft)]
    ?.length ?? 0;

const countRunningCommands = async (
  connection: ClientConnection,
  draft: WorkspaceSessionRefInput,
): Promise<number> => {
  if (!hostRunsDraftTools(connection)) return 0;
  const runnerId = await loadEmbeddedRunnerId(connection.queryClient);
  const { client } = connection.host;
  return (await client.workspaceSessionDraftBusyTerminals({ runnerId, ...draft })).length;
};

export const losesDraftWork = (losses: SessionDraftLosses): boolean =>
  losses.isEdited ||
  losses.unsavedFiles + losses.runningCommands + losses.comments + losses.annotations > 0;

export const andList = new Intl.ListFormat("en", { type: "conjunction" });

/** A list with the count and the name of the items, or an empty list for none. */
export const counted = (count: number, one: string, many: string): string[] =>
  count === 0 ? [] : [count === 1 ? one : `${count} ${many}`];

/** The text of the discard question, such as `This removes your unsent message and 2 comments.` */
export const describeDraftLosses = (losses: SessionDraftLosses): string => {
  const removed = [
    ...(losses.isEdited ? ["your unsent message and configuration choices"] : []),
    ...counted(losses.unsavedFiles, "the unsaved edits of 1 file", "files with unsaved edits"),
    ...counted(losses.comments, "1 pending diff comment", "pending diff comments"),
    ...counted(losses.annotations, "1 pending page annotation", "pending page annotations"),
  ];
  const stopped = counted(losses.runningCommands, "1 running command", "running commands");
  const sentences = [
    ...(removed.length > 0 ? [`This removes ${andList.format(removed)}.`] : []),
    ...(stopped.length > 0 ? [`This stops ${andList.format(stopped)}.`] : []),
  ];
  return sentences.join(" ");
};
