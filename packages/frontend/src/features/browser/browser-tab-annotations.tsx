import type { ReactElement } from "react";
import {
  type BrowserAnnotation,
  BrowserAnnotationList,
  useBrowserAnnotationStore,
} from "@/features/browser-annotations";
import type { BrowserAnchors } from "./use-browser-anchors";

export function AnnotationListContent({
  ownerKey,
  annotations,
  anchors,
}: {
  ownerKey: string;
  annotations: readonly BrowserAnnotation[];
  anchors: BrowserAnchors;
}): ReactElement {
  const store = useBrowserAnnotationStore().getState();
  return (
    <BrowserAnnotationList
      annotations={annotations}
      offPageIds={anchors.offPageIds}
      onSelect={(annotation) => anchors.reveal(annotation.id)}
      onUpdate={(annotation, changes) => store.updateAnnotation(ownerKey, annotation.id, changes)}
      onRemove={(annotation) => store.removeAnnotation(ownerKey, annotation.id)}
    />
  );
}
