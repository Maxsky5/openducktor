import { type ReactElement, type ReactNode, use, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { CITATION_SOURCE_ATTRIBUTE } from "./citation-dom";
import {
  type CitationSourceContent,
  CitationSourceRegistryContext,
} from "./citation-source-registry";

/**
 * The root of the rendered text of one reply or artifact. A citation jump finds and marks
 * its passage here, and a selection inside a citable root can become a citation.
 */
export function CitationSourceRoot({
  sourceKey,
  content,
  citable,
  className,
  children,
}: {
  /** The transcript message ID of a reply, or the ID of an artifact. */
  sourceKey: string;
  /** The text that the root renders. */
  content: CitationSourceContent;
  /** True when the user can cite a selection in this root. */
  citable: boolean;
  className?: string;
  children: ReactNode;
}): ReactElement {
  const registry = use(CitationSourceRegistryContext);
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef(content);
  const { format, value } = content;
  // A new text only tells the content listeners, so a streamed reply does not report its root
  // again on each token.
  useLayoutEffect(() => {
    contentRef.current = { format, value };
    registry?.reportContent(sourceKey);
  }, [format, registry, sourceKey, value]);
  // A layout effect, so a jump that landed in this commit can mark the passage before paint.
  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!registry || !element) return;
    registry.reportRoot(sourceKey, { element, readContent: () => contentRef.current });
    return () => registry.reportRoot(sourceKey, null);
  }, [registry, sourceKey]);
  return (
    <div
      ref={rootRef}
      {...{ [CITATION_SOURCE_ATTRIBUTE]: sourceKey }}
      data-citable={citable ? "true" : undefined}
      // The comment pins of the passages sit in the root, at the place of each passage.
      className={cn("relative", className)}
    >
      {children}
    </div>
  );
}
