import { describe, expect, mock, test } from "bun:test";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  createDataTransferItemFixture,
  createDataTransferItemListFixture,
  createDataTransferFixture,
  createFileListFixture,
} from "@/test-utils/focused-fixture";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerSegment,
  type applyComposerDraftEdit,
  createSessionMentionSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { formatSessionLink } from "@openducktor/contracts";
import { useAgentChatComposerEditorEvents } from "./use-agent-chat-composer-editor-events";
import type {
  ActiveTextSelection,
  TextSelectionTarget,
} from "./use-agent-chat-composer-editor-selection";

type EventsHookArgs = Parameters<typeof useAgentChatComposerEditorEvents>[0];

type EventsTestSetupOverrides = {
  draft?: AgentChatComposerDraft;
  activeSelection?: ActiveTextSelection | null;
  lineBreakTarget?: TextSelectionTarget | null;
  disabled?: boolean;
  resolvePastedText?: EventsHookArgs["resolvePastedText"];
  rememberedSelectionTarget?: TextSelectionTarget | null;
};

const createDraft = (text = "hello", segmentId = "segment-1"): AgentChatComposerDraft => ({
  segments: [createTextSegment(text, segmentId)],
  attachments: [],
});

const createActiveSelection = (
  overrides: Partial<ActiveTextSelection> = {},
): ActiveTextSelection => ({
  segmentId: "segment-1",
  element: document.createElement("div"),
  text: "hello",
  caretOffset: 5,
  ...overrides,
});

const createBeforeInputEvent = (
  root: HTMLDivElement,
  inputType: string,
  data: string | null = null,
) => {
  const nativeEvent = new InputEvent("beforeinput", { inputType, data });
  Object.defineProperty(nativeEvent, "data", { value: data });

  return {
    currentTarget: root,
    target: root,
    preventDefault: mock(() => {}),
    nativeEvent,
  };
};

const createPasteEvent = (root: HTMLDivElement, file: File) => {
  return {
    currentTarget: root,
    target: root,
    preventDefault: mock(() => {}),
    clipboardData: createDataTransferFixture({
      items: createDataTransferItemListFixture([
        createDataTransferItemFixture({
          kind: "file",
          type: file.type,
          file,
        }),
      ]),
      files: createFileListFixture([file]),
      types: ["Files"],
    }),
  };
};

const createEventsTestSetup = (overrides: EventsTestSetupOverrides = {}) => {
  const root: HTMLDivElement = document.createElement("div");
  const sourceDraft = overrides.draft ?? createDraft();
  const activeSelection = overrides.activeSelection ?? createActiveSelection();
  const lineBreakTarget = overrides.lineBreakTarget ?? { segmentId: "segment-1", offset: 5 };
  const latestDraftRef = { current: sourceDraft };

  const selection: EventsHookArgs["selection"] = {
    rememberSelectionTarget: mock(() => {}),
    getRememberedSelectionTarget: mock(() => overrides.rememberedSelectionTarget ?? null),
    setPendingInputState: mock(() => {}),
    getPendingInputState: mock(() => null),
    clearPendingInputState: mock(() => {}),
    focusTextSegment: mock(() => true),
    setPendingFocusTarget: mock(() => {}),
    resolveActiveTextSelection: mock(() => activeSelection),
    resolveActiveTextSelectionRange: mock(() => null),
    resolveSelectionTargetForLineBreak: mock(() => lineBreakTarget),
    focusTextSegmentWithMemory: mock(() => true),
  };

  const onDraftChange = mock(() => {});
  const onEditorInput = mock(() => {});
  const onAddFiles = mock(() => {});
  const onSend = mock(() => {});
  const closeSlashMenu = mock(() => {});
  const closeReferenceMenu = mock(() => {});
  const closeSkillMenu = mock(() => {});
  const syncMenusForSelectionTarget = mock(() => {});
  const moveActiveReferenceIndex = mock(() => false);
  const moveActiveSlashIndex = mock(() => false);
  const moveActiveSkillIndex = mock(() => false);
  const applyEditResult = mock((_result: ReturnType<typeof applyComposerDraftEdit>) => true);
  const clearComposerContents = mock(() => true);
  const insertNewlineAtSelectionTarget = mock(() => true);
  const selectSlashCommand = mock(() => {});
  const selectSkillReference = mock(() => {});
  const selectSubagentReference = mock(() => {});
  const selectFileSearchResult = mock(() => {});
  const selectSessionMention = mock(() => {});

  const args: EventsHookArgs = {
    disabled: overrides.disabled ?? false,
    onDraftChange,
    onEditorInput,
    onAddFiles,
    onSend,
    latestDraftRef,
    selection,
    slashMenuState: null,
    referenceMenuState: null,
    skillMenuState: null,
    filteredSlashCommands: [],
    filteredSkills: [],
    referenceMenuItems: [],
    activeSlashIndex: 0,
    activeSkillIndex: 0,
    activeReferenceIndex: 0,
    closeSlashMenu,
    closeReferenceMenu,
    closeSkillMenu,
    closePullRequestMenu: mock(() => {}),
    pullRequestMenu: {
      state: null,
      items: [],
      activeIndex: 0,
      moveActiveIndex: mock(() => false),
      select: mock(() => {}),
      dismiss: mock(() => {}),
    },
    syncMenusForSelectionTarget,
    moveActiveReferenceIndex,
    moveActiveSlashIndex,
    moveActiveSkillIndex,
    applyEditResult,
    clearComposerContents,
    insertNewlineAtSelectionTarget,
    selectSlashCommand,
    selectSkillReference,
    selectSubagentReference,
    selectFileSearchResult,
    selectSessionMention,
    resolvePastedText: overrides.resolvePastedText ?? null,
  };

  const harness = createHookHarness(
    (props: EventsHookArgs) => useAgentChatComposerEditorEvents(props),
    args,
  );

  return {
    harness,
    root,
    latestDraftRef,
    sourceDraft,
    activeSelection,
    lineBreakTarget,
    selection,
    onDraftChange,
    onEditorInput,
    onAddFiles,
    closeSlashMenu,
    closeReferenceMenu,
    closeSkillMenu,
    insertNewlineAtSelectionTarget,
    applyEditResult,
  };
};

describe("useAgentChatComposerEditorEvents", () => {
  test("intercepts beforeinput line breaks and routes them through draft insertion", async () => {
    const setup = createEventsTestSetup({
      activeSelection: createActiveSelection({ caretOffset: 2 }),
      lineBreakTarget: { segmentId: "segment-1", offset: 2 },
    });
    await setup.harness.mount();

    const event = createBeforeInputEvent(setup.root, "insertLineBreak");

    await setup.harness.run((state) => {
      state.handleEditorBeforeInput(event);
    });

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.selection.rememberSelectionTarget).toHaveBeenCalledWith(setup.sourceDraft, {
      segmentId: "segment-1",
      offset: 2,
    });
    expect(setup.selection.setPendingInputState).toHaveBeenCalledWith({
      segmentId: "segment-1",
      offset: 2,
      inputType: "insertLineBreak",
      data: null,
    });
    expect(setup.closeSlashMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeReferenceMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeSkillMenu).toHaveBeenCalledTimes(1);
    expect(setup.selection.resolveSelectionTargetForLineBreak).toHaveBeenCalledWith(
      setup.root,
      setup.sourceDraft,
      setup.activeSelection,
    );
    expect(setup.insertNewlineAtSelectionTarget).toHaveBeenCalledWith({
      segmentId: "segment-1",
      offset: 2,
    });

    await setup.harness.unmount();
  });

  test("treats pasted images as attachments and skips text editing", async () => {
    const setup = createEventsTestSetup();
    await setup.harness.mount();

    const file = new File(["image"], "pasted-image.png", { type: "image/png" });
    const event = createPasteEvent(setup.root, file);

    await setup.harness.run((state) => {
      state.handleEditorPaste(event);
    });

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.selection.clearPendingInputState).toHaveBeenCalledTimes(1);
    expect(setup.closeSlashMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeReferenceMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeSkillMenu).toHaveBeenCalledTimes(1);
    expect(setup.onAddFiles).toHaveBeenCalledWith([file]);
    expect(setup.onDraftChange).not.toHaveBeenCalled();
    expect(setup.onEditorInput).not.toHaveBeenCalled();
    expect(setup.selection.resolveActiveTextSelection).not.toHaveBeenCalled();

    await setup.harness.unmount();
  });

  const pasteSessionLink = async (
    setup: ReturnType<typeof createEventsTestSetup>,
    text: string,
  ): Promise<void> => {
    // The editor DOM holds one text segment, and the caret is at its end.
    setup.root.setAttribute("data-composer-content-root", "");
    const segment = document.createElement("span");
    segment.dataset.textSegmentId = "segment-1";
    segment.textContent = "hello";
    setup.root.append(segment);
    document.body.append(setup.root);
    const range = document.createRange();
    range.setStart(segment.firstChild ?? segment, 5);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    const clipboardData = createDataTransferFixture({ types: ["text/plain"] });
    clipboardData.setData("text/plain", text);
    await setup.harness.run((state) => {
      state.handleEditorPaste({
        currentTarget: setup.root,
        target: setup.root,
        preventDefault: mock(() => {}),
        clipboardData,
      });
    });
  };

  test("pastes session links as text at once, then turns the pasted range into chips", async () => {
    const address = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-1" };
    const link = formatSessionLink(address);
    const pasted = `See ${link} now`;
    const resolvePastedText = mock(async () => [
      createTextSegment("See "),
      createSessionMentionSegment(address, "Login decision", "chip-1"),
      createTextSegment(" now"),
    ]);
    const setup = createEventsTestSetup({
      resolvePastedText,
      rememberedSelectionTarget: { segmentId: "segment-1", offset: 5 + pasted.length },
    });
    await setup.harness.mount();
    await pasteSessionLink(setup, pasted);
    await setup.harness.run(async () => {
      await Promise.resolve();
    });

    expect(setup.onDraftChange).toHaveBeenCalled();
    expect(resolvePastedText).toHaveBeenCalledWith(pasted);
    const result = setup.applyEditResult.mock.calls[0]?.[0];
    expect(
      result?.draft.segments.map((segment) =>
        segment.kind === "text" ? segment.text : segment.kind,
      ),
    ).toEqual(["helloSee ", "session_mention", " now"]);

    setup.root.remove();
    await setup.harness.unmount();
  });

  test("keeps pasted links as text when the draft changed before the check ended", async () => {
    const address = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-1" };
    const link = formatSessionLink(address);
    let finish: (segments: AgentChatComposerSegment[]) => void = () => {};
    const resolvePastedText = mock(
      () =>
        new Promise<AgentChatComposerSegment[]>((resolve) => {
          finish = resolve;
        }),
    );
    const setup = createEventsTestSetup({
      resolvePastedText,
      rememberedSelectionTarget: { segmentId: "segment-1", offset: 5 + link.length },
    });
    await setup.harness.mount();
    await pasteSessionLink(setup, link);
    // A send clears the draft while the check runs.
    setup.latestDraftRef.current = createDraft("", "segment-2");
    await setup.harness.run(async () => {
      finish([createSessionMentionSegment(address, "Login decision", "chip-1")]);
      await Promise.resolve();
    });

    expect(setup.applyEditResult).not.toHaveBeenCalled();

    setup.root.remove();
    await setup.harness.unmount();
  });
});
