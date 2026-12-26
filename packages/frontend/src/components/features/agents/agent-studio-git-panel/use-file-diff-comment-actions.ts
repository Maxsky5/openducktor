import { isReviewCommentInFolder } from "@openducktor/contracts";
import { use, useCallback, useMemo } from "react";
import {
  type AddInlineCommentDraftInput,
  type InlineCommentDraft,
} from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { useInlineCommentDraftStore } from "@openducktor/frontend-core/drafts/use-inline-comment-draft-store";
import { SessionPanelFolderContext } from "@/features/session-panels";

const NO_COMMENTS: InlineCommentDraft[] = [];

/** The pending comments of the owner that belong to the folder of the shown diff. */
export const useDiffComments = (ownerKey: string | null): InlineCommentDraft[] => {
  const folder = use(SessionPanelFolderContext);
  const comments = useInlineCommentDraftStore((store) =>
    ownerKey === null ? NO_COMMENTS : (store.draftsByOwner[ownerKey] ?? NO_COMMENTS),
  );
  return useMemo(
    () =>
      folder === null
        ? comments
        : comments.filter((comment) => isReviewCommentInFolder(comment, folder.directory)),
    [comments, folder],
  );
};

type OwnerScopedCommentActions = {
  addComment: (input: AddInlineCommentDraftInput) => void;
  updateComment: (commentId: string, text: string) => void;
  removeComment: (commentId: string) => void;
};

export function useOwnerScopedCommentActions(ownerKey: string | null): OwnerScopedCommentActions {
  const addDraft = useInlineCommentDraftStore((store) => store.addDraft);
  const updateDraft = useInlineCommentDraftStore((store) => store.updateDraft);
  const removeDraft = useInlineCommentDraftStore((store) => store.removeDraft);

  const folder = use(SessionPanelFolderContext);
  const draftFolder = folder?.isDraft ? folder.directory : null;

  const addComment = useCallback(
    (input: AddInlineCommentDraftInput) => {
      if (ownerKey === null) {
        return;
      }
      addDraft(
        ownerKey,
        draftFolder === null ? input : { ...input, workingDirectory: draftFolder },
      );
    },
    [addDraft, draftFolder, ownerKey],
  );
  const updateComment = useCallback(
    (commentId: string, text: string) => {
      if (ownerKey === null) {
        return;
      }
      updateDraft(ownerKey, commentId, text);
    },
    [ownerKey, updateDraft],
  );
  const removeComment = useCallback(
    (commentId: string) => {
      if (ownerKey === null) {
        return;
      }
      removeDraft(ownerKey, commentId);
    },
    [ownerKey, removeDraft],
  );

  return { addComment, updateComment, removeComment };
}
