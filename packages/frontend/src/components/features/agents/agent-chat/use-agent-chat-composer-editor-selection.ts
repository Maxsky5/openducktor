import type { RefObject } from "react";
import { useLayoutEffect, useRef } from "react";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerDraftEditResult,
  createTextSegment,
  findTextSegment,
  normalizeComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  getCaretOffsetWithinElement,
  getClosestTextSegmentElement,
  readEditableTextContent,
  setCaretOffsetWithinElement,
} from "./agent-chat-composer-selection";
import {
  type ActiveTextSelectionRange,
  readComposerSelectionRange,
  type TextSelectionTarget,
} from "./agent-chat-composer-selection-range";

export type {
  ActiveTextSelectionRange,
  TextSelectionTarget,
} from "./agent-chat-composer-selection-range";

export type ActiveTextSelection = {
  segmentId: string;
  element: HTMLElement;
  text: string;
  caretOffset: number | null;
};

/** Text that a paste inserts at a caret position. */
export type PendingInputState = TextSelectionTarget & { data: string };

const clampTextSelectionOffset = (text: string, offset: number): number => {
  return Math.max(0, Math.min(offset, text.length));
};

export const resolveSelectionTargetFromActiveSelection = (
  draft: AgentChatComposerDraft,
  activeSelection: ActiveTextSelection | null,
): TextSelectionTarget | null => {
  if (!activeSelection) {
    return null;
  }

  return resolveTextSelectionTarget(draft, {
    segmentId: activeSelection.segmentId,
    offset: activeSelection.caretOffset ?? activeSelection.text.length,
  });
};

export const resolveTextSelectionTarget = (
  draft: AgentChatComposerDraft,
  selectionTarget: TextSelectionTarget | null,
): TextSelectionTarget | null => {
  if (!selectionTarget || selectionTarget.segmentId.length === 0) {
    return null;
  }

  const segment = findTextSegment(draft, selectionTarget.segmentId);
  if (!segment) {
    return null;
  }

  return {
    segmentId: segment.id,
    offset: clampTextSelectionOffset(segment.text, selectionTarget.offset),
  };
};

export const getLastTextSelectionTarget = (
  draft: AgentChatComposerDraft,
): TextSelectionTarget | null => {
  for (let index = draft.segments.length - 1; index >= 0; index -= 1) {
    const segment = draft.segments[index];
    if (segment?.kind !== "text") {
      continue;
    }

    return {
      segmentId: segment.id,
      offset: segment.text.length,
    };
  }

  return null;
};

export const deriveTextSelectionTargetAfterInput = (
  draft: AgentChatComposerDraft,
  pendingInputState: PendingInputState | null,
  rememberedSelection: TextSelectionTarget | null,
): TextSelectionTarget | null => {
  const rememberedTarget = resolveTextSelectionTarget(
    draft,
    pendingInputState ?? rememberedSelection,
  );
  if (!rememberedTarget) {
    return getLastTextSelectionTarget(draft);
  }

  if (!pendingInputState) {
    return rememberedTarget;
  }

  return resolveTextSelectionTarget(draft, {
    segmentId: rememberedTarget.segmentId,
    offset: rememberedTarget.offset + pendingInputState.data.length,
  });
};

const toActiveSelection = (
  element: HTMLElement,
  caretOffset: number | null,
): ActiveTextSelection => ({
  segmentId: element.dataset.textSegmentId ?? "",
  element,
  text: readEditableTextContent(element),
  caretOffset,
});

const readTextSegmentFromContainerOffset = (
  container: HTMLElement,
  anchorOffset: number,
): ActiveTextSelection | null => {
  // Offset 0 on the container is the browser's default shell-level selection; let repair use the
  // remembered caret instead of snapping to the start of the composer.
  if (anchorOffset <= 0) {
    return null;
  }

  const childBefore = container.childNodes[anchorOffset - 1];
  const childAfter = container.childNodes[anchorOffset];
  const afterChip =
    childBefore instanceof HTMLElement && Boolean(childBefore.dataset.chipSegmentId);

  if (afterChip && childAfter instanceof HTMLElement && childAfter.dataset.textSegmentId) {
    return toActiveSelection(childAfter, 0);
  }

  if (
    anchorOffset >= container.childNodes.length &&
    childBefore instanceof HTMLElement &&
    childBefore.dataset.textSegmentId
  ) {
    return toActiveSelection(childBefore, readEditableTextContent(childBefore).length);
  }

  return null;
};

export const readActiveTextSelection = (
  root: HTMLElement,
  eventTarget?: EventTarget | null,
): ActiveTextSelection | null => {
  const selection = root.ownerDocument.getSelection();
  if (selection && selection.rangeCount > 0 && selection.isCollapsed) {
    const textSegment = getClosestTextSegmentElement(selection.anchorNode, root);
    if (textSegment) {
      return toActiveSelection(textSegment, getCaretOffsetWithinElement(textSegment));
    }

    if (selection.anchorNode === root) {
      const resolved = readTextSegmentFromContainerOffset(root, selection.anchorOffset);
      if (resolved) {
        return resolved;
      }
    }
  }

  if (eventTarget instanceof Node) {
    const textSegment = getClosestTextSegmentElement(eventTarget, root);
    if (textSegment) {
      return toActiveSelection(textSegment, getCaretOffsetWithinElement(textSegment));
    }
  }

  return null;
};

export const parseComposerDraftFromRoot = (
  root: HTMLElement,
  previousDraft: AgentChatComposerDraft,
): AgentChatComposerDraft => {
  const previousSegments = new Map(previousDraft.segments.map((segment) => [segment.id, segment]));
  const nextSegments: AgentChatComposerDraft["segments"] = [];

  for (const node of Array.from(root.childNodes)) {
    if (node instanceof HTMLElement && node.dataset.chipSegmentId) {
      const segmentId = node.dataset.segmentId;
      const previousSegment = segmentId ? previousSegments.get(segmentId) : undefined;
      if (previousSegment && previousSegment.kind !== "text") {
        nextSegments.push(previousSegment);
      }
      continue;
    }

    if (node instanceof HTMLElement && node.dataset.textSegmentId) {
      nextSegments.push(
        createTextSegment(readEditableTextContent(node), node.dataset.textSegmentId),
      );
      continue;
    }

    if (node instanceof Text) {
      if (node.textContent && node.textContent.length > 0) {
        nextSegments.push(createTextSegment(node.textContent));
      }
      continue;
    }

    if (node instanceof HTMLElement) {
      const text = readEditableTextContent(node);
      if (text.length > 0) {
        nextSegments.push(createTextSegment(text));
      }
    }
  }

  return normalizeComposerDraft({
    ...previousDraft,
    segments: nextSegments.length > 0 ? nextSegments : [createTextSegment("")],
  });
};

type UseAgentChatComposerEditorSelectionArgs = {
  editorRef: RefObject<HTMLDivElement | null>;
  selectionMemoryRef?: RefObject<TextSelectionTarget | null> | undefined;
};

export type UseAgentChatComposerEditorSelectionResult = {
  rememberSelectionTarget: (
    sourceDraft: AgentChatComposerDraft,
    selectionTarget: TextSelectionTarget | null,
  ) => void;
  getRememberedSelectionTarget: () => TextSelectionTarget | null;
  setPendingInputState: (pendingInputState: PendingInputState | null) => void;
  getPendingInputState: () => PendingInputState | null;
  clearPendingInputState: () => void;
  focusTextSegment: (segmentId: string, offset: number) => boolean;
  setPendingFocusTarget: (focusTarget: AgentChatComposerDraftEditResult["focusTarget"]) => void;
  resolveActiveTextSelection: (
    root: HTMLDivElement,
    sourceDraft: AgentChatComposerDraft,
    eventTarget?: EventTarget | null,
  ) => ActiveTextSelection | null;
  resolveActiveTextSelectionRange: (
    root: HTMLDivElement,
    sourceDraft: AgentChatComposerDraft,
  ) => ActiveTextSelectionRange | null;
  resolveSelectionTargetForLineBreak: (
    root: HTMLDivElement,
    sourceDraft: AgentChatComposerDraft,
    activeSelection: ActiveTextSelection | null,
  ) => TextSelectionTarget | null;
  focusTextSegmentWithMemory: (
    segmentId: string,
    offset: number,
    sourceDraft: AgentChatComposerDraft,
  ) => boolean;
  focusLastTextSegment: (sourceDraft: AgentChatComposerDraft) => void;
};

const usePendingFocus = (editorRef: RefObject<HTMLDivElement | null>) => {
  const pendingFocusRef = useRef<AgentChatComposerDraftEditResult["focusTarget"]>(null);

  const focusTextSegment = (segmentId: string, offset: number): boolean => {
    const target = editorRef.current?.querySelector<HTMLElement>(
      `[data-text-segment-id="${CSS.escape(segmentId)}"]`,
    );
    if (!target) {
      return false;
    }

    setCaretOffsetWithinElement(target, offset);
    return true;
  };

  useLayoutEffect(() => {
    const pendingFocus = pendingFocusRef.current;
    if (!pendingFocus) {
      return;
    }

    if (focusTextSegment(pendingFocus.segmentId, pendingFocus.offset)) {
      pendingFocusRef.current = null;
    }

    const rafId = requestAnimationFrame(() => {
      const nextPendingFocus = pendingFocusRef.current ?? pendingFocus;
      if (focusTextSegment(nextPendingFocus.segmentId, nextPendingFocus.offset)) {
        pendingFocusRef.current = null;
      }
    });

    return () => cancelAnimationFrame(rafId);
  });

  return {
    focusTextSegment,
    setPendingFocusTarget: (focusTarget: AgentChatComposerDraftEditResult["focusTarget"]) => {
      pendingFocusRef.current = focusTarget;
    },
  };
};

export const useAgentChatComposerEditorSelection = ({
  editorRef,
  selectionMemoryRef,
}: UseAgentChatComposerEditorSelectionArgs): UseAgentChatComposerEditorSelectionResult => {
  const internalRememberedSelectionRef = useRef<TextSelectionTarget | null>(null);
  const rememberedSelectionRef = selectionMemoryRef ?? internalRememberedSelectionRef;
  const pendingInputStateRef = useRef<PendingInputState | null>(null);
  const { focusTextSegment, setPendingFocusTarget } = usePendingFocus(editorRef);

  const rememberSelectionTarget = (
    sourceDraft: AgentChatComposerDraft,
    selectionTarget: TextSelectionTarget | null,
  ): void => {
    rememberedSelectionRef.current = resolveTextSelectionTarget(sourceDraft, selectionTarget);
  };

  const getFallbackSelectionTarget = (
    sourceDraft: AgentChatComposerDraft,
  ): TextSelectionTarget | null =>
    resolveTextSelectionTarget(sourceDraft, rememberedSelectionRef.current) ??
    getLastTextSelectionTarget(sourceDraft);

  const repairCollapsedSelection = (
    root: HTMLDivElement,
    sourceDraft: AgentChatComposerDraft,
  ): ActiveTextSelection | null => {
    const selection = root.ownerDocument.getSelection();
    if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
      return null;
    }

    const fallbackTarget = getFallbackSelectionTarget(sourceDraft);
    if (!fallbackTarget) {
      return null;
    }

    const didFocus = focusTextSegment(fallbackTarget.segmentId, fallbackTarget.offset);
    if (!didFocus) {
      setPendingFocusTarget(fallbackTarget);
      return null;
    }

    rememberSelectionTarget(sourceDraft, fallbackTarget);
    const repairedElement = root.querySelector<HTMLElement>(
      `[data-text-segment-id="${CSS.escape(fallbackTarget.segmentId)}"]`,
    );
    return repairedElement && toActiveSelection(repairedElement, fallbackTarget.offset);
  };

  const resolveActiveTextSelection = (
    root: HTMLDivElement,
    sourceDraft: AgentChatComposerDraft,
    eventTarget?: EventTarget | null,
  ): ActiveTextSelection | null =>
    readActiveTextSelection(root, eventTarget) ?? repairCollapsedSelection(root, sourceDraft);

  const resolveSelectionTargetForLineBreak = (
    root: HTMLDivElement,
    sourceDraft: AgentChatComposerDraft,
    activeSelection: ActiveTextSelection | null,
  ): TextSelectionTarget | null =>
    resolveSelectionTargetFromActiveSelection(
      sourceDraft,
      activeSelection ?? resolveActiveTextSelection(root, sourceDraft),
    ) ?? getFallbackSelectionTarget(sourceDraft);

  const focusTextSegmentWithMemory = (
    segmentId: string,
    offset: number,
    sourceDraft: AgentChatComposerDraft,
  ): boolean => {
    const selectionTarget = resolveTextSelectionTarget(sourceDraft, { segmentId, offset });
    if (!selectionTarget) {
      return false;
    }

    rememberSelectionTarget(sourceDraft, selectionTarget);
    const didFocus = focusTextSegment(selectionTarget.segmentId, selectionTarget.offset);
    if (!didFocus) {
      setPendingFocusTarget(selectionTarget);
    }
    return didFocus;
  };

  return {
    rememberSelectionTarget,
    getRememberedSelectionTarget: () => rememberedSelectionRef.current,
    setPendingInputState: (pendingInputState) => {
      pendingInputStateRef.current = pendingInputState;
    },
    getPendingInputState: () => pendingInputStateRef.current,
    clearPendingInputState: () => {
      pendingInputStateRef.current = null;
    },
    focusTextSegment,
    setPendingFocusTarget,
    resolveActiveTextSelection,
    resolveActiveTextSelectionRange: readComposerSelectionRange,
    resolveSelectionTargetForLineBreak,
    focusTextSegmentWithMemory,
    focusLastTextSegment: (sourceDraft) => {
      const target = getLastTextSelectionTarget(sourceDraft);
      if (target) focusTextSegmentWithMemory(target.segmentId, target.offset, sourceDraft);
    },
  };
};
