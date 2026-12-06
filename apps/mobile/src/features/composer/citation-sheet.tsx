import type { ChatCitation } from "@openducktor/frontend-core/citations/chat-citation-store";
import { citationSourceLabel } from "@openducktor/frontend-core/citations/chat-citations";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { ReactElement } from "react";
import { CommentSheet } from "@/features/feedback/comment-sheet";
import { CitationQuote } from "@/features/session/citations/citation-quote";
import { useAppTheme } from "@/theme/app-theme-context";

/**
 * A pending comment on a passage: the quote and the comment, read-only first, with Edit and
 * Remove. A comment that is sending with a message stays read-only until the send settles.
 */
export function CitationSheet({
  ownerKey,
  citation,
  showsQuote = true,
  onClose,
}: {
  ownerKey: string;
  /** The citation to show, or null while the sheet is closed. */
  citation: ChatCitation | null;
  /** False under the passage in its source, which shows the passage just above. */
  showsQuote?: boolean;
  onClose: () => void;
}): ReactElement {
  const theme = useAppTheme();
  const store = useClientConnection().drafts.citations;
  return (
    <CommentSheet
      visible={citation !== null}
      title={citation ? citationSourceLabel(citation.source) : ""}
      details={
        citation && showsQuote ? (
          <CitationQuote
            markdown={citation.markdown}
            background={theme.desktop.background}
            foldedLines={null}
          />
        ) : null
      }
      comment={citation?.comment ?? ""}
      editable={citation?.status === "pending"}
      onSave={(comment) => {
        if (citation) store.getState().updateComment(ownerKey, citation.id, comment);
      }}
      onRemove={() => {
        if (citation) store.getState().removeCitation(ownerKey, citation.id);
      }}
      onClose={onClose}
    />
  );
}
