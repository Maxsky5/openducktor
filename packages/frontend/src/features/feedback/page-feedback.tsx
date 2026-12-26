import type { SentBrowserAnnotation } from "@openducktor/contracts";
import type { ReactElement } from "react";
import type { StoreApi } from "zustand";
import {
  type AnnotatedElements,
  annotatedElements,
  describeBrowserAnnotationElements,
} from "@/features/browser-annotations/browser-annotation-message";
import type {
  BrowserAnnotation,
  BrowserAnnotationStore,
} from "@/features/browser-annotations/browser-annotation-store";
import type { FeedbackItem } from "./feedback-item";

/** What a pending and a sent annotation both show. */
type PageAnnotation = AnnotatedElements & {
  number: number;
  comment: string;
  pageTitle: string;
  pageUrl: string;
  /** The selected text, or the source line of the first element. */
  detail: string | null;
};

/** A browser annotation as a feedback item, without its pending actions. */
const pageItem = (annotation: PageAnnotation): FeedbackItem => {
  // The page of an annotation and its number, such as `Login #2`.
  const page =
    annotation.pageTitle.trim() ||
    annotation.pageUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return {
    kind: "page",
    target: `${page} #${annotation.number}`,
    subtitle: annotation.pageUrl,
    chipText: annotation.comment,
    comment: annotation.comment,
    details: (
      <PageElement
        element={describeBrowserAnnotationElements(annotation)}
        detail={annotation.detail}
      />
    ),
    pending: null,
    source: null,
  };
};

/** A pending browser annotation of the chat of `ownerKey`. */
export const pendingPageItem = (
  annotation: BrowserAnnotation,
  ownerKey: string,
  store: StoreApi<BrowserAnnotationStore>,
): FeedbackItem => ({
  ...pageItem({
    ...annotatedElements(annotation.elements),
    number: annotation.number,
    comment: annotation.comment,
    pageTitle: annotation.page.title,
    pageUrl: annotation.page.url,
    detail: annotation.selectedText,
  }),
  pending: {
    sending: annotation.status === "submitting",
    requiresText: true,
    update: (comment) =>
      store.getState().updateAnnotation(ownerKey, annotation.id, {
        comment,
        includeScreenshot: annotation.includeScreenshot,
      }),
    remove: () => store.getState().removeAnnotation(ownerKey, annotation.id),
  },
});

/** A sent browser annotation, read-only. */
export const sentPageItem = (annotation: SentBrowserAnnotation): FeedbackItem =>
  pageItem({ ...annotation, detail: annotation.source ? fileLine(annotation.source) : null });

/** The element of an annotation, and its selected text or source line. */
function PageElement({
  element,
  detail,
}: {
  element: string;
  detail: string | null;
}): ReactElement {
  return (
    <div className="rounded-md bg-foreground/[0.04] px-2.5 py-1.5 text-xs">
      <p className="text-foreground/90">{element}</p>
      {detail ? <p className="mt-0.5 line-clamp-3 text-muted-foreground">{detail}</p> : null}
    </div>
  );
}

/** `src/app/page.tsx:12:5` shows as `page.tsx:12`. */
const fileLine = (source: string): string => {
  const match = /^(.*?):(\d+)(?::\d+)?$/.exec(source);
  const path = match?.[1] ?? source;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return match ? `${name}:${match[2]}` : name;
};
