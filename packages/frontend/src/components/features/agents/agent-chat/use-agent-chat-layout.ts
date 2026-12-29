import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

export const COMPOSER_EDITOR_MIN_HEIGHT_PX = 44;
export const COMPOSER_EDITOR_MAX_HEIGHT_PX = 220;

type ComposerEditorLayout = {
  heightPx: number;
  overflowY: "auto" | "hidden";
};

const readInlineHeightPx = (styleHeight: string): number | null => {
  const inlineHeight = Number.parseFloat(styleHeight);
  if (Number.isFinite(inlineHeight) && inlineHeight > 0) {
    return inlineHeight;
  }
  return null;
};

export const computeComposerEditorLayout = (
  contentHeight: number,
  scrollHeight = contentHeight,
): ComposerEditorLayout => {
  const heightPx = Math.min(
    COMPOSER_EDITOR_MAX_HEIGHT_PX,
    Math.max(COMPOSER_EDITOR_MIN_HEIGHT_PX, contentHeight),
  );
  return {
    heightPx,
    overflowY: scrollHeight > COMPOSER_EDITOR_MAX_HEIGHT_PX ? "auto" : "hidden",
  };
};

type ComposerResizableElement = {
  readonly scrollHeight: number;
  readonly style: Pick<CSSStyleDeclaration, "height" | "overflowY">;
  readonly textContent: string | null;
  getBoundingClientRect(): Pick<DOMRect, "height">;
};

/**
 * The content height of an editor with `height: auto`. The text spans of the editor align to the
 * middle of the line, which makes each line a fraction of a pixel taller than its line height. The
 * rendered height keeps that fraction, as the placeholder and the prediction do, so a typed or
 * accepted draft keeps the composer height. The integer `scrollHeight` rounds it away.
 */
const readRenderedContentHeight = (editor: ComposerResizableElement): number =>
  editor.getBoundingClientRect().height;

export const resizeComposerEditorElement = (
  editor: ComposerResizableElement,
  previousHeightPx: number,
): void => {
  if (!editor.textContent) {
    const nextHeight = COMPOSER_EDITOR_MIN_HEIGHT_PX;
    const inlineHeight = readInlineHeightPx(editor.style.height);
    if (inlineHeight === null || Math.abs(inlineHeight - nextHeight) > 0.5) {
      editor.style.height = `${nextHeight}px`;
    }
    if (editor.style.overflowY !== "hidden") {
      editor.style.overflowY = "hidden";
    }
    return;
  }

  const currentHeight = readInlineHeightPx(editor.style.height) ?? previousHeightPx;
  const previousInlineHeight = editor.style.height;
  editor.style.height = "auto";
  const layout = computeComposerEditorLayout(
    readRenderedContentHeight(editor),
    editor.scrollHeight,
  );
  editor.style.height = previousInlineHeight;
  const didHeightChange = Math.abs(currentHeight - layout.heightPx) > 0.5;
  if (didHeightChange) {
    editor.style.height = `${layout.heightPx}px`;
  }
  if (editor.style.overflowY !== layout.overflowY) {
    editor.style.overflowY = layout.overflowY;
  }
};

type UseAgentChatLayoutInput = {
  displayedSessionKey: string | null;
};

type UseAgentChatLayoutResult = {
  messagesContainerRef: React.RefObject<HTMLDivElement | null>;
  composerFormRef: React.RefObject<HTMLFormElement | null>;
  composerEditorRef: React.RefObject<HTMLDivElement | null>;
  resizeComposerEditor: () => void;
};

export const useAgentChatLayout = ({
  displayedSessionKey,
}: UseAgentChatLayoutInput): UseAgentChatLayoutResult => {
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const composerFormRef = useRef<HTMLFormElement | null>(null);
  const composerEditorRef = useRef<HTMLDivElement | null>(null);
  const resizeFrameIdRef = useRef<number | null>(null);
  const didInitializeComposerForSessionRef = useRef(false);
  const composerEditorHeightRef = useRef(COMPOSER_EDITOR_MIN_HEIGHT_PX);

  const flushComposerEditorResize = useCallback((): void => {
    const editor = composerEditorRef.current;
    if (!editor) {
      return;
    }

    resizeComposerEditorElement(editor, composerEditorHeightRef.current);
    composerEditorHeightRef.current =
      readInlineHeightPx(editor.style.height) ?? composerEditorHeightRef.current;
  }, []);

  const resizeComposerEditor = useCallback((): void => {
    if (resizeFrameIdRef.current !== null) {
      return;
    }

    resizeFrameIdRef.current = requestAnimationFrame(() => {
      resizeFrameIdRef.current = null;
      flushComposerEditorResize();
    });
  }, [flushComposerEditorResize]);

  // The effect below sizes the editor of the new session in the same commit.
  useLayoutEffect(() => {
    void displayedSessionKey;
    didInitializeComposerForSessionRef.current = false;
    composerEditorHeightRef.current = COMPOSER_EDITOR_MIN_HEIGHT_PX;
  }, [displayedSessionKey]);

  useLayoutEffect(() => {
    if (didInitializeComposerForSessionRef.current) {
      return;
    }
    if (!composerEditorRef.current) {
      return;
    }

    didInitializeComposerForSessionRef.current = true;
    flushComposerEditorResize();
    resizeComposerEditor();
  });

  useEffect(
    () => () => {
      if (resizeFrameIdRef.current === null) return;
      cancelAnimationFrame(resizeFrameIdRef.current);
      resizeFrameIdRef.current = null;
    },
    [],
  );

  return {
    messagesContainerRef,
    composerFormRef,
    composerEditorRef,
    resizeComposerEditor,
  };
};
