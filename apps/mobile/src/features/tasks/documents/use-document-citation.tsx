import { workflowArtifactId } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { wholeMarkdownCiteRequest } from "@/features/session/citations/cite-request";
import { useCiteIntoChat } from "@/features/session/citations/use-cite-into-chat";
import { useDocumentPassageMarks } from "@/features/session/citations/use-passage-marks";
import type { WorkOwner } from "@/features/work-owner/work-owner-context";
import { useCitationRouteParams } from "@/navigation/use-citation-route-params";
import type { DocumentPassageMarks } from "@/rich-content/markdown/passage-marks";
import type { HostDocumentKey } from "./document-rows";
import type { ReadableDocument, WorkflowDocumentSource } from "./documents-panel-model";

/** What the documents screen does with citations. */
type DocumentCitation = {
  /** Opens the Cite sheet, or null where the screen takes no citation. */
  cite: (() => void) | null;
  sheet: ReactElement;
  marks: DocumentPassageMarks | null;
};

/**
 * The citations of the shown task document. A session that opened the screen passes its chat in
 * `citeTo`, so Cite adds a passage to its next message. A sent citation passes its passage in
 * `mark`, which the requested document marks.
 */
export const useDocumentCitation = ({
  task,
  selected,
  requested,
  source,
  readable,
}: {
  task: NonNullable<WorkOwner["task"]>;
  selected: HostDocumentKey | null;
  /** The document that the route names. */
  requested: HostDocumentKey | undefined;
  source: WorkflowDocumentSource | undefined;
  readable: ReadableDocument | null;
}): DocumentCitation => {
  const { citeTo: ownerKey, mark } = useCitationRouteParams();
  const citeIntoChat = useCiteIntoChat(ownerKey, { confirmAdded: true });
  const markdown = source?.markdown ?? null;
  const revision = source?.revision ?? "";
  const marks = useDocumentPassageMarks({
    document: readable,
    markdown,
    revision,
    // Only the document that the route names has the passage.
    selector: selected !== null && selected === requested ? mark : null,
  });
  const title = source?.title ?? null;
  const cite =
    ownerKey && readable && selected !== null && markdown !== null && title !== null
      ? () =>
          citeIntoChat.open(
            wholeMarkdownCiteRequest(
              {
                kind: "artifact",
                taskId: task.id,
                artifactId: workflowArtifactId(task.id, selected),
                code: selected,
                name: title,
              },
              markdown,
              revision,
            ),
          )
      : null;
  return { cite, sheet: citeIntoChat.sheet, marks };
};
