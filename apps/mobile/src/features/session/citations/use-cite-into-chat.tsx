import type { ChatCitationSelector } from "@openducktor/frontend-core/citations/chat-citations";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { type ReactElement, useState } from "react";
import { useFeedbackStore } from "@/app-shell/app-services";
import { haptics } from "@/ui/haptics";
import type { CiteRequest } from "./cite-request";
import { CiteSheet } from "./cite-sheet";

/** The Cite sheet of a view, and the function that opens it on a request. */
type CiteIntoChat = { open: (request: CiteRequest) => void; sheet: ReactElement };

/**
 * The Cite sheet of a view. Cite adds the selected passage to the pending citations of the chat
 * of `ownerKey`, which go with its next message. A view that does not show the chat, such as a
 * task document, sets `confirmAdded`, so a notice tells the user. When the chat cannot take the
 * passage, or the source changed, a notice tells the user why and the sheet stays open.
 */
export const useCiteIntoChat = (
  ownerKey: string | null,
  { confirmAdded }: { confirmAdded: boolean },
): CiteIntoChat => {
  const { drafts } = useClientConnection();
  const { feedback } = useFeedbackStore();
  const [request, setRequest] = useState<CiteRequest | null>(null);
  const addCitation = (cited: CiteRequest, selector: ChatCitationSelector, comment: string) => {
    if (ownerKey === null) {
      feedback.show("error", "This chat cannot take citations now.");
      return;
    }
    const passage = cited.cite(selector);
    if (passage === null) {
      feedback.show("error", "Could not cite this passage", {
        description: "The text changed. Select the passage again.",
      });
      return;
    }
    drafts.citations
      .getState()
      .addCitation(ownerKey, { source: cited.source, ...passage, comment });
    haptics.light();
    if (confirmAdded) {
      feedback.show("success", "Comment added", { description: "It goes with your next message." });
    }
    setRequest(null);
  };
  const sheet = (
    <CiteSheet request={request} onClose={() => setRequest(null)} onCite={addCitation} />
  );
  return { open: setRequest, sheet };
};
