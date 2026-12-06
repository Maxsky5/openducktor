import type { ChatCitationSource } from "@openducktor/frontend-core/citations/chat-citations";
import { createContext, type ReactElement, type ReactNode, type RefObject } from "react";
import { PassageCommentLayer } from "@/features/feedback/passage-comment-layer";
import { CitationSelectionButton } from "./citation-selection-button";
import {
  type CitationSourceRegistry,
  CitationSourceRegistryContext,
} from "./citation-source-registry";

/** The citation owner key of the chat whose composer takes new citations, or null. */
export const ChatCitationOwnerContext = createContext<string | null>(null);

/**
 * A surface whose text the user can comment on, such as a transcript or the Artifacts tab. Its
 * source roots in `children` report to `registry`. A selection in `containerRef` shows the Comment
 * button, and the passages with a comment show their marks and pins.
 */
export function CitationSurface({
  registry,
  ownerKey,
  containerRef,
  sourceOf,
  children,
}: {
  registry: CitationSourceRegistry;
  /** The chat that takes new comments, or null when it cannot take any, as a read-only chat. */
  ownerKey: string | null;
  /** The element that holds the source roots and scrolls them. */
  containerRef: RefObject<HTMLElement | null>;
  /** The citation source of a root, by its source key, or null when it is gone. */
  sourceOf: (key: string) => ChatCitationSource | null;
  children: ReactNode;
}): ReactElement {
  return (
    <CitationSourceRegistryContext value={registry}>
      {children}
      {ownerKey === null ? null : (
        <CitationSelectionButton
          ownerKey={ownerKey}
          registry={registry}
          containerRef={containerRef}
          sourceOf={sourceOf}
        />
      )}
      <PassageCommentLayer ownerKey={ownerKey} registry={registry} sourceOf={sourceOf} />
    </CitationSourceRegistryContext>
  );
}
