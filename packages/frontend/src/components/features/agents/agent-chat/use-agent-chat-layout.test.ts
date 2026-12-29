import { describe, expect, test } from "bun:test";
import { withAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  COMPOSER_EDITOR_MAX_HEIGHT_PX,
  COMPOSER_EDITOR_MIN_HEIGHT_PX,
  computeComposerEditorLayout,
  resizeComposerEditorElement,
  useAgentChatLayout,
} from "./use-agent-chat-layout";

type EditorResizeTarget = Parameters<typeof resizeComposerEditorElement>[0];

const createEditorElement = (contentHeight: number): HTMLDivElement => {
  const editor = document.createElement("div");
  editor.getBoundingClientRect = () => new DOMRect(0, 0, 0, contentHeight);
  return editor;
};

describe("use-agent-chat-layout helpers", () => {
  test("clamps the editor layout to minimum height", () => {
    expect(computeComposerEditorLayout(10)).toEqual({
      heightPx: COMPOSER_EDITOR_MIN_HEIGHT_PX,
      overflowY: "hidden",
    });
  });

  test("clamps the editor layout to maximum height and enables overflow", () => {
    expect(computeComposerEditorLayout(COMPOSER_EDITOR_MAX_HEIGHT_PX + 120)).toEqual({
      heightPx: COMPOSER_EDITOR_MAX_HEIGHT_PX,
      overflowY: "auto",
    });
  });

  test("resizeComposerEditorElement raises a short editor to the minimum height", () => {
    const style = { height: "40px", overflowY: "hidden" };
    const editor: EditorResizeTarget = {
      getBoundingClientRect: () => ({ height: 40 }),
      scrollHeight: 40,
      style,
      textContent: "draft",
    };

    resizeComposerEditorElement(editor, COMPOSER_EDITOR_MIN_HEIGHT_PX);

    expect(style).toEqual({ height: "44px", overflowY: "hidden" });
  });

  test("resizeComposerEditorElement keeps multiline height stable when the layout is unchanged", () => {
    const style = { height: "120px", overflowY: "hidden" };
    const editor: EditorResizeTarget = {
      getBoundingClientRect: () => ({ height: 120 }),
      scrollHeight: 120,
      style,
      textContent: "line one\nline two",
    };

    resizeComposerEditorElement(editor, COMPOSER_EDITOR_MIN_HEIGHT_PX);

    expect(style).toEqual({ height: "120px", overflowY: "hidden" });
  });

  test("resizeComposerEditorElement detects native multiline growth from the last synced height", () => {
    const style = { height: "", overflowY: "hidden" };
    const editor: EditorResizeTarget = {
      getBoundingClientRect: () => ({ height: 120 }),
      scrollHeight: 120,
      style,
      textContent: "line one\nline two",
    };

    resizeComposerEditorElement(editor, COMPOSER_EDITOR_MIN_HEIGHT_PX);

    expect(style.height).toBe("120px");
  });

  test("resizeComposerEditorElement keeps the fraction of a pixel of its rendered lines", () => {
    // Middle-aligned text lines make the content 45.48 pixels high, as its placeholder or
    // prediction. The integer scrollHeight rounds it to 45, which shrinks the composer on accept.
    const style = { height: `${COMPOSER_EDITOR_MIN_HEIGHT_PX}px`, overflowY: "hidden" };
    const editor: EditorResizeTarget = {
      getBoundingClientRect: () => ({ height: 45.48 }),
      scrollHeight: 45,
      style,
      textContent: "Can you review the current changes?",
    };

    resizeComposerEditorElement(editor, COMPOSER_EDITOR_MIN_HEIGHT_PX);

    expect(style).toEqual({ height: "45.48px", overflowY: "hidden" });
  });

  test("resizeComposerEditorElement shrinks when content height decreases", () => {
    const style = { height: "120px", overflowY: "hidden" };
    const editor: EditorResizeTarget = {
      getBoundingClientRect: () => ({
        height: style.height === "auto" ? COMPOSER_EDITOR_MIN_HEIGHT_PX : 120,
      }),
      scrollHeight: COMPOSER_EDITOR_MIN_HEIGHT_PX,
      style,
      textContent: "short",
    };

    resizeComposerEditorElement(editor, COMPOSER_EDITOR_MIN_HEIGHT_PX);

    expect(style.height).toBe(`${COMPOSER_EDITOR_MIN_HEIGHT_PX}px`);
  });

  test("resizeComposerEditorElement sets no height for a single-line draft already at min height", () => {
    const style = { height: "", overflowY: "hidden" };
    const editor: EditorResizeTarget = {
      getBoundingClientRect: () => ({ height: COMPOSER_EDITOR_MIN_HEIGHT_PX }),
      scrollHeight: COMPOSER_EDITOR_MIN_HEIGHT_PX,
      style,
      textContent: "draft",
    };

    resizeComposerEditorElement(editor, COMPOSER_EDITOR_MIN_HEIGHT_PX);

    expect(style.height).toBe("");
  });

  test("resizeComposerEditorElement clamps empty drafts to minimum height", () => {
    const style = { height: "220px", overflowY: "auto" };
    const editor: EditorResizeTarget = {
      getBoundingClientRect: () => ({ height: 220 }),
      scrollHeight: 220,
      style,
      textContent: "",
    };

    resizeComposerEditorElement(editor, COMPOSER_EDITOR_MIN_HEIGHT_PX);

    expect(style).toEqual({ height: "44px", overflowY: "hidden" });
  });

  test("resizes the editor to its content in the next frame", async () => {
    await withAnimationFrameTestDriver(async (animationFrameDriver) => {
      const harness = createSharedHookHarness(useAgentChatLayout, {
        displayedSessionKey: "session-1",
      });

      await harness.mount();

      const state = harness.getLatest();
      const editor = createEditorElement(120);
      state.composerEditorRef.current = editor;

      await animationFrameDriver.flushFrames();

      editor.textContent = "line one\nline two";
      state.resizeComposerEditor();

      expect(animationFrameDriver.pendingFrameCount()).toBe(1);
      await animationFrameDriver.flushFrame();
      expect(editor.style.height).toBe("120px");

      state.resizeComposerEditor();
      expect(animationFrameDriver.pendingFrameCount()).toBe(1);
      await animationFrameDriver.flushFrame();
      expect(editor.style.height).toBe("120px");

      editor.textContent = "";
      state.resizeComposerEditor();
      expect(animationFrameDriver.pendingFrameCount()).toBe(1);

      await animationFrameDriver.flushFrame();
      expect(editor.style.height).toBe("44px");

      await harness.unmount();
    });
  });

  test("initializes the editor height when its ref becomes available after first mount", async () => {
    await withAnimationFrameTestDriver(async (animationFrameDriver) => {
      const harness = createSharedHookHarness(useAgentChatLayout, {
        displayedSessionKey: "session-1",
      });

      await harness.mount();

      const state = harness.getLatest();
      const editor = createEditorElement(220);
      editor.style.height = "220px";

      state.composerEditorRef.current = editor;
      state.resizeComposerEditor();
      await animationFrameDriver.flushFrame();

      expect(editor.style.height).toBe("44px");

      await harness.unmount();
    });
  });
});
