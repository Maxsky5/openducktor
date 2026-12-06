import type { ChatCitationSelector } from "@openducktor/frontend-core/citations/chat-citations";
import { useEffect, useMemo } from "react";
import { useFeedbackStore } from "@/app-shell/app-services";
import {
  type DocumentPassageMarks,
  documentPassageMarks,
  type PassageDocument,
} from "@/rich-content/markdown/passage-marks";

/**
 * Tells the user once when the view that a sent citation opened no longer has its passage. The
 * message keeps the quote, so the user can still read it.
 */
export const useMissingPassageNotice = (missing: boolean): void => {
  const { feedback } = useFeedbackStore();
  useEffect(() => {
    if (!missing) return;
    feedback.show("info", "The original passage is not available.", {
      description: "The document changed after the citation. Your message keeps the quote.",
    });
  }, [feedback, missing]);
};

/**
 * The marks of the passage of a sent citation in a document, or null. When the loaded document
 * does not have the passage, a notice tells the user.
 */
export const useDocumentPassageMarks = ({
  document,
  markdown,
  revision,
  selector,
}: {
  /** The document as its list shows it, or null while it loads. */
  document: PassageDocument | null;
  markdown: string | null;
  /** The parse cache key of the Markdown. */
  revision: string;
  /** The passage of the sent citation, or null. */
  selector: ChatCitationSelector | null;
}): DocumentPassageMarks | null => {
  const marks = useMemo(
    () =>
      selector !== null && document !== null && markdown !== null
        ? documentPassageMarks(document, { markdown, revision }, selector)
        : null,
    [document, markdown, revision, selector],
  );
  useMissingPassageNotice(selector !== null && document !== null && marks === null);
  return marks;
};
