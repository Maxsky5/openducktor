import { describe, expect, mock, spyOn, test } from "bun:test";
import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import type {
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import {
  type AgentChatComposerDraft,
  createFileReferenceSegment,
  createSlashCommandSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { handleComposerEditorKeyDown } from "./agent-chat-composer-editor-keydown";
import * as caretLineModule from "./agent-chat-composer-caret-line";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import type {
  ComposerPredictionKeyboard,
  PullRequestMenuKeyboard,
} from "./agent-chat-composer-editor-keydown";
import { isApplePlatform } from "@/lib/device-platform";
import { buildFileSearchResult } from "./agent-chat-test-fixtures";
import type {
  ReferenceMenuState,
  SkillMenuState,
} from "./use-agent-chat-composer-editor-autocomplete";
import type { ReferenceMenuItem } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import type {
  ActiveTextSelection,
  ActiveTextSelectionRange,
  TextSelectionTarget,
} from "./use-agent-chat-composer-editor-selection";

type KeyDownTestSetupOverrides = {
  primaryMode?: AgentMessageSubmitMode;
  sourceDraft?: AgentChatComposerDraft;
  activeSelection?: ActiveTextSelection | null;
  referenceMenuState?: ReferenceMenuState | null;
  skillMenuState?: SkillMenuState | null;
  slashMenuState?: {
    query: string;
    textSegmentId: string;
    rangeStart: number;
    rangeEnd: number;
  } | null;
  filteredSlashCommands?: AgentSlashCommand[];
  filteredSkills?: AgentSkillReference[];
  referenceMenuItems?: ReferenceMenuItem[];
  activeSlashIndex?: number;
  activeSkillIndex?: number;
  activeReferenceIndex?: number;
  pullRequestMenu?: Partial<PullRequestMenuKeyboard>;
  disabled?: boolean;
  key?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  repairedSelection?: ActiveTextSelection | null;
  selectedTextRange?: ActiveTextSelectionRange | null;
  lineBreakTarget?: TextSelectionTarget | null;
  selectComposerContents?: boolean;
  isComposerContentFullySelected?: boolean;
  applyEditResult?: boolean;
  promptRecall?: AgentChatComposerPromptRecall;
  prediction?: ComposerPredictionKeyboard;
};

const slashCommand: AgentSlashCommand = {
  id: "compact",
  trigger: "compact",
  title: "Compact",
  description: "Compact the session",
  hints: ["compact"],
};

const slashCommandTwo: AgentSlashCommand = {
  id: "summarize",
  trigger: "summarize",
  title: "Summarize",
  description: "Summarize the thread",
  hints: ["summary"],
};

const createActiveSelection = (
  overrides: Partial<ActiveTextSelection> = {},
): ActiveTextSelection => ({
  segmentId: "segment-1",
  element: document.createElement("div"),
  text: "hello",
  caretOffset: 5,
  ...overrides,
});

const createActiveSelectionRange = (
  overrides: Partial<ActiveTextSelectionRange> = {},
): ActiveTextSelectionRange => ({
  start: {
    segmentId: "segment-1",
    offset: 0,
  },
  end: {
    segmentId: "segment-1",
    offset: 5,
  },
  ...overrides,
});

const createDraft = (text = "hello", segmentId = "segment-1"): AgentChatComposerDraft => ({
  segments: [createTextSegment(text, segmentId)],
  attachments: [],
});

const createKeyDownTestSetup = (overrides: KeyDownTestSetupOverrides = {}) => {
  const root: HTMLDivElement = document.createElement("div");
  const event = {
    key: overrides.key ?? "Enter",
    shiftKey: overrides.shiftKey ?? false,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    altKey: overrides.altKey ?? false,
    repeat: overrides.repeat ?? false,
    nativeEvent: { isComposing: overrides.isComposing ?? false },
    preventDefault: mock(() => {}),
  };
  const lineBreakTarget = overrides.lineBreakTarget ?? { segmentId: "segment-1", offset: 5 };
  const repairedSelection = overrides.repairedSelection ?? null;
  const sourceDraft = overrides.sourceDraft ?? createDraft();

  const selection = {
    resolveActiveTextSelection: mock(() => repairedSelection),
    resolveActiveTextSelectionRange: mock(() => overrides.selectedTextRange ?? null),
    resolveSelectionTargetForLineBreak: mock(() => lineBreakTarget),
    focusTextSegmentWithMemory: mock(() => true),
  };
  const selectComposerContents = mock(() => overrides.selectComposerContents ?? true);
  const isComposerContentFullySelected = mock(
    () => overrides.isComposerContentFullySelected ?? false,
  );
  const moveActiveReferenceIndex = mock(() => false);
  const moveActiveSlashIndex = mock(() => false);
  const moveActiveSkillIndex = mock(() => false);
  const closeSlashMenu = mock(() => {});
  const closeReferenceMenu = mock(() => {});
  const closeSkillMenu = mock(() => {});
  const closePullRequestMenu = mock(() => {});
  const pullRequestMenu = {
    state: null,
    items: [],
    activeIndex: 0,
    moveActiveIndex: mock(() => false),
    select: mock(() => {}),
    dismiss: mock(() => {}),
    ...overrides.pullRequestMenu,
  } satisfies PullRequestMenuKeyboard;
  const onSend = mock((_mode: AgentMessageSubmitMode) => {});
  const clearComposerContents = mock(() => true);
  const insertNewlineAtSelectionTarget = mock(() => true);
  const selectSlashCommand = mock(() => {});
  const selectSkillReference = mock(() => {});
  const selectReference = mock(() => {});
  const applyEditResult = mock(() => overrides.applyEditResult ?? true);

  return {
    event,
    selection,
    moveActiveReferenceIndex,
    moveActiveSlashIndex,
    moveActiveSkillIndex,
    closeSlashMenu,
    closeReferenceMenu,
    closeSkillMenu,
    closePullRequestMenu,
    pullRequestMenu,
    onSend,
    clearComposerContents,
    insertNewlineAtSelectionTarget,
    selectSlashCommand,
    selectSkillReference,
    selectReference,
    applyEditResult,
    selectComposerContents,
    isComposerContentFullySelected,
    handled: () => {
      const args: Parameters<typeof handleComposerEditorKeyDown>[0] = {
        event,
        root,
        sourceDraft,
        activeSelection: overrides.activeSelection ?? null,
        disabled: overrides.disabled ?? false,
        primaryMode: overrides.primaryMode ?? "default",
        selection,
        selectComposerContents,
        isComposerContentFullySelected,
        referenceMenuState: overrides.referenceMenuState ?? null,
        slashMenuState: overrides.slashMenuState ?? null,
        skillMenuState: overrides.skillMenuState ?? null,
        filteredSlashCommands: overrides.filteredSlashCommands ?? [slashCommand],
        filteredSkills: overrides.filteredSkills ?? [],
        referenceMenuItems: overrides.referenceMenuItems ?? [],
        activeSlashIndex: overrides.activeSlashIndex ?? 0,
        activeSkillIndex: overrides.activeSkillIndex ?? 0,
        activeReferenceIndex: overrides.activeReferenceIndex ?? 0,
        moveActiveReferenceIndex,
        moveActiveSlashIndex,
        moveActiveSkillIndex,
        closeSlashMenu,
        closeReferenceMenu,
        closeSkillMenu,
        closePullRequestMenu,
        pullRequestMenu,
        onSend,
        clearComposerContents,
        insertNewlineAtSelectionTarget,
        selectSlashCommand,
        selectSkillReference,
        selectReference,
        applyEditResult,
      };
      if (overrides.promptRecall) {
        args.promptRecall = overrides.promptRecall;
      }
      if (overrides.prediction) {
        args.prediction = overrides.prediction;
      }
      return handleComposerEditorKeyDown(args);
    },
  };
};

const steerModifier = (): Pick<KeyDownTestSetupOverrides, "metaKey" | "ctrlKey"> =>
  isApplePlatform() ? { metaKey: true } : { ctrlKey: true };

describe("agent-chat-composer-editor-keydown", () => {
  describe("composer prediction", () => {
    const createPrediction = () => ({ accept: mock(() => {}), dismiss: mock(() => {}) });
    const emptyDraft = createDraft("");

    test.each([
      { name: "Shift+Tab", key: "Tab", shiftKey: true },
      { name: "Alt+Right Arrow", key: "ArrowRight", altKey: true },
      { name: "Ctrl+Tab", key: "Tab", ctrlKey: true },
      { name: "Meta+Right Arrow", key: "ArrowRight", metaKey: true },
      { name: "IME composition", key: "Tab", isComposing: true },
      { name: "a disabled composer", key: "Tab", disabled: true },
    ])("$name keeps its normal action", (overrides) => {
      const prediction = createPrediction();
      const { name: _name, ...keyOverrides } = overrides;
      const setup = createKeyDownTestSetup({
        ...keyOverrides,
        sourceDraft: emptyDraft,
        prediction,
      });
      setup.handled();
      expect(prediction.accept).not.toHaveBeenCalled();
      expect(setup.event.preventDefault).not.toHaveBeenCalled();
    });

    test("an open menu keeps Tab and Escape", () => {
      const prediction = createPrediction();
      const slashMenuState = { query: "", textSegmentId: "segment-1", rangeStart: 0, rangeEnd: 1 };
      for (const key of ["Tab", "Escape"]) {
        createKeyDownTestSetup({
          key,
          sourceDraft: emptyDraft,
          prediction,
          slashMenuState,
        }).handled();
      }
      expect(prediction.accept).not.toHaveBeenCalled();
      expect(prediction.dismiss).not.toHaveBeenCalled();
    });

    test("Tab moves focus normally without an offered prediction", () => {
      const setup = createKeyDownTestSetup({ key: "Tab", sourceDraft: emptyDraft });
      expect(setup.handled()).toBe(false);
      expect(setup.event.preventDefault).not.toHaveBeenCalled();
    });
  });

  describe("pull request picker", () => {
    const item = {
      number: 42,
      title: "Fix login",
      url: "https://github.com/acme/app/pull/42",
      state: "open" as const,
    };
    const state = { textSegmentId: "text-1", query: "4", rangeStart: 0, rangeEnd: 2 };

    test("inserts the highlighted pull request on enter", () => {
      const setup = createKeyDownTestSetup({
        key: "Enter",
        pullRequestMenu: { state, items: [item] },
      });
      expect(setup.handled()).toBe(true);
      expect(setup.pullRequestMenu.select).toHaveBeenCalledWith(item);
      expect(setup.onSend).not.toHaveBeenCalled();
    });

    test("sends the # text on enter when the picker has no pull request row", () => {
      const setup = createKeyDownTestSetup({ key: "Enter", pullRequestMenu: { state, items: [] } });
      expect(setup.handled()).toBe(true);
      expect(setup.pullRequestMenu.select).not.toHaveBeenCalled();
      expect(setup.onSend).toHaveBeenCalledWith("default");
    });

    test("leaves tab to the composer when the picker has no pull request row", () => {
      const setup = createKeyDownTestSetup({ key: "Tab", pullRequestMenu: { state, items: [] } });
      expect(setup.handled()).toBe(false);
      expect(setup.event.preventDefault).not.toHaveBeenCalled();
    });

    test("dismisses the picker on escape", () => {
      const setup = createKeyDownTestSetup({
        key: "Escape",
        pullRequestMenu: { state, items: [] },
      });
      expect(setup.handled()).toBe(true);
      expect(setup.pullRequestMenu.dismiss).toHaveBeenCalledTimes(1);
    });
  });

  test("sends a default message on enter", () => {
    const setup = createKeyDownTestSetup();

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.onSend).toHaveBeenCalledWith("default");
  });

  test.each<AgentMessageSubmitMode>(["default", "steer"])(
    "sends the alternate mode before autocomplete with primary %s",
    (primaryMode) => {
      const setup = createKeyDownTestSetup({
        primaryMode,
        ...steerModifier(),
        slashMenuState: {
          query: "sum",
          textSegmentId: "segment-1",
          rangeStart: 0,
          rangeEnd: 4,
        },
        filteredSlashCommands: [slashCommand, slashCommandTwo],
      });

      expect(setup.handled()).toBe(true);
      expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
      expect(setup.onSend).toHaveBeenCalledTimes(1);
      expect(setup.onSend).toHaveBeenCalledWith(primaryMode === "steer" ? "default" : "steer");
      expect(setup.selectSlashCommand).not.toHaveBeenCalled();
    },
  );

  test("captures a repeated or disabled steer shortcut without sending", () => {
    const repeated = createKeyDownTestSetup({ ...steerModifier(), repeat: true });
    const disabled = createKeyDownTestSetup({ ...steerModifier(), disabled: true });

    expect(repeated.handled()).toBe(true);
    expect(disabled.handled()).toBe(true);
    expect(repeated.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(disabled.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(repeated.onSend).not.toHaveBeenCalled();
    expect(disabled.onSend).not.toHaveBeenCalled();
  });

  test.each<AgentMessageSubmitMode>(["default", "steer"])(
    "leaves composing Enter to the input method editor with primary %s",
    (primaryMode) => {
      const plain = createKeyDownTestSetup({ primaryMode, isComposing: true });
      const steer = createKeyDownTestSetup({
        primaryMode,
        ...steerModifier(),
        isComposing: true,
      });

      expect(plain.handled()).toBe(false);
      expect(steer.handled()).toBe(false);
      expect(plain.event.preventDefault).not.toHaveBeenCalled();
      expect(steer.event.preventDefault).not.toHaveBeenCalled();
      expect(plain.onSend).not.toHaveBeenCalled();
      expect(steer.onSend).not.toHaveBeenCalled();
    },
  );

  test("prefers reference-menu file selection over send on enter", () => {
    const results = [
      buildFileSearchResult({ path: "src/a.ts", name: "a.ts" }),
      buildFileSearchResult({ path: "src/b.ts", name: "b.ts" }),
    ];
    const setup = createKeyDownTestSetup({
      referenceMenuState: {
        query: "b",
        textSegmentId: "segment-1",
        rangeStart: 0,
        rangeEnd: 2,
        results,
        isLoading: false,
        error: null,
      },
      referenceMenuItems: results.map((result) => ({
        kind: "file",
        id: `file:${result.id}`,
        result,
      })),
      activeReferenceIndex: 1,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.selectReference).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "file", result: results[1] }),
    );
    expect(setup.onSend).not.toHaveBeenCalled();
  });

  test("prefers subagent selection over file selection when subagent rows are active", () => {
    const subagent: AgentSubagentReference = {
      id: "reviewer",
      name: "reviewer",
      label: "Reviewer",
    };
    const result = buildFileSearchResult({ path: "src/a.ts", name: "a.ts" });
    const setup = createKeyDownTestSetup({
      referenceMenuState: {
        query: "rev",
        textSegmentId: "segment-1",
        rangeStart: 0,
        rangeEnd: 4,
        results: [result],
        isLoading: false,
        error: null,
      },
      referenceMenuItems: [
        {
          kind: "subagent",
          id: `subagent:${subagent.id}`,
          subagent,
        },
        {
          kind: "file",
          id: `file:${result.id}`,
          result,
        },
      ],
      activeReferenceIndex: 0,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.selectReference).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "subagent", subagent }),
    );
    expect(setup.onSend).not.toHaveBeenCalled();
  });

  test("captures enter when the reference menu has no selectable rows", () => {
    const setup = createKeyDownTestSetup({
      referenceMenuState: {
        query: "missing",
        textSegmentId: "segment-1",
        rangeStart: 0,
        rangeEnd: 8,
        results: [],
        isLoading: false,
        error: null,
      },
      referenceMenuItems: [],
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.selectReference).not.toHaveBeenCalled();
    expect(setup.onSend).not.toHaveBeenCalled();
  });

  test("prefers slash-menu selection over send on enter", () => {
    const setup = createKeyDownTestSetup({
      slashMenuState: {
        query: "sum",
        textSegmentId: "segment-1",
        rangeStart: 0,
        rangeEnd: 4,
      },
      filteredSlashCommands: [slashCommand, slashCommandTwo],
      activeSlashIndex: 1,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.selectSlashCommand).toHaveBeenCalledWith(slashCommandTwo);
    expect(setup.onSend).not.toHaveBeenCalled();
  });

  test("inserts a newline from shift-enter using the resolved line-break target", () => {
    const lineBreakTarget = { segmentId: "segment-1", offset: 2 };
    const activeSelection = createActiveSelection({ caretOffset: 2 });
    const setup = createKeyDownTestSetup({
      key: "Enter",
      shiftKey: true,
      activeSelection,
      lineBreakTarget,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.selection.resolveSelectionTargetForLineBreak).toHaveBeenCalledWith(
      expect.any(HTMLDivElement),
      expect.objectContaining({ segments: expect.any(Array) }),
      activeSelection,
    );
    expect(setup.insertNewlineAtSelectionTarget).toHaveBeenCalledWith(lineBreakTarget);
    expect(setup.onSend).not.toHaveBeenCalled();
  });

  test("removes an adjacent file chip when backspace hits the start of the trailing text", () => {
    const file = buildFileSearchResult({ path: "src/main.ts", name: "main.ts" });
    const sourceDraft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("", "segment-1"),
        createFileReferenceSegment(file, "file-1"),
        createTextSegment("", "segment-2"),
      ],
      attachments: [],
    };
    const repairedSelection = createActiveSelection({
      segmentId: "segment-2",
      text: "",
      caretOffset: 0,
    });
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      sourceDraft,
      repairedSelection,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.applyEditResult).toHaveBeenCalledWith(
      expect.objectContaining({ focusTarget: expect.any(Object), draft: expect.any(Object) }),
    );
    expect(setup.closeSlashMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeReferenceMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeSkillMenu).toHaveBeenCalledTimes(1);
  });

  test("removes a newly inserted trailing line break before browser DOM mutation", () => {
    const sourceDraft = createDraft("hello\n", "segment-1");
    const repairedSelection = createActiveSelection({
      segmentId: "segment-1",
      text: "hello\n",
      caretOffset: 6,
    });
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      sourceDraft,
      repairedSelection,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.applyEditResult).toHaveBeenCalledWith({
      draft: {
        segments: [expect.objectContaining({ id: "segment-1", kind: "text", text: "hello" })],
        attachments: [],
      },
      focusTarget: {
        segmentId: "segment-1",
        offset: 5,
      },
    });
    expect(setup.closeSlashMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeReferenceMenu).toHaveBeenCalledTimes(1);
  });

  test("does not remove a trailing line break on command backspace", () => {
    const sourceDraft = createDraft("hello\n", "segment-1");
    const repairedSelection = createActiveSelection({
      segmentId: "segment-1",
      text: "hello\n",
      caretOffset: 6,
    });
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      metaKey: true,
      sourceDraft,
      repairedSelection,
    });

    expect(setup.handled()).toBe(false);
    expect(setup.event.preventDefault).not.toHaveBeenCalled();
    expect(setup.applyEditResult).not.toHaveBeenCalled();
  });

  test("removes selected text before browser DOM mutation", () => {
    const sourceDraft = createDraft("hello\nworld", "segment-1");
    const selectedTextRange = createActiveSelectionRange({
      start: {
        segmentId: "segment-1",
        offset: 6,
      },
      end: {
        segmentId: "segment-1",
        offset: 11,
      },
    });
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      sourceDraft,
      selectedTextRange,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.applyEditResult).toHaveBeenCalledWith({
      draft: {
        segments: [expect.objectContaining({ id: "segment-1", kind: "text", text: "hello\n" })],
        attachments: [],
      },
      focusTarget: {
        segmentId: "segment-1",
        offset: 6,
      },
    });
    expect(setup.closeSlashMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeReferenceMenu).toHaveBeenCalledTimes(1);
  });

  test("removes selected text with delete before browser DOM mutation", () => {
    const sourceDraft = createDraft("hello\nworld", "segment-1");
    const selectedTextRange = createActiveSelectionRange({
      start: {
        segmentId: "segment-1",
        offset: 6,
      },
      end: {
        segmentId: "segment-1",
        offset: 11,
      },
    });
    const setup = createKeyDownTestSetup({
      key: "Delete",
      sourceDraft,
      selectedTextRange,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.applyEditResult).toHaveBeenCalledWith({
      draft: {
        segments: [expect.objectContaining({ id: "segment-1", kind: "text", text: "hello\n" })],
        attachments: [],
      },
      focusTarget: {
        segmentId: "segment-1",
        offset: 6,
      },
    });
  });

  test("removes selected text and file chips before browser DOM mutation", () => {
    const file = buildFileSearchResult({ path: "src/main.ts", name: "main.ts" });
    const sourceDraft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("hello\n", "text-before"),
        createFileReferenceSegment(file, "file-1"),
        createTextSegment("world", "text-after"),
      ],
      attachments: [],
    };
    const selectedTextRange = createActiveSelectionRange({
      start: {
        segmentId: "text-before",
        offset: 6,
      },
      end: {
        segmentId: "text-after",
        offset: 5,
      },
    });
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      sourceDraft,
      selectedTextRange,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.applyEditResult).toHaveBeenCalledWith({
      draft: {
        segments: [expect.objectContaining({ id: "text-before", kind: "text", text: "hello\n" })],
        attachments: [],
      },
      focusTarget: {
        segmentId: "text-before",
        offset: 6,
      },
    });
    expect(setup.closeSlashMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeReferenceMenu).toHaveBeenCalledTimes(1);
  });

  test("removes current line text with command backspace before browser DOM mutation", () => {
    const sourceDraft = createDraft("hello\nworld", "segment-1");
    const repairedSelection = createActiveSelection({
      segmentId: "segment-1",
      text: "hello\nworld",
      caretOffset: 11,
    });
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      metaKey: true,
      sourceDraft,
      repairedSelection,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.applyEditResult).toHaveBeenCalledWith({
      draft: {
        segments: [expect.objectContaining({ id: "segment-1", kind: "text", text: "hello\n" })],
        attachments: [],
      },
      focusTarget: {
        segmentId: "segment-1",
        offset: 6,
      },
    });
    expect(setup.closeSlashMenu).toHaveBeenCalledTimes(1);
    expect(setup.closeReferenceMenu).toHaveBeenCalledTimes(1);
  });

  test("removes file chips on the current line with command backspace", () => {
    const file = buildFileSearchResult({ path: "src/main.ts", name: "main.ts" });
    const sourceDraft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("hello\n", "text-before"),
        createFileReferenceSegment(file, "file-1"),
        createTextSegment("world", "text-after"),
      ],
      attachments: [],
    };
    const repairedSelection = createActiveSelection({
      segmentId: "text-after",
      text: "world",
      caretOffset: 5,
    });
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      metaKey: true,
      sourceDraft,
      repairedSelection,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.applyEditResult).toHaveBeenCalledWith({
      draft: {
        segments: [expect.objectContaining({ id: "text-before", kind: "text", text: "hello\n" })],
        attachments: [],
      },
      focusTarget: {
        segmentId: "text-before",
        offset: 6,
      },
    });
  });

  test("removes slash chips on the current line with command backspace", () => {
    const sourceDraft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("hello\n", "text-before"),
        createSlashCommandSegment(slashCommand, "slash-1"),
        createTextSegment("world", "text-after"),
      ],
      attachments: [],
    };
    const repairedSelection = createActiveSelection({
      segmentId: "text-after",
      text: "world",
      caretOffset: 5,
    });
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      metaKey: true,
      sourceDraft,
      repairedSelection,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.applyEditResult).toHaveBeenCalledWith({
      draft: {
        segments: [expect.objectContaining({ id: "text-before", kind: "text", text: "hello\n" })],
        attachments: [],
      },
      focusTarget: {
        segmentId: "text-before",
        offset: 6,
      },
    });
  });

  test("preserves focus on empty-composer backspace when nothing meaningful remains", () => {
    const sourceDraft = createDraft("", "segment-1");
    const repairedSelection = createActiveSelection({
      segmentId: "segment-1",
      text: "",
      caretOffset: 0,
    });
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      sourceDraft,
      repairedSelection,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.selection.focusTextSegmentWithMemory).toHaveBeenCalledWith(
      "segment-1",
      0,
      sourceDraft,
    );
    expect(setup.applyEditResult).not.toHaveBeenCalled();
  });

  test("clears the composer when backspace hits a full-content selection", () => {
    const setup = createKeyDownTestSetup({
      key: "Backspace",
      isComposerContentFullySelected: true,
    });

    expect(setup.handled()).toBe(true);
    expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
    expect(setup.clearComposerContents).toHaveBeenCalledTimes(1);
    expect(setup.selection.resolveActiveTextSelection).not.toHaveBeenCalled();
  });

  test("applies a recalled draft with caret at the end of its last text segment", () => {
    const file = buildFileSearchResult({ path: "src/app.ts", name: "app.ts" });
    const recalledDraft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("Review ", "text-1"),
        createFileReferenceSegment(file, "file-1"),
        createTextSegment("please", "text-2"),
      ],
      attachments: [],
    };
    const step = mock(
      (input: {
        direction: "older" | "newer";
        draft: AgentChatComposerDraft;
        isCaretOnEdgeLine: () => boolean;
      }) => {
        expect(input.isCaretOnEdgeLine()).toBe(true);
        return { kind: "show" as const, draft: recalledDraft };
      },
    );
    const edgeSpy = spyOn(caretLineModule, "isComposerCaretOnEdgeLine").mockReturnValue(true);
    const sourceDraft = createDraft("", "empty-1");
    const setup = createKeyDownTestSetup({
      key: "ArrowUp",
      sourceDraft,
      promptRecall: { step },
    });

    try {
      expect(setup.handled()).toBe(true);
      expect(edgeSpy).toHaveBeenCalledWith(expect.any(HTMLDivElement), "first");
      expect(step).toHaveBeenCalledWith({
        direction: "older",
        draft: sourceDraft,
        isCaretOnEdgeLine: expect.any(Function),
      });
      expect(setup.event.preventDefault).toHaveBeenCalledTimes(1);
      expect(setup.applyEditResult).toHaveBeenCalledWith({
        draft: recalledDraft,
        focusTarget: { segmentId: "text-2", offset: 6 },
      });
    } finally {
      edgeSpy.mockRestore();
    }
  });

  test("defers caret measurement until promptRecall asks for it and leaves ignored steps to default navigation", () => {
    const stayEdgeSpy = spyOn(caretLineModule, "isComposerCaretOnEdgeLine").mockReturnValue(true);
    try {
      const staySetup = createKeyDownTestSetup({
        key: "ArrowUp",
        promptRecall: { step: mock(() => ({ kind: "stay" as const })) },
      });
      expect(staySetup.handled()).toBe(true);
      expect(stayEdgeSpy).not.toHaveBeenCalled();
      expect(staySetup.event.preventDefault).toHaveBeenCalledTimes(1);
      expect(staySetup.applyEditResult).not.toHaveBeenCalled();
    } finally {
      stayEdgeSpy.mockRestore();
    }

    const ignoredEdgeSpy = spyOn(caretLineModule, "isComposerCaretOnEdgeLine").mockReturnValue(
      false,
    );
    try {
      const ignoredStep = mock(
        (input: {
          direction: "older" | "newer";
          draft: AgentChatComposerDraft;
          isCaretOnEdgeLine: () => boolean;
        }) => {
          expect(input.isCaretOnEdgeLine()).toBe(false);
          return { kind: "ignored" as const };
        },
      );
      const ignoredSetup = createKeyDownTestSetup({
        key: "ArrowDown",
        promptRecall: { step: ignoredStep },
      });
      expect(ignoredSetup.handled()).toBe(false);
      expect(ignoredEdgeSpy).toHaveBeenCalledWith(expect.any(HTMLDivElement), "last");
      expect(ignoredStep).toHaveBeenCalledWith({
        direction: "newer",
        draft: expect.any(Object),
        isCaretOnEdgeLine: expect.any(Function),
      });
      expect(ignoredSetup.event.preventDefault).not.toHaveBeenCalled();
      expect(ignoredSetup.applyEditResult).not.toHaveBeenCalled();
    } finally {
      ignoredEdgeSpy.mockRestore();
    }
  });

  test.each<{ label: string; overrides: KeyDownTestSetupOverrides }>([
    { label: "disabled composer", overrides: { disabled: true } },
    { label: "shift modifier", overrides: { shiftKey: true } },
    { label: "alt modifier", overrides: { altKey: true } },
    { label: "ctrl modifier", overrides: { ctrlKey: true } },
    { label: "meta modifier", overrides: { metaKey: true } },
    { label: "IME composition", overrides: { isComposing: true } },
    {
      label: "open empty slash menu",
      overrides: {
        slashMenuState: { query: "none", textSegmentId: "segment-1", rangeStart: 0, rangeEnd: 5 },
        filteredSlashCommands: [],
      },
    },
    {
      label: "open empty reference menu",
      overrides: {
        referenceMenuState: {
          query: "none",
          textSegmentId: "segment-1",
          rangeStart: 0,
          rangeEnd: 5,
          results: [],
          isLoading: false,
          error: null,
        },
        referenceMenuItems: [],
      },
    },
    {
      label: "open empty skill menu",
      overrides: {
        skillMenuState: { query: "none", textSegmentId: "segment-1", rangeStart: 0, rangeEnd: 5 },
        filteredSkills: [],
      },
    },
  ])("skips prompt recall for $label", ({ overrides }) => {
    const edgeSpy = spyOn(caretLineModule, "isComposerCaretOnEdgeLine").mockReturnValue(true);
    try {
      const step = mock(() => ({ kind: "stay" as const }));
      const setup = createKeyDownTestSetup({
        key: "ArrowUp",
        promptRecall: { step },
        ...overrides,
      });

      expect(setup.handled()).toBe(false);
      expect(step).not.toHaveBeenCalled();
      expect(setup.event.preventDefault).not.toHaveBeenCalled();
    } finally {
      edgeSpy.mockRestore();
    }
  });
});
