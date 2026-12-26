import type { SentReviewComment } from "@openducktor/contracts";
import type {
  InlineCommentDraft,
  InlineCommentDraftStoreApi,
} from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { reviewCommentTarget } from "@openducktor/frontend-core/drafts/review-comment-target";
import type { ReactElement } from "react";
import type { FeedbackItem } from "./feedback-item";

type DiffTarget = Pick<
  SentReviewComment,
  "filePath" | "folder" | "diffScope" | "startLine" | "endLine"
> & {
  change: SentReviewComment["change"];
  codeLines: SentReviewComment["codeLines"];
};

const DIFF_NAMES = { uncommitted: "Uncommitted changes", target: "Branch changes" } as const;

const subtitleOf = (target: DiffTarget): string =>
  [
    target.filePath,
    ...(target.folder === null ? [] : [`in ${target.folder}`]),
    DIFF_NAMES[target.diffScope],
    target.change,
  ].join(" · ");

/** The commented lines of a diff, with their numbers. */
function DiffLines({ lines }: { lines: DiffTarget["codeLines"] }): ReactElement {
  return (
    <pre className="m-0 overflow-x-auto rounded-md bg-foreground/[0.04] px-2.5 py-1.5 font-mono text-[11.5px] leading-5 text-foreground/90">
      {lines.map((line) => (
        <div key={line.lineNumber} className="flex gap-3">
          <span className="w-7 shrink-0 text-right text-muted-foreground/70 select-none">
            {line.lineNumber}
          </span>
          <span className="whitespace-pre">{line.text}</span>
        </div>
      ))}
    </pre>
  );
}

const pendingTarget = (draft: InlineCommentDraft): DiffTarget => {
  const selected = draft.codeContext.filter((line) => line.isSelected);
  return {
    filePath: draft.filePath,
    folder: draft.workingDirectory ?? null,
    diffScope: draft.diffScope,
    startLine: draft.startLine,
    endLine: draft.endLine,
    change: draft.side === "old" ? "removed" : "added",
    codeLines: (selected.length > 0 ? selected : draft.codeContext).map(({ lineNumber, text }) => ({
      lineNumber,
      text,
    })),
  };
};

/** A diff comment as a feedback item, without its pending actions. */
const diffItem = (target: DiffTarget, comment: string): FeedbackItem => {
  const label = reviewCommentTarget(target.filePath, target.startLine, target.endLine);
  return {
    kind: "diff",
    target: label,
    subtitle: subtitleOf(target),
    chipText: comment,
    comment,
    details: <DiffLines lines={target.codeLines} />,
    pending: null,
    source: null,
  };
};

/** A pending diff comment of the chat of `ownerKey`. */
export const pendingDiffItem = (
  draft: InlineCommentDraft,
  ownerKey: string,
  store: InlineCommentDraftStoreApi,
): FeedbackItem => ({
  ...diffItem(pendingTarget(draft), draft.text),
  pending: {
    sending: draft.status === "submitting",
    requiresText: true,
    update: (text) => store.getState().updateDraft(ownerKey, draft.id, text),
    remove: () => store.getState().removeDraft(ownerKey, draft.id),
  },
});

/** A sent diff comment, read-only. */
export const sentDiffItem = (comment: SentReviewComment): FeedbackItem =>
  diffItem(comment, comment.comment);
