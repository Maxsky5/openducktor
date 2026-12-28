import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import {
  type SessionDirectoryEntry,
  GOAL_SLASH_COMMAND,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RepositoryGitProviderContext,
} from "@openducktor/contracts";
import type { AgentFileSearchResult } from "@openducktor/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactElement, type ReactNode, useReducer } from "react";
import { MemoryRouter } from "react-router";
import { resolveRuntimePromptInputSupport } from "@openducktor/frontend-core/sessions/composer/prompt-input/runtime-prompt-input-support";
import { withAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createFileReferenceSegment,
  createSessionMentionSegment,
  createModelMentionSegment,
  createSkillReferenceSegment,
  createSlashCommandSegment,
  createSubagentReferenceSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { AgentChatComposerEditor } from "./agent-chat-composer-editor";
import * as selectionModule from "./agent-chat-composer-selection";
import { buildFileSearchResult, createComposerDraft } from "./agent-chat-test-fixtures";
import { getEditorRoot } from "./agent-chat-composer-test-helpers";
import { useAgentChatLayout } from "./use-agent-chat-layout";
import { QueryProvider } from "@/test-utils/query-provider";
import { SessionChipCardHost } from "./session-chip-card-host";
import {
  sessionDirectoryWorkspaceConnection,
  sessionEntryFixture,
} from "@openducktor/frontend-core/test-support/session-directory-fixtures";
import { SettingsModalContext } from "@/components/features/settings/settings-modal-context";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import type { PullRequestPickerSource } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  createHostRuntimeStatusContextValue,
  createRuntimeCatalogFixture,
  createGitProviderContextFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const spyOnSelectionModule = () => ({
  renderEditableTextContent: spyOn(selectionModule, "renderEditableTextContent"),
  setCaretOffsetWithinElement: spyOn(selectionModule, "setCaretOffsetWithinElement"),
  getCaretOffsetWithinElement: spyOn(
    selectionModule,
    "getCaretOffsetWithinElement",
  ).mockImplementation((element) => selectionModule.readEditableTextContent(element).length),
});
let selectionSpies: ReturnType<typeof spyOnSelectionModule>;

beforeEach(() => {
  selectionSpies = spyOnSelectionModule();
});

const restoreSelection = () => {
  for (const selectionSpy of Object.values(selectionSpies)) selectionSpy.mockRestore();
};

afterEach(restoreSelection);

const COMMANDS = [
  {
    id: "compact",
    trigger: "compact",
    title: "compact",
    description: "Compact the current session",
    hints: ["compact"],
  },
];

const SKILL_REVIEW = {
  id: "/skills/review/SKILL.md",
  name: "review",
  path: "/skills/review/SKILL.md",
  description: "Review code",
};

const SKILL_ANALYZE = {
  id: "/skills/analyze/SKILL.md",
  name: "analyze",
  path: "/skills/analyze/SKILL.md",
  description: "Analyze code",
};

const SKILLS = [SKILL_REVIEW, SKILL_ANALYZE];

const SUBAGENT_REVIEWER = {
  id: "reviewer",
  name: "reviewer",
  label: "Reviewer",
  description: "Review the selected change.",
};

const SUBAGENT_DOCS = {
  id: "docs",
  name: "docs",
  label: "Docs",
  description: "Update documentation.",
};

const SUBAGENTS = [SUBAGENT_REVIEWER, SUBAGENT_DOCS];

const EditorHarness = ({
  slashCommandsError = null,
  supportsFileSearch = true,
  supportsSkillReferences = false,
  supportsSubagentReferences = false,
  skills = [],
  subagents = [],
  searchFiles = async () => [],
  onSend,
  initialDraft = createComposerDraft(""),
  draft: controlledDraft,
  onDraftChange,
  disabled = false,
  onAddFiles,
  onCatalogMenuOpen = () => {},
  connection,
  pullRequestSource = null,
  sessionMentionScope = null,
  children = null,
}: {
  slashCommandsError?: string | null;
  supportsFileSearch?: boolean;
  supportsSkillReferences?: boolean;
  supportsSubagentReferences?: boolean;
  skills?: typeof SKILLS;
  subagents?: typeof SUBAGENTS;
  searchFiles?: (query: string) => Promise<ReturnType<typeof buildFileSearchResult>[]>;
  onSend?: () => void;
  initialDraft?: AgentChatComposerDraft;
  draft?: AgentChatComposerDraft;
  onDraftChange?: (draft: AgentChatComposerDraft) => void;
  disabled?: boolean;
  onAddFiles?: (files: File[]) => void;
  onCatalogMenuOpen?: () => void;
  connection?: ClientConnection;
  pullRequestSource?: PullRequestPickerSource | null;
  sessionMentionScope?: SessionMentionScope | null;
  /** Rendered under the query client of the editor, such as the session card host. */
  children?: ReactNode;
}): ReactElement => {
  const [localDraft, setDraft] = useReducer(
    (_current: AgentChatComposerDraft, next: AgentChatComposerDraft) => next,
    initialDraft,
  );
  const draft = controlledDraft ?? localDraft;
  let handleDraftChange = setDraft;
  if (controlledDraft !== undefined) {
    if (!onDraftChange) {
      throw new Error("Controlled EditorHarness requires onDraftChange.");
    }
    handleDraftChange = onDraftChange;
  }
  const { composerEditorRef: editorRef, resizeComposerEditor } = useAgentChatLayout({
    displayedSessionKey: "editor-session",
  });

  return (
    <QueryProvider {...(connection ? { connection } : {})}>
      <AgentChatComposerEditor
        draft={draft}
        onDraftChange={handleDraftChange}
        placeholder="Type a message"
        disabled={disabled}
        editorRef={editorRef}
        onEditorInput={resizeComposerEditor}
        onSend={onSend ?? (() => {})}
        catalog={{
          supportsSlashCommands: true,
          supportsFileSearch,
          supportsSubagentReferences,
          slashCommands: COMMANDS,
          slashCommandsError,
          isSlashCommandsLoading: false,
          isMcpPromptsLoading: false,
          searchFiles,
          pullRequestSource,
          sessionMentionScope,
          supportsSkillReferences,
          skills,
          skillsError: null,
          isSkillsLoading: false,
          subagents,
          subagentsError: null,
          isSubagentsLoading: false,
          retrySlashCommands: null,
          retrySkills: null,
          retrySubagents: null,
          onCatalogMenuOpen,
        }}
        onAddFiles={onAddFiles ?? (() => {})}
      />
      <output data-testid="draft-state">{JSON.stringify(draft)}</output>
      {children}
    </QueryProvider>
  );
};

const getTextSegments = (container: HTMLElement): HTMLElement[] => {
  return Array.from(container.querySelectorAll("[data-text-segment-id]")).filter(
    (element): element is HTMLElement => element instanceof HTMLElement,
  );
};

const getLastTextSegment = (container: HTMLElement): HTMLElement => {
  const textSegments = getTextSegments(container);
  const editable = textSegments.at(-1);
  if (!(editable instanceof HTMLElement)) {
    throw new Error("Expected editable composer text segment");
  }

  return editable;
};

const requireClosestHTMLElement = (element: Element, selector: string): HTMLElement => {
  const closest = element.closest(selector);
  if (!(closest instanceof HTMLElement)) {
    throw new Error(`Expected an HTMLElement matching ${selector}`);
  }
  return closest;
};

const collapseSelectionOnEditorRoot = (container: HTMLElement): HTMLElement => {
  const editorRoot = getEditorRoot(container);
  const collapsedRange = document.createRange();
  collapsedRange.setStart(editorRoot, 0);
  collapsedRange.collapse(true);
  const selection = globalThis.getSelection?.();
  selection?.removeAllRanges();
  selection?.addRange(collapsedRange);
  return editorRoot;
};

const expectComposerText = async (container: HTMLElement, text: string): Promise<void> => {
  await waitFor(() => {
    const contentRoot = container.querySelector("[data-composer-editor]");
    expect((contentRoot?.textContent ?? "").replace(/\u200B/g, "")).toBe(text);
  });
};

const typeIntoEditor = (container: HTMLElement, value: string): HTMLElement => {
  const editable = getLastTextSegment(container);
  editable.textContent = value;
  const textNode = editable.firstChild;
  if (textNode) {
    const range = document.createRange();
    range.setStart(textNode, value.length);
    range.collapse(true);
    const selection = globalThis.getSelection?.();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  fireEvent.input(editable);
  return getLastTextSegment(container);
};

const typeFileQuery = async (container: HTMLElement, query: string): Promise<HTMLElement> => {
  jest.useFakeTimers();
  try {
    const editable = typeIntoEditor(container, query);
    await act(async () => {
      // Send the file query without advancing the delayed loading indicator.
      jest.advanceTimersByTime(100);
    });
    return editable;
  } finally {
    jest.useRealTimers();
  }
};

const waitForChip = (container: HTMLElement, text: string): Promise<void> =>
  waitFor(() => {
    expect(container.querySelector("[data-chip-segment-id]")?.textContent).toContain(text);
  });

/** Inserts the chip through the menu, because the caret after the insertion is part of the setup. */
const renderWithFileChip = async () => {
  const rendered = render(<EditorHarness searchFiles={async () => [buildFileSearchResult()]} />);
  const editable = await typeFileQuery(rendered.container, "@");
  await screen.findByRole("option", { name: /main.ts/i });
  fireEvent.keyDown(editable, { key: "Enter" });
  await waitForChip(rendered.container, "main.ts");
  return rendered;
};

const renderWithSlashChip = async () => {
  const rendered = render(<EditorHarness />);
  const editable = typeIntoEditor(rendered.container, "/");
  await screen.findByRole("option", { name: /compact the current session/i });
  fireEvent.keyDown(editable, { key: "Enter" });
  await waitForChip(rendered.container, "/compact");
  return rendered;
};

const selectTextSegmentRange = (
  textSegment: HTMLElement,
  startOffset: number,
  endOffset: number,
): void => {
  const textNode = textSegment.firstChild;
  if (!(textNode instanceof Text)) {
    throw new Error("Expected text node in composer text segment");
  }

  const range = document.createRange();
  range.setStart(textNode, startOffset);
  range.setEnd(textNode, endOffset);
  const selection = globalThis.getSelection?.();
  selection?.removeAllRanges();
  selection?.addRange(range);
};

const selectAllComposerContents = (container: HTMLElement): HTMLElement => {
  const editorRoot = getEditorRoot(container);
  fireEvent.keyDown(editorRoot, {
    key: "a",
    metaKey: true,
  });
  return editorRoot;
};

const selectComposerContentRange = (container: HTMLElement): HTMLElement => {
  const editorRoot = getEditorRoot(container);
  const contentRoot = container.querySelector("[data-composer-editor]");
  if (!(contentRoot instanceof HTMLElement)) {
    throw new Error("Expected composer content root");
  }

  const range = document.createRange();
  range.selectNodeContents(contentRoot);
  const selection = globalThis.getSelection?.();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return editorRoot;
};

const selectRangeAcrossTextSegments = (
  container: HTMLElement,
  startOffset: number,
  endOffset: number,
): HTMLElement => {
  const editorRoot = getEditorRoot(container);
  const textSegments = getTextSegments(container);
  const startSegment = textSegments[0];
  const endSegment = textSegments.at(-1);
  if (!(startSegment instanceof HTMLElement) || !(endSegment instanceof HTMLElement)) {
    throw new Error("Expected text segments for range selection");
  }

  const startNode = startSegment.firstChild;
  const endNode = endSegment.firstChild;
  if (!(startNode instanceof Text) || !(endNode instanceof Text)) {
    throw new Error("Expected text nodes for range selection");
  }

  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  const selection = globalThis.getSelection?.();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return editorRoot;
};

const createClipboardData = ({
  plainText = "",
  htmlText = "",
  items = [],
  files = [],
  types = ["text/plain", "text/html"],
}: {
  plainText?: string;
  htmlText?: string;
  items?: Array<{
    kind: string;
    type: string;
    getAsFile: () => File | null;
  }>;
  files?: File[];
  types?: string[];
}) => ({
  items,
  files,
  types,
  getData: (type: string): string => {
    if (type === "text/plain") {
      return plainText;
    }

    if (type === "text/html") {
      return htmlText;
    }

    return "";
  },
});

const createClipboardFileItem = (file: File) => ({
  kind: "file",
  type: file.type,
  getAsFile: () => file,
});

type FileSearchResolution = {
  resolve?: (results: AgentFileSearchResult[]) => void;
};

describe("AgentChatComposerEditor", () => {
  test("shrinks the editor when the parent clears a sent draft", async () => {
    await withAnimationFrameTestDriver(async (driver) => {
      const onDraftChange = () => {};
      const rendered = render(
        <EditorHarness
          draft={createComposerDraft("A long message ready to send.")}
          onDraftChange={onDraftChange}
        />,
      );
      await driver.flushFrames();
      const editor = getEditorRoot(rendered.container);
      // Happy DOM has no layout. Model the expanded editor and its empty content height.
      editor.style.height = "220px";
      editor.style.overflowY = "auto";
      Object.defineProperty(editor, "scrollHeight", { configurable: true, value: 44 });

      rendered.rerender(
        <EditorHarness draft={createComposerDraft("")} onDraftChange={onDraftChange} />,
      );
      await driver.flushFrames();
      expect(editor.style.height).toBe("44px");
      expect(editor.style.overflowY).toBe("hidden");
      rendered.unmount();
    });
  });
  test("exposes the rich editor as a collapsed named combobox", () => {
    render(<EditorHarness />);

    const editor = screen.getByRole("combobox", { name: "Message composer" });

    expect(editor.getAttribute("contenteditable")).toBe("true");
    expect(editor.getAttribute("aria-expanded")).toBe("false");
    expect(editor.getAttribute("aria-autocomplete")).toBe("list");
    expect(editor.getAttribute("aria-controls")).toBeNull();
    expect(editor.getAttribute("aria-activedescendant")).toBeNull();
    expect(editor.getAttribute("aria-multiline")).toBeNull();
  });

  test("owns reference popup state while focus stays on the editor", async () => {
    const pendingSearch: FileSearchResolution = {};
    const searchFiles = mock(
      () =>
        new Promise<AgentFileSearchResult[]>((resolve) => {
          pendingSearch.resolve = resolve;
        }),
    );
    const onSend = mock(() => {});
    const rendered = render(<EditorHarness searchFiles={searchFiles} onSend={onSend} />);
    const editor = screen.getByRole("combobox", { name: "Message composer" });
    editor.focus();

    await typeFileQuery(rendered.container, "@");

    await waitFor(() => {
      expect(editor.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByRole("listbox", { name: "References" })).toBeNull();
    });

    await waitFor(() => {
      expect(pendingSearch.resolve).toBeDefined();
    });

    const finishSearch = pendingSearch.resolve;
    if (!finishSearch) {
      throw new Error("Expected file search to be pending");
    }
    finishSearch([
      buildFileSearchResult({ id: "alpha", path: "src/alpha.ts", name: "alpha.ts" }),
      buildFileSearchResult({ id: "beta", path: "src/beta.ts", name: "beta.ts" }),
    ]);

    await waitFor(() => {
      expect(screen.getByRole("listbox", { name: "References" })).toBeDefined();
    });
    const listbox = screen.getByRole("listbox", { name: "References" });
    const firstOption = screen.getByRole("option", { name: /alpha\.ts/i });
    const secondOption = screen.getByRole("option", { name: /beta\.ts/i });
    expect(editor.getAttribute("aria-expanded")).toBe("true");
    expect(editor.getAttribute("aria-controls")).toBe(listbox.id);
    expect(editor.getAttribute("aria-activedescendant")).toBe(firstOption.id);
    expect(document.activeElement).toBe(editor);

    fireEvent.keyDown(editor, { key: "ArrowDown" });

    await waitFor(() => {
      expect(editor.getAttribute("aria-activedescendant")).toBe(secondOption.id);
      expect(secondOption.getAttribute("aria-selected")).toBe("true");
    });
    expect(document.activeElement).toBe(editor);

    fireEvent.keyDown(editor, { key: "Tab" });

    await waitFor(() => {
      expect(
        rendered.container.querySelector("[data-file-reference-path='src/beta.ts']"),
      ).toBeTruthy();
      expect(editor.getAttribute("aria-expanded")).toBe("false");
      expect(editor.getAttribute("aria-controls")).toBeNull();
      expect(editor.getAttribute("aria-activedescendant")).toBeNull();
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor);
  });

  test("draws session chips with the current title, or as not available", async () => {
    const renamed = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-1" };
    const gone = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-2" };
    const entry = sessionEntryFixture(renamed, "Renamed plan");
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: () => true,
        client: {
          sessionDirectoryList: async () => ({
            entries: [entry],
            nextCursor: null,
            total: 1,
            matches: { "chat:c-1": "chat:c-1" },
          }),
        },
      }),
    });
    const rendered = render(
      <MemoryRouter>
        <EditorHarness
          connection={connection}
          sessionMentionScope={{
            directory: { workspaceId: "ws-1", currentSessionId: null, context: null },
          }}
          initialDraft={{
            segments: [
              createTextSegment("See "),
              createSessionMentionSegment(renamed, "Old plan", "chip-1"),
              createTextSegment(" and "),
              createSessionMentionSegment(gone, "Gone plan", "chip-2"),
              createTextSegment(""),
            ],
            attachments: [],
          }}
        />
      </MemoryRouter>,
    );
    const chipText = () =>
      Array.from(rendered.container.querySelectorAll("[data-session-mention-segment-id]")).map(
        (chip) => chip.textContent,
      );
    await waitFor(() => expect(chipText()).toEqual(["Renamed plan", "Session not available"]));
  });

  const modelOnlyScope = {
    directory: null,
    modelCheckout: { runnerId: TEST_RUNNER_ID, workspaceId: "ws-1", repoPath: "/repo" },
  };
  const opusCatalog = (enabled: boolean) => {
    const model = {
      id: "opus",
      modelId: "opus",
      modelName: "Opus",
      providerId: "anthropic",
      providerName: "Anthropic",
      variants: [],
    };
    return createRuntimeCatalogFixture({
      models: {
        models: enabled ? [model] : [],
        disabledEntries: enabled ? [] : [model],
        defaultModelsByProvider: {},
      },
    });
  };

  test("retrying a model-only query returns focus and keeps the search text", async () => {
    restoreSelection();
    const refresh = mock(async () => {});
    const connection = createTestClientConnection({
      client: { agentRuntimeLoadCatalog: async () => opusCatalog(true) },
    });
    const view = (loaded: boolean) => (
      <HostRuntimeStatusContext
        value={createHostRuntimeStatusContextValue(
          loaded
            ? {}
            : {
                snapshot: null,
                readError: "Reconnect the host.",
                refresh,
              },
        )}
      >
        <MemoryRouter>
          <EditorHarness
            connection={connection}
            supportsFileSearch={false}
            sessionMentionScope={modelOnlyScope}
          />
        </MemoryRouter>
      </HostRuntimeStatusContext>
    );
    const rendered = render(view(false));
    const editor = typeIntoEditor(rendered.container, "Ask @missing");
    const retry = await screen.findByRole("button", { name: "Retry" });
    retry.focus();
    document.getSelection()?.collapse(editor.firstChild, 0);
    fireEvent.click(retry);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(document.getSelection()?.anchorOffset).toBe("Ask @missing".length);
    expect(document.activeElement).toBe(getEditorRoot(rendered.container));
    rendered.rerender(view(true));
    expect(await screen.findByText("No references found.")).toBeDefined();
    expect(editor.textContent).toContain("Ask @missing");
  });

  const modelDraft = (): AgentChatComposerDraft => {
    const target = {
      runtimeKind: "claude",
      runtimeProfileId: "claude",
      modelId: "opus",
      providerId: "anthropic",
    } as const;
    return {
      segments: [
        createTextSegment("Ask "),
        createModelMentionSegment(target, "chip"),
        createTextSegment(" for a review"),
      ],
      attachments: [],
    };
  };

  test("marks an unavailable model and clears the warning in place when it is enabled", async () => {
    let enabled = false;
    const load = mock(async () => opusCatalog(enabled));
    const connection = createTestClientConnection({ client: { agentRuntimeLoadCatalog: load } });
    const { container } = render(
      <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
        <MemoryRouter>
          <EditorHarness
            connection={connection}
            sessionMentionScope={modelOnlyScope}
            initialDraft={modelDraft()}
          />
        </MemoryRouter>
      </HostRuntimeStatusContext>,
    );
    const trailing = getLastTextSegment(container);
    await screen.findByText(/Model unavailable\. Type @/);
    expect(load).toHaveBeenCalledTimes(1);
    const chip = () => container.querySelector('[data-model-mention="chip"]');
    expect(chip()?.textContent).toContain("Unavailable · opus");
    expect(chip()?.querySelector("button")).toBeNull();
    expect(chip()?.getAttribute("aria-label")).toContain("Model unavailable");
    enabled = true;
    await act(async () => {
      await connection.queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() => expect(chip()?.textContent).toBe("Opus"));
    expect(chip()?.getAttribute("data-chip-tooltip")).toBe("opus · Claude · Default · anthropic");
    expect(screen.queryByText(/Model unavailable\. Type @/)).toBeNull();
    expect(getLastTextSegment(container)).toBe(trailing);
    expect(trailing.textContent).toBe(" for a review");
  });

  test("places the caret from the runtime icon and lets the keyboard inspect and remove the mention", () => {
    const onSend = mock(() => {});
    const { container } = render(<EditorHarness initialDraft={modelDraft()} onSend={onSend} />);
    const mention = screen.getByLabelText("opus · Claude · Default · anthropic");
    const icon = mention.querySelector("svg");
    if (!icon) throw new Error("Missing runtime icon");
    mention.getBoundingClientRect = () => new DOMRect(40, 0, 100, 24);
    window.getSelection()?.collapse(getLastTextSegment(container), 0);
    fireEvent.mouseDown(icon, { clientX: 48 });
    expect(window.getSelection()?.anchorNode?.textContent).toBe("Ask ");
    expect(window.getSelection()?.anchorOffset).toBe(4);

    act(() => mention.focus());
    expect(screen.getByRole("tooltip").textContent).toBe("opus · Claude · Default · anthropic");
    fireEvent.keyDown(mention, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(mention, { key: "Escape" });
    expect(document.activeElement).toBe(getEditorRoot(container));
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => mention.focus());
    fireEvent.keyDown(mention, { key: "Delete" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(mention.isConnected).toBe(false);
    const editor = getEditorRoot(container);
    expect(document.activeElement).toBe(editor);
    expect(editor.textContent).toBe("Ask  for a review");
    expect(window.getSelection()?.anchorOffset).toBe(4);
  });

  test("keeps separate gradient IDs for Antigravity side chat chips", async () => {
    const parent = {
      workspaceId: "ws-1",
      kind: "workspace" as const,
      workspaceSessionId: "parent",
    };
    const children = ["a", "b"].map((id) => ({
      ...sessionEntryFixture({ ...parent, workspaceSessionId: id }, "Question " + id),
      sideChat: { id, parent, parentTitle: "Plan" },
      runtimeKind: "antigravity" as const,
    }));
    const connection = createTestClientConnection({
      client: {
        sessionDirectoryList: async () => ({
          entries: children,
          nextCursor: null,
          total: children.length,
          matches: Object.fromEntries(children.map(({ sessionId }) => [sessionId, sessionId])),
        }),
      },
    });
    const rendered = render(
      <MemoryRouter>
        <EditorHarness
          connection={connection}
          sessionMentionScope={{
            directory: { workspaceId: "ws-1", currentSessionId: null, context: null },
          }}
          initialDraft={{
            segments: children.flatMap(({ address, displayName }) => [
              createTextSegment(" "),
              createSessionMentionSegment(address, displayName),
            ]),
            attachments: [],
          }}
        />
      </MemoryRouter>,
    );
    await waitFor(() => {
      const icons = rendered.container.querySelectorAll(
        '[data-session-mention-segment-id] [role="img"]',
      );
      expect(icons.length).toBe(2);
      const gradients = Array.from(icons, (icon) => icon.querySelector("defs [id]")?.id);
      expect(gradients.every(Boolean)).toBe(true);
      expect(new Set(gradients).size).toBe(2);
    });
  });

  test("keeps the editor focused on hover and closes the card when Backspace removes the chip", async () => {
    const address = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-1" };
    const entry: SessionDirectoryEntry = {
      ...sessionEntryFixture(address, "Queue receiver"),
      model: { providerId: "openai", modelId: "gpt-5", variant: "high" },
    };
    const rendered = render(
      <MemoryRouter>
        <EditorHarness
          connection={sessionDirectoryWorkspaceConnection("ws-1", [entry], {
            gitGetCurrentBranch: async () => ({ name: "main", detached: false }),
          })}
          sessionMentionScope={{
            directory: { workspaceId: "ws-1", currentSessionId: null, context: null },
          }}
          initialDraft={{
            segments: [
              createTextSegment("Ask "),
              createSessionMentionSegment(address, "Queue receiver", "chip-1"),
              createTextSegment(""),
            ],
            attachments: [],
          }}
        >
          <SessionChipCardHost />
        </EditorHarness>
      </MemoryRouter>,
    );
    const editor = getEditorRoot(rendered.container);
    editor.focus();
    // The editor draws the chip again once its directory entry loads, with its card attributes.
    await waitFor(() =>
      expect(
        rendered.container.querySelector("[data-session-card-session]")?.getAttribute("aria-label"),
      ).toBe("Open session: Queue receiver"),
    );
    const chip = rendered.container.querySelector("[data-session-card-session]");
    if (!(chip instanceof HTMLElement)) throw new Error("Expected the session chip.");

    fireEvent.pointerOver(chip, { pointerType: "mouse" });
    expect(screen.queryByTestId("session-hover-card")).toBeNull();

    const card = await screen.findByTestId("session-hover-card");
    for (const fact of ["Queue receiver", "gpt-5", "high", "main"])
      expect(card.textContent).toContain(fact);
    expect(document.activeElement).toBe(editor);

    selectionModule.setCaretOffsetWithinElement(getLastTextSegment(rendered.container), 0);
    await act(async () => fireEvent.keyDown(editor, { key: "Backspace" }));
    expect(editor.textContent).toBe("Ask ");
    expect(card.isConnected).toBe(false);
  });

  describe("pull request picker", () => {
    const PULL_REQUEST = {
      number: 42,
      title: "Fix login",
      url: "https://github.com/example/repo/pull/42",
      state: "open" as const,
    };
    const SOURCE = { workspace: { workspaceId: "workspace-1", repoPath: "/repo" } };
    const pullRequestConnection = (
      provider: RepositoryGitProviderContext = createGitProviderContextFixture(),
    ) =>
      createTestClientConnection({
        client: {
          workspaceGetGitProviderContext: async () => provider,
          repoPullRequestsSearch: async () => ({ items: [PULL_REQUEST], recentOnly: false }),
        },
      });
    const readDraftState = (): AgentChatComposerDraft =>
      JSON.parse(screen.getByTestId("draft-state").textContent ?? "{}");

    test("inserts the highlighted pull request as a chip on enter", async () => {
      const onSend = mock(() => {});
      const rendered = render(
        <EditorHarness
          onSend={onSend}
          connection={pullRequestConnection()}
          pullRequestSource={SOURCE}
        />,
      );
      const editor = screen.getByRole("combobox", { name: "Message composer" });
      editor.focus();
      typeIntoEditor(rendered.container, "Look at #");

      await waitFor(() =>
        expect(screen.getByRole("option", { name: /Fix login.*#42 · Open/ })).toBeDefined(),
      );
      fireEvent.keyDown(editor, { key: "Enter" });

      await waitFor(() =>
        expect(rendered.container.querySelector("[data-pull-request-url]")?.textContent).toContain(
          "#42",
        ),
      );
      expect(onSend).not.toHaveBeenCalled();
      expect(readDraftState().segments).toContainEqual(
        expect.objectContaining({
          kind: "pull_request_reference",
          pullRequest: { number: 42, title: "Fix login", url: PULL_REQUEST.url },
        }),
      );
    });

    test("keeps the # text closed after escape while the caret stays in it", async () => {
      const rendered = render(
        <EditorHarness connection={pullRequestConnection()} pullRequestSource={SOURCE} />,
      );
      const editor = screen.getByRole("combobox", { name: "Message composer" });
      editor.focus();
      typeIntoEditor(rendered.container, "#");
      await waitFor(() =>
        expect(screen.getByRole("listbox", { name: "Pull requests" })).toBeDefined(),
      );

      fireEvent.keyDown(editor, { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByRole("listbox", { name: "Pull requests" })).toBeNull(),
      );

      typeIntoEditor(rendered.container, "#4");
      await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
      expect(screen.queryByRole("listbox", { name: "Pull requests" })).toBeNull();
    });

    test("opens the picker again when the focus comes back to the # text", async () => {
      const rendered = render(
        <EditorHarness connection={pullRequestConnection()} pullRequestSource={SOURCE} />,
      );
      const editor = screen.getByRole("combobox", { name: "Message composer" });
      editor.focus();
      typeIntoEditor(rendered.container, "#");
      await waitFor(() =>
        expect(screen.getByRole("listbox", { name: "Pull requests" })).toBeDefined(),
      );

      // Another window or dialog takes the focus, such as Open Settings.
      fireEvent.blur(editor, { relatedTarget: null });
      await waitFor(() =>
        expect(screen.queryByRole("listbox", { name: "Pull requests" })).toBeNull(),
      );

      fireEvent.focus(editor);
      await waitFor(() =>
        expect(screen.getByRole("listbox", { name: "Pull requests" })).toBeDefined(),
      );
    });

    test("sends the # text on enter when the repository has no Git provider", async () => {
      const onSend = mock(() => {});
      const openSettings = mock(() => {});
      const rendered = render(
        <SettingsModalContext.Provider value={{ openSettings }}>
          <EditorHarness
            onSend={onSend}
            connection={pullRequestConnection(null)}
            pullRequestSource={SOURCE}
          />
        </SettingsModalContext.Provider>,
      );
      const editor = screen.getByRole("combobox", { name: "Message composer" });
      editor.focus();
      typeIntoEditor(rendered.container, "#42");
      await waitFor(() =>
        expect(
          screen.getByText("Set up a Git provider in Settings to reference pull requests"),
        ).toBeDefined(),
      );

      // Tab moves the focus to the action, and the picker stays open.
      const openSettingsButton = screen.getByRole("button", { name: "Open Settings" });
      act(() => openSettingsButton.focus());
      expect(document.activeElement).toBe(openSettingsButton);
      expect(screen.getByRole("button", { name: "Open Settings" })).toBe(openSettingsButton);
      fireEvent.click(openSettingsButton);
      expect(openSettings).toHaveBeenCalledWith({
        deepLink: { kind: "repository-git", workspaceId: "workspace-1" },
      });

      act(() => editor.focus());
      fireEvent.keyDown(editor, { key: "Enter" });
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(rendered.container.querySelector("[data-pull-request-url]")).toBeNull();
    });
  });

  test("owns slash popup state through escape and enter selection", async () => {
    const onSend = mock(() => {});
    const rendered = render(<EditorHarness onSend={onSend} />);
    const editor = screen.getByRole("combobox", { name: "Message composer" });
    editor.focus();

    typeIntoEditor(rendered.container, "/");

    await waitFor(() => {
      expect(screen.getByRole("listbox", { name: "Slash commands" })).toBeDefined();
    });
    const initialListbox = screen.getByRole("listbox", { name: "Slash commands" });
    const initialOption = screen.getByRole("option", { name: /compact the current session/i });
    expect(editor.getAttribute("aria-controls")).toBe(initialListbox.id);
    expect(editor.getAttribute("aria-activedescendant")).toBe(initialOption.id);
    expect(document.activeElement).toBe(editor);

    fireEvent.keyDown(editor, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("listbox", { name: "Slash commands" })).toBeNull();
      expect(editor.getAttribute("aria-expanded")).toBe("false");
      expect(editor.getAttribute("aria-controls")).toBeNull();
      expect(editor.getAttribute("aria-activedescendant")).toBeNull();
    });

    typeIntoEditor(rendered.container, "/c");
    await waitFor(() => {
      expect(screen.getByRole("listbox", { name: "Slash commands" })).toBeDefined();
    });
    fireEvent.keyDown(editor, { key: "Enter" });

    await waitFor(() => {
      expect(rendered.container.querySelector("[data-chip-segment-id]")?.textContent).toContain(
        "/compact",
      );
      expect(editor.getAttribute("aria-expanded")).toBe("false");
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor);
  });

  test("selects an OpenCode skill through arrow navigation and Tab before sending", async () => {
    const onSend = mock(() => {});
    const support = resolveRuntimePromptInputSupport({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      runtimeKind: "opencode",
    });
    const rendered = render(
      <EditorHarness
        supportsSkillReferences={support.supportsSkillReferences}
        skills={SKILLS}
        onSend={onSend}
      />,
    );
    const editor = screen.getByRole("combobox", { name: "Message composer" });
    editor.focus();

    typeIntoEditor(rendered.container, "$");

    await waitFor(() => {
      expect(screen.getByRole("listbox", { name: "Skills" })).toBeDefined();
    });
    const listbox = screen.getByRole("listbox", { name: "Skills" });
    const firstOption = screen.getByRole("option", { name: /analyze/i });
    const secondOption = screen.getByRole("option", { name: /review/i });
    expect(editor.getAttribute("aria-controls")).toBe(listbox.id);
    expect(editor.getAttribute("aria-activedescendant")).toBe(firstOption.id);

    fireEvent.keyDown(editor, { key: "ArrowDown" });
    fireEvent.keyUp(editor, { key: "ArrowDown" });

    await waitFor(() => {
      expect(editor.getAttribute("aria-activedescendant")).toBe(secondOption.id);
      expect(secondOption.getAttribute("aria-selected")).toBe("true");
    });
    fireEvent.keyDown(editor, { key: "Tab" });

    await waitFor(() => {
      expect(rendered.container.querySelector("[data-skill-reference-name='review']")).toBeTruthy();
      expect(editor.getAttribute("aria-expanded")).toBe("false");
      expect(editor.getAttribute("aria-controls")).toBeNull();
      expect(editor.getAttribute("aria-activedescendant")).toBeNull();
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  test("shows the slash-command error state after typing a slash trigger", async () => {
    const rendered = render(<EditorHarness slashCommandsError="Slash commands unavailable." />);

    typeIntoEditor(rendered.container, "/");

    await waitFor(() => {
      expect(screen.getByText("Slash commands unavailable.")).toBeDefined();
    });
  });

  test("shows an empty state when slash filtering has no matches", async () => {
    const rendered = render(<EditorHarness />);

    typeIntoEditor(rendered.container, "/missing");

    await waitFor(() => {
      expect(screen.getByText("No slash commands found.")).toBeDefined();
    });
  });

  test("refreshes the catalog when a catalog menu opens", async () => {
    const onCatalogMenuOpen = mock(() => {});
    const rendered = render(
      <EditorHarness
        supportsSkillReferences={true}
        skills={SKILLS}
        onCatalogMenuOpen={onCatalogMenuOpen}
      />,
    );

    expect(onCatalogMenuOpen).not.toHaveBeenCalled();

    typeIntoEditor(rendered.container, "$");

    await waitFor(() => {
      expect(onCatalogMenuOpen).toHaveBeenCalledTimes(1);
    });
  });

  test("shows skill menu entries alphabetically with the ScrollText icon", async () => {
    const rendered = render(
      <EditorHarness supportsSkillReferences={true} skills={[SKILL_REVIEW, SKILL_ANALYZE]} />,
    );

    typeIntoEditor(rendered.container, "$");

    await waitFor(() => {
      expect(screen.getByText("$analyze")).toBeDefined();
    });
    const skillButtons = screen
      .getAllByRole("option")
      .filter((button) => button.textContent?.startsWith("$"));
    expect(
      skillButtons.map((button) => button.querySelector(".text-foreground")?.textContent),
    ).toEqual(["$analyze", "$review"]);
    expect(skillButtons[0]?.querySelector(".lucide-scroll-text") ?? null).not.toBeNull();
  });

  test("shows the skill menu when the editable sentinel precedes the dollar trigger", async () => {
    const rendered = render(<EditorHarness supportsSkillReferences={true} skills={SKILLS} />);

    const editable = getLastTextSegment(rendered.container);
    editable.textContent = "\u200B$";
    const textNode = editable.firstChild;
    if (!(textNode instanceof Text)) {
      throw new Error("Expected text node in composer text segment");
    }
    const range = document.createRange();
    range.setStart(textNode, 2);
    range.collapse(true);
    const selection = globalThis.getSelection?.();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent.input(editable);

    await waitFor(() => {
      expect(screen.getByText("review")).toBeDefined();
    });
  });

  test("closes the skill menu when inserting a newline", async () => {
    const rendered = render(<EditorHarness supportsSkillReferences={true} skills={SKILLS} />);

    const editable = typeIntoEditor(rendered.container, "$");

    await screen.findByRole("option", { name: /\$review/i });

    fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });

    await waitFor(() => {
      expect(screen.queryByRole("option", { name: /\$review/i })).toBeNull();
    });
  });

  test("closes the skill menu when pasting plain text", async () => {
    const rendered = render(<EditorHarness supportsSkillReferences={true} skills={SKILLS} />);

    typeIntoEditor(rendered.container, "$");

    await screen.findByRole("option", { name: /\$review/i });

    fireEvent.paste(getEditorRoot(rendered.container), {
      clipboardData: createClipboardData({
        plainText: "pasted",
      }),
    });

    await waitFor(() => {
      expect(screen.queryByRole("option", { name: /\$review/i })).toBeNull();
    });
  });

  test("selects a slash command from pointer down without submitting the message", async () => {
    const onSend = mock(() => {});
    const rendered = render(<EditorHarness onSend={onSend} />);

    typeIntoEditor(rendered.container, "/");

    const commandButton = await screen.findByRole("option", {
      name: /compact the current session/i,
    });

    fireEvent.pointerDown(commandButton);

    await waitFor(() => {
      expect(rendered.container.querySelector("[data-chip-segment-id]")?.textContent).toContain(
        "/compact",
      );
    });
    expect(onSend).not.toHaveBeenCalled();
  });

  test("keeps slash autocomplete open through the keyup after typing slash", async () => {
    const rendered = render(<EditorHarness />);

    const editable = typeIntoEditor(rendered.container, "/");
    fireEvent.keyUp(editable, { key: "/" });

    await waitFor(() => {
      expect(screen.getByRole("option", { name: /compact the current session/i })).toBeDefined();
    });
  });

  test("preserves plain text typing order across rerenders", async () => {
    const rendered = render(<EditorHarness />);

    typeIntoEditor(rendered.container, "a");
    typeIntoEditor(rendered.container, "ab");
    typeIntoEditor(rendered.container, "abc");

    await waitFor(() => {
      const editable = rendered.container.querySelector("[data-text-segment-id]");
      expect(editable?.textContent).toBe("abc");
    });
  });

  test("keeps text that replaces a select-all of the empty editor", async () => {
    const rendered = render(<EditorHarness />);
    const editorRoot = getEditorRoot(rendered.container);

    // A select-all from outside the key handler, then typing, replaces every child of the editor.
    editorRoot.replaceChildren(document.createTextNode("hello"));
    fireEvent.input(editorRoot);

    await waitFor(() => {
      expect(screen.getByTestId("draft-state").textContent).toContain('"text":"hello"');
    });
  });

  test("edits the latest draft supplied by a parent rerender", async () => {
    const onDraftChange = mock((_draft: AgentChatComposerDraft) => {});
    const rendered = render(
      <EditorHarness draft={createComposerDraft("before")} onDraftChange={onDraftChange} />,
    );

    rendered.rerender(
      <EditorHarness draft={createComposerDraft("after")} onDraftChange={onDraftChange} />,
    );
    await expectComposerText(rendered.container, "after");

    const editable = getLastTextSegment(rendered.container);
    selectTextSegmentRange(editable, 5, 5);
    fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });

    expect(onDraftChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        segments: [expect.objectContaining({ text: "after\n" })],
      }),
    );
  });

  test("composes sequential local edits before the parent commits", async () => {
    const onDraftChange = mock((_draft: AgentChatComposerDraft) => {});
    const rendered = render(
      <EditorHarness draft={createComposerDraft("hello")} onDraftChange={onDraftChange} />,
    );
    await expectComposerText(rendered.container, "hello");

    const editable = getLastTextSegment(rendered.container);
    selectTextSegmentRange(editable, 5, 5);
    fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });

    expect(onDraftChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        segments: [expect.objectContaining({ text: "hello\n\n" })],
      }),
    );
  });

  test("does not rebuild composer markup for unchanged draft segments", async () => {
    const initialDraft: AgentChatComposerDraft = {
      segments: [createTextSegment("hello", "text-1")],
      attachments: [],
    };
    const rendered = render(<EditorHarness initialDraft={initialDraft} />);

    await expectComposerText(rendered.container, "hello");
    selectionSpies.renderEditableTextContent.mockClear();

    rendered.rerender(
      <EditorHarness
        slashCommandsError="Slash commands unavailable."
        initialDraft={initialDraft}
      />,
    );

    expect(selectionSpies.renderEditableTextContent).not.toHaveBeenCalled();
    expect(rendered.container.querySelector("[data-composer-editor]")?.textContent).toBe("hello");
  });

  test("does not build replacement markup when typed text syncs in place", async () => {
    const rendered = render(<EditorHarness />);

    selectionSpies.renderEditableTextContent.mockClear();
    typeIntoEditor(rendered.container, "hello");

    await expectComposerText(rendered.container, "hello");
    expect(selectionSpies.renderEditableTextContent).not.toHaveBeenCalled();
  });

  test("pastes website content as raw text", async () => {
    const rendered = render(<EditorHarness />);

    typeIntoEditor(rendered.container, "hello ");

    fireEvent.paste(getEditorRoot(rendered.container), {
      clipboardData: createClipboardData({
        plainText: "bold words",
        htmlText: '<strong>bold</strong><span style="color:red"> words</span>',
      }),
    });

    await expectComposerText(rendered.container, "hello bold words");

    const contentRoot = rendered.container.querySelector("[data-composer-editor]");
    expect(contentRoot?.querySelector("strong")).toBeNull();
    expect(screen.getByTestId("draft-state").textContent).toContain("hello bold words");
  });

  test("attaches each pasted image once and preserves the selected draft text", async () => {
    const onAddFiles = mock(() => {});
    const first = new File(["image-1"], "one.png", { type: "image/png", lastModified: 1 });
    const second = new File(["image-2"], "two.jpg", { type: "image/jpeg" });
    const duplicate = new File(["image-1"], "one.png", { type: "image/png", lastModified: 2 });
    const rendered = render(
      <EditorHarness initialDraft={createComposerDraft("keep this")} onAddFiles={onAddFiles} />,
    );

    const editorRoot = selectComposerContentRange(rendered.container);
    fireEvent.paste(editorRoot, {
      clipboardData: createClipboardData({
        plainText: "should not appear",
        htmlText: "<strong>should not appear</strong>",
        items: [createClipboardFileItem(first), createClipboardFileItem(second)],
        files: [duplicate],
        types: ["Files", "text/plain", "text/html"],
      }),
    });

    expect(onAddFiles).toHaveBeenCalledTimes(1);
    expect(onAddFiles).toHaveBeenCalledWith([first, second]);
    await expectComposerText(rendered.container, "keep this");
    const draft = screen.getByTestId("draft-state").textContent;
    expect(draft).toContain("keep this");
    expect(draft).not.toContain("should not appear");
  });

  test("falls back to clipboard files when clipboard items omit pasted images", async () => {
    const onAddFiles = mock(() => {});
    const image = new File(["image"], "fallback.png", { type: "image/png" });
    const rendered = render(<EditorHarness onAddFiles={onAddFiles} />);

    fireEvent.paste(getEditorRoot(rendered.container), {
      clipboardData: createClipboardData({
        items: [],
        files: [image],
        types: ["Files"],
      }),
    });

    await waitFor(() => {
      expect(onAddFiles).toHaveBeenCalledWith([image]);
    });
  });

  test("replaces a full composer selection with pasted plain text", async () => {
    const rendered = render(<EditorHarness />);

    typeIntoEditor(rendered.container, "existing content");
    const editorRoot = selectComposerContentRange(rendered.container);

    fireEvent.paste(editorRoot, {
      clipboardData: createClipboardData({
        plainText: "line one\nline two",
        htmlText: "<div>line one</div><div>line two</div>",
      }),
    });

    await expectComposerText(rendered.container, "line one\nline two");
    expect(screen.getByTestId("draft-state").textContent).toContain("line one\\nline two");
  });

  test("ignores unsupported file-only clipboard payloads without clearing the composer", async () => {
    const onAddFiles = mock(() => {});
    const rendered = render(<EditorHarness onAddFiles={onAddFiles} />);

    typeIntoEditor(rendered.container, "keep this");
    selectComposerContentRange(rendered.container);
    const pdf = new File(["pdf"], "brief.pdf", { type: "application/pdf" });

    fireEvent.paste(getEditorRoot(rendered.container), {
      clipboardData: createClipboardData({
        items: [createClipboardFileItem(pdf)],
        types: ["Files"],
      }),
    });

    await expectComposerText(rendered.container, "keep this");
    expect(screen.getByTestId("draft-state").textContent).toContain("keep this");
    expect(onAddFiles).not.toHaveBeenCalled();
  });

  test("blocks html-only paste payloads without mutating the composer draft", async () => {
    const rendered = render(<EditorHarness initialDraft={createComposerDraft("keep this")} />);

    const editorRoot = getEditorRoot(rendered.container);
    const pasteEvent = new Event("paste", {
      bubbles: true,
      cancelable: true,
    });

    Object.defineProperty(pasteEvent, "clipboardData", {
      value: createClipboardData({
        htmlText: "<strong>should not appear</strong>",
        types: ["text/html"],
      }),
    });

    fireEvent(editorRoot, pasteEvent);

    expect(pasteEvent.defaultPrevented).toBe(true);
    await expectComposerText(rendered.container, "keep this");
    expect(screen.getByTestId("draft-state").textContent).toContain("keep this");
    expect(screen.getByTestId("draft-state").textContent).not.toContain("should not appear");
  });

  test("ignores paste while the composer is disabled", async () => {
    const onAddFiles = mock(() => {});
    const rendered = render(
      <EditorHarness
        initialDraft={createComposerDraft("keep this")}
        disabled
        onAddFiles={onAddFiles}
      />,
    );

    const editorRoot = rendered.container.querySelector('[aria-disabled="true"]');
    if (!(editorRoot instanceof HTMLElement)) {
      throw new Error("Expected disabled composer root");
    }

    fireEvent.paste(editorRoot, {
      clipboardData: createClipboardData({
        plainText: "should not apply",
        htmlText: "<strong>should not apply</strong>",
        items: [
          createClipboardFileItem(new File(["image"], "disabled.png", { type: "image/png" })),
        ],
        types: ["Files", "text/plain", "text/html"],
      }),
    });

    await expectComposerText(rendered.container, "keep this");
    expect(screen.getByTestId("draft-state").textContent).toContain("keep this");
    expect(onAddFiles).not.toHaveBeenCalled();
  });

  test("replaces selections spanning a file chip with normalized plain text", async () => {
    const rendered = render(
      <EditorHarness
        initialDraft={{
          segments: [
            createTextSegment("before ", "text-before"),
            createFileReferenceSegment(buildFileSearchResult(), "file-chip"),
            createTextSegment(" after", "text-after"),
          ],
          attachments: [],
        }}
      />,
    );

    const editorRoot = selectRangeAcrossTextSegments(rendered.container, 3, 3);

    fireEvent.paste(editorRoot, {
      clipboardData: createClipboardData({
        plainText: "X",
        htmlText: "<em>X</em>",
      }),
    });

    await expectComposerText(rendered.container, "befXter");
    expect(rendered.container.querySelector("[data-chip-segment-id]")).toBeNull();
    expect(screen.getByTestId("draft-state").textContent).toContain("befXter");
  });

  test("repairs shell-level paste selection so the inserted text stays at the remembered caret", async () => {
    const rendered = render(<EditorHarness />);

    const editable = typeIntoEditor(rendered.container, "hello");
    fireEvent.keyUp(editable, { key: "o" });

    const editorRoot = collapseSelectionOnEditorRoot(rendered.container);
    fireEvent.paste(editorRoot, {
      clipboardData: createClipboardData({
        plainText: "!",
        htmlText: "<strong>!</strong>",
      }),
    });

    await expectComposerText(rendered.container, "hello!");
    expect(screen.getByTestId("draft-state").textContent).toContain("hello!");
    expect(selectionSpies.setCaretOffsetWithinElement).toHaveBeenCalledWith(editable, 5);
  });

  test("selects the full composer content with the select-all shortcut", () => {
    const originalGetSelection = globalThis.getSelection;
    const selection = document.getSelection();
    if (!selection) {
      throw new Error("Expected the test document to provide a Selection.");
    }
    selection.removeAllRanges();
    globalThis.getSelection = () => selection;

    try {
      const rendered = render(<EditorHarness />);
      typeIntoEditor(rendered.container, "hello");
      fireEvent.keyDown(getEditorRoot(rendered.container), {
        key: "a",
        metaKey: true,
      });

      expect(selection.rangeCount).toBe(1);
      const selectedRange = selection.getRangeAt(0);
      expect(selectedRange.toString()).toContain("hello");
    } finally {
      globalThis.getSelection = originalGetSelection;
    }
  });

  test("does not open slash autocomplete when slash is typed after normal text", async () => {
    const rendered = render(<EditorHarness />);

    const editable = typeIntoEditor(rendered.container, "hello /");
    fireEvent.keyUp(editable, { key: "/" });

    await waitFor(() => {
      expect(screen.queryByRole("option", { name: /compact the current session/i })).toBeNull();
    });
  });

  test("shows the file-search error state after typing an @ trigger", async () => {
    const searchFiles = mock(async () => {
      throw new Error("File search unavailable.");
    });
    const rendered = render(<EditorHarness searchFiles={searchFiles} />);

    await typeFileQuery(rendered.container, "@");

    await waitFor(() => {
      expect(screen.getByText("File search unavailable.")).toBeDefined();
    });
  });

  test("shows a file-search empty state when no matches are returned", async () => {
    const searchFiles = mock(async () => []);
    const rendered = render(<EditorHarness searchFiles={searchFiles} />);

    await typeFileQuery(rendered.container, "@missing");

    await waitFor(() => {
      expect(screen.getByText("No files found.")).toBeDefined();
    });
  });

  test("keeps previous file-search results visible while the next query loads", async () => {
    const pendingSecondSearch: FileSearchResolution = {};
    const searchFiles = mock((query: string) => {
      if (query === "a") {
        return Promise.resolve([buildFileSearchResult({ path: "src/alpha.ts", name: "alpha.ts" })]);
      }
      if (query === "ab") {
        return new Promise<AgentFileSearchResult[]>((resolve) => {
          pendingSecondSearch.resolve = resolve;
        });
      }
      return Promise.resolve([]);
    });
    const rendered = render(<EditorHarness searchFiles={searchFiles} />);

    await typeFileQuery(rendered.container, "@a");
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /alpha.ts/i })).toBeDefined();
    });

    await typeFileQuery(rendered.container, "@ab");

    expect(screen.getByRole("option", { name: /alpha.ts/i })).toBeDefined();
    expect(screen.queryByText("Searching files...")).toBeNull();

    await waitFor(() => {
      expect(pendingSecondSearch.resolve).toBeDefined();
    });
    const finishSecondSearch = pendingSecondSearch.resolve;
    if (!finishSecondSearch) {
      throw new Error("Expected second file search to be pending");
    }
    finishSecondSearch([buildFileSearchResult({ path: "src/ab.ts", name: "ab.ts" })]);

    await waitFor(() => {
      expect(screen.getByRole("option", { name: /ab.ts/i })).toBeDefined();
    });
  });

  test("selects a file reference without submitting the message", async () => {
    const onSend = mock(() => {});
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const rendered = render(<EditorHarness searchFiles={searchFiles} onSend={onSend} />);

    const editable = await typeFileQuery(rendered.container, "check @");
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /main.ts/i })).toBeDefined();
    });
    fireEvent.keyDown(editable, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByText("main.ts")).toBeDefined();
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(searchFiles).toHaveBeenCalledWith("");
  });

  test("selects a file reference from pointer down without submitting the message", async () => {
    const onSend = mock(() => {});
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const rendered = render(<EditorHarness searchFiles={searchFiles} onSend={onSend} />);

    await typeFileQuery(rendered.container, "check @");

    const fileButton = await screen.findByRole("option", { name: /main.ts/i });
    fireEvent.pointerDown(fileButton);

    await waitFor(() => {
      expect(rendered.container.querySelector("[data-chip-segment-id]")?.textContent).toContain(
        "main.ts",
      );
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(searchFiles).toHaveBeenCalledWith("");
  });

  test("shows subagents in the @ menu alongside files", async () => {
    const rendered = render(
      <EditorHarness
        supportsSubagentReferences={true}
        subagents={SUBAGENTS}
        searchFiles={async () => [buildFileSearchResult()]}
      />,
    );

    await typeFileQuery(rendered.container, "@rev");

    await waitFor(() => {
      expect(screen.getByRole("option", { name: /@reviewer/i })).toBeDefined();
      expect(screen.getByRole("option", { name: /main.ts/i })).toBeDefined();
    });
  });

  test("selects a subagent reference without submitting the message", async () => {
    const onSend = mock(() => {});
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const rendered = render(
      <EditorHarness
        supportsSubagentReferences={true}
        subagents={[SUBAGENT_REVIEWER]}
        searchFiles={searchFiles}
        onSend={onSend}
      />,
    );

    const editable = typeIntoEditor(rendered.container, "ask @rev");
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /@reviewer/i })).toBeDefined();
    });
    fireEvent.keyDown(editable, { key: "Enter" });

    await waitFor(() => {
      const chip = rendered.container.querySelector("[data-chip-segment-id]");
      expect(chip?.textContent).toContain("reviewer");
      expect(chip?.getAttribute("data-subagent-reference-name")).toBe("reviewer");
    });
    expect(screen.getByTestId("draft-state").textContent).toContain('"kind":"subagent_reference"');
    expect(onSend).not.toHaveBeenCalled();
    expect(searchFiles).not.toHaveBeenCalled();
  });

  test("shows subagents without searching files when only subagent references are supported", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const rendered = render(
      <EditorHarness
        supportsFileSearch={false}
        supportsSubagentReferences={true}
        subagents={[SUBAGENT_REVIEWER]}
        searchFiles={searchFiles}
      />,
    );

    await typeFileQuery(rendered.container, "@rev");

    await waitFor(() => {
      expect(screen.getByRole("option", { name: /@reviewer/i })).toBeDefined();
    });
    expect(searchFiles).not.toHaveBeenCalled();
  });

  test("keeps leading text editable before reference chips", async () => {
    const file = buildFileSearchResult({ path: "src/main.ts", name: "main.ts" });
    const scenarios = [
      {
        name: "file",
        segment: createFileReferenceSegment(file, "file-chip"),
        visibleText: "main.ts",
      },
      {
        name: "skill",
        segment: createSkillReferenceSegment(SKILL_REVIEW, "skill-chip"),
        visibleText: "review",
      },
      {
        name: "subagent",
        segment: createSubagentReferenceSegment(SUBAGENT_REVIEWER, "subagent-chip"),
        visibleText: "reviewer",
      },
    ];

    for (const scenario of scenarios) {
      const leadingSegmentId = `${scenario.name}-leading-text`;
      const rendered = render(
        <EditorHarness
          initialDraft={{
            segments: [
              createTextSegment("", leadingSegmentId),
              scenario.segment,
              createTextSegment("", `${scenario.name}-trailing-text`),
            ],
            attachments: [],
          }}
        />,
      );

      const leadingEditable = rendered.container.querySelector(
        `[data-text-segment-id="${leadingSegmentId}"]`,
      );
      if (!(leadingEditable instanceof HTMLElement)) {
        throw new Error("Expected leading editable text segment before chip");
      }
      expect(leadingEditable.textContent).toBe("\u200B");

      leadingEditable.textContent = `before ${scenario.name} `;
      const textNode = leadingEditable.firstChild;
      if (textNode) {
        const range = document.createRange();
        range.setStart(textNode, leadingEditable.textContent.length);
        range.collapse(true);
        const selection = globalThis.getSelection?.();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      fireEvent.input(requireClosestHTMLElement(leadingEditable, '[contenteditable="true"]'));

      await waitFor(() => {
        const composerRoot = rendered.container.querySelector("[data-composer-editor]");
        expect(composerRoot?.textContent).toContain(`before ${scenario.name} `);
        expect(composerRoot?.textContent).toContain(scenario.visibleText);
      });
      if (scenario.name === "file") {
        await expectComposerText(rendered.container, "before file main.ts");
      }
      if (scenario.name === "skill") {
        await expectComposerText(rendered.container, "before skill review");
        expect(rendered.container.querySelector(".lucide-scroll-text")).not.toBeNull();
      }

      rendered.unmount();
    }
  });

  test("keeps text before a leading slash command blocked", () => {
    const compactCommand = COMMANDS[0];
    if (!compactCommand) {
      throw new Error("Expected compact slash command fixture");
    }

    const rendered = render(
      <EditorHarness
        initialDraft={{
          segments: [
            createTextSegment("", "leading-text"),
            createSlashCommandSegment(compactCommand, "slash-chip"),
            createTextSegment("", "trailing-text"),
          ],
          attachments: [],
        }}
      />,
    );

    const leadingEditable = rendered.container.querySelector(
      '[data-text-segment-id="leading-text"]',
    );
    expect(leadingEditable?.textContent).toBe("");
  });

  test("shows the full file path in a hover tooltip for composer file chips", async () => {
    const rendered = render(<EditorHarness searchFiles={async () => [buildFileSearchResult()]} />);

    const editable = await typeFileQuery(rendered.container, "check @");
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /main.ts/i })).toBeDefined();
    });
    fireEvent.keyDown(editable, { key: "Enter" });

    await waitFor(() => {
      const chip = rendered.container.querySelector("[data-chip-segment-id]");
      expect(chip?.textContent).toContain("main.ts");
      expect(chip?.getAttribute("data-file-reference-path")).toBe("src/main.ts");
    });

    const chip = rendered.container.querySelector("[data-chip-segment-id]");
    if (!(chip instanceof HTMLElement)) {
      throw new Error("Expected composer file chip");
    }

    fireEvent.mouseOver(chip);

    await waitFor(() => {
      expect(screen.getByText("src/main.ts")).toBeDefined();
    });

    fireEvent.mouseOut(chip, { relatedTarget: getEditorRoot(rendered.container) });

    await waitFor(() => {
      expect(screen.queryByText("src/main.ts")).toBeNull();
    });
  });

  test("does not open file autocomplete when the runtime does not support file search", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const rendered = render(<EditorHarness supportsFileSearch={false} searchFiles={searchFiles} />);

    await typeFileQuery(rendered.container, "@");

    await waitFor(() => {
      expect(screen.queryByText("main.ts")).toBeNull();
    });
    expect(searchFiles).not.toHaveBeenCalled();
  });

  test("keeps focus when backspace is pressed on an empty composer", () => {
    const rendered = render(<EditorHarness />);

    const editable = typeIntoEditor(rendered.container, "");
    fireEvent.focus(editable);
    fireEvent.keyDown(editable, { key: "Backspace" });

    expect(selectionSpies.setCaretOffsetWithinElement).toHaveBeenCalledWith(editable, 0);
  });

  test("restores the placeholder after clearing a full composer selection with backspace", async () => {
    const rendered = render(<EditorHarness />);

    typeIntoEditor(rendered.container, "hello");
    expect(screen.queryByText("Type a message")).toBeNull();

    selectAllComposerContents(rendered.container);
    const editorRoot = selectComposerContentRange(rendered.container);
    fireEvent.keyDown(editorRoot, { key: "Backspace" });

    await waitFor(() => {
      expect(screen.getByText("Type a message")).toBeDefined();
      expect(rendered.container.querySelector("[data-composer-editor]")?.textContent).toBe(
        "\u200B",
      );
    });
  });

  test("preserves staged attachments when clearing a full composer selection", async () => {
    const observedDrafts: AgentChatComposerDraft[] = [];
    const initialDraft: AgentChatComposerDraft = {
      segments: createComposerDraft("hello").segments,
      attachments: [
        createComposerAttachment(
          {
            name: "screenshot.png",
            kind: "image",
            mime: "image/png",
            path: "/tmp/screenshot.png",
          },
          "attachment-1",
        ),
      ],
    };
    const rendered = render(
      <EditorHarness draft={initialDraft} onDraftChange={(draft) => observedDrafts.push(draft)} />,
    );

    selectAllComposerContents(rendered.container);
    const editorRoot = selectComposerContentRange(rendered.container);
    fireEvent.keyDown(editorRoot, { key: "Backspace" });

    await waitFor(() => {
      const updatedDraft = observedDrafts.at(-1);
      if (!updatedDraft) {
        throw new Error("Expected the editor to emit an updated draft.");
      }
      expect(updatedDraft.attachments).toEqual([
        expect.objectContaining({ id: "attachment-1", name: "screenshot.png" }),
      ]);
      expect(updatedDraft.segments).toEqual([expect.objectContaining({ kind: "text", text: "" })]);
    });
  });

  test("stays operable after clearing a full selection and remounting another session", async () => {
    const rendered = render(
      <EditorHarness key="session-a" initialDraft={createComposerDraft("hello")} />,
    );

    selectAllComposerContents(rendered.container);
    const editorRoot = selectComposerContentRange(rendered.container);
    fireEvent.keyDown(editorRoot, { key: "Backspace" });

    await waitFor(() => {
      expect(screen.getByText("Type a message")).toBeDefined();
    });

    expect(() => {
      rendered.rerender(
        <EditorHarness key="session-b" initialDraft={createComposerDraft("next")} />,
      );
    }).not.toThrow();

    typeIntoEditor(rendered.container, "next session");

    await waitFor(() => {
      expect(screen.queryByText("Type a message")).toBeNull();
      expect(rendered.container.querySelector("[data-composer-editor]")?.textContent).toBe(
        "next session",
      );
    });
  });

  test("falls back to the last known caret offset when shift-enter keydown loses selection", async () => {
    const rendered = render(<EditorHarness />);

    const editable = typeIntoEditor(rendered.container, "hello");
    selectionSpies.getCaretOffsetWithinElement
      .mockImplementationOnce(() => 5)
      .mockImplementationOnce(() => null);

    fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });

    await expectComposerText(rendered.container, "hello\n");
  });

  test("repairs the first shift-enter when selection is collapsed on the editor root", async () => {
    const rendered = render(<EditorHarness initialDraft={createComposerDraft("hello")} />);

    const editorRoot = collapseSelectionOnEditorRoot(rendered.container);
    fireEvent.keyDown(editorRoot, { key: "Enter", shiftKey: true });

    await expectComposerText(rendered.container, "hello\n");
  });

  test("anchors the trailing blank line after shift-enter with normal line geometry", async () => {
    const rendered = render(<EditorHarness />);

    const editable = typeIntoEditor(rendered.container, "hello");
    fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });

    await waitFor(() => {
      const textSegment = getLastTextSegment(rendered.container);
      expect(textSegment.textContent).toBe("hello\n\u200B");
      expect(textSegment.className).toContain("after:inline-block");
      expect(textSegment.className).toContain("after:h-6");
      expect(textSegment.className).toContain("after:w-px");
    });
  });

  test("removes a shift-enter trailing blank line with one backspace", async () => {
    const rendered = render(<EditorHarness />);

    const editable = typeIntoEditor(rendered.container, "hello");
    fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });

    await expectComposerText(rendered.container, "hello\n");
    const textSegment = getLastTextSegment(rendered.container);
    selectionModule.setCaretOffsetWithinElement(textSegment, 6);
    fireEvent.keyDown(getEditorRoot(rendered.container), { key: "Backspace" });

    await expectComposerText(rendered.container, "hello");
    expect(getLastTextSegment(rendered.container).className).not.toContain("after:w-px");
  });

  test("removes current line text with command backspace without adding an extra row", async () => {
    const rendered = render(<EditorHarness />);

    const editable = typeIntoEditor(rendered.container, "hello");
    fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });
    await expectComposerText(rendered.container, "hello\n");

    typeIntoEditor(rendered.container, "hello\nworld");
    fireEvent.keyDown(getEditorRoot(rendered.container), { key: "Backspace", metaKey: true });

    await expectComposerText(rendered.container, "hello\n");
    const textSegment = getLastTextSegment(rendered.container);
    expect(textSegment.textContent).toBe("hello\n\u200B");
    expect(textSegment.className).toContain("after:w-px");
  });

  test("removes selected current-line text without adding an extra row", async () => {
    const rendered = render(<EditorHarness />);

    const editable = typeIntoEditor(rendered.container, "hello");
    fireEvent.keyDown(editable, { key: "Enter", shiftKey: true });
    await expectComposerText(rendered.container, "hello\n");

    const textSegment = typeIntoEditor(rendered.container, "hello\nworld");
    selectTextSegmentRange(textSegment, 6, 11);
    fireEvent.keyDown(getEditorRoot(rendered.container), { key: "Backspace" });

    await expectComposerText(rendered.container, "hello\n");
    const updatedTextSegment = getLastTextSegment(rendered.container);
    expect(updatedTextSegment.textContent).toBe("hello\n\u200B");
    expect(updatedTextSegment.className).toContain("after:w-px");
  });

  test("renders empty trailing text segments as inline blocks for caret placement after slash chips", async () => {
    const rendered = await renderWithSlashChip();

    await waitFor(() => {
      expect(rendered.container.querySelector("[data-chip-segment-id]")).toBeTruthy();
      const editables = Array.from(rendered.container.querySelectorAll("[data-text-segment-id]"));
      expect(editables).toHaveLength(2);
      const trailingEditable = editables.at(-1);
      expect(trailingEditable?.className).toContain("inline-block");
      expect(trailingEditable?.className).toContain("min-w-[1px]");
      expect(trailingEditable?.textContent).toBe("");
    });
  });

  test("keeps the goal chip and the caret in place while text after it changes", async () => {
    const rendered = render(
      <EditorHarness
        initialDraft={{
          segments: [
            createTextSegment(""),
            createSlashCommandSegment({ ...GOAL_SLASH_COMMAND, hints: [] }),
            createTextSegment(" ship"),
          ],
        }}
      />,
    );
    await expectComposerText(rendered.container, "Goal ship");
    const chip = rendered.container.querySelector("[data-chip-segment-id]");
    expect(chip?.textContent).toBe("Goal");

    selectionSpies.renderEditableTextContent.mockClear();
    typeIntoEditor(rendered.container, " ship it");

    await expectComposerText(rendered.container, "Goal ship it");
    // A rebuilt editor moves the visible caret to the line start.
    expect(rendered.container.querySelector("[data-chip-segment-id]")).toBe(chip);
    expect(selectionSpies.renderEditableTextContent).not.toHaveBeenCalled();
  });

  test("does not replace the trailing text segment after typing after a slash chip", async () => {
    const rendered = await renderWithSlashChip();

    const originalTrailingEditable = getLastTextSegment(rendered.container);
    typeIntoEditor(rendered.container, " after");

    await waitFor(() => {
      const updatedTrailingEditable = getLastTextSegment(rendered.container);
      expect(updatedTrailingEditable).toBe(originalTrailingEditable);
      expect(updatedTrailingEditable?.textContent).toBe(" after");
    });
  });

  test("does not refocus the caret on printable keyup after a slash chip when selection is transiently on the root", async () => {
    const rendered = await renderWithSlashChip();

    typeIntoEditor(rendered.container, "a");

    selectionSpies.setCaretOffsetWithinElement.mockClear();
    const editorRoot = collapseSelectionOnEditorRoot(rendered.container);

    fireEvent.keyUp(editorRoot, { key: "a" });

    expect(selectionSpies.setCaretOffsetWithinElement).not.toHaveBeenCalled();
    expect(screen.queryByRole("option", { name: /compact the current session/i })).toBeNull();
  });

  test("keeps an empty caret position after a file chip when the browser adds a placeholder", async () => {
    const rendered = await renderWithFileChip();

    const textSegments = getTextSegments(rendered.container);
    expect(textSegments).toHaveLength(2);
    const trailingEditable = getLastTextSegment(rendered.container);
    expect(trailingEditable.className).toContain("inline-block");
    expect(trailingEditable.className).toContain("min-w-[1px]");
    expect(trailingEditable.textContent).toBe("");
    trailingEditable.append(document.createElement("br"));
    fireEvent.input(getEditorRoot(rendered.container));

    await waitFor(() => {
      const updatedTrailingEditable = getLastTextSegment(rendered.container);
      expect(updatedTrailingEditable.textContent).toBe("");
      expect(updatedTrailingEditable.childNodes).toHaveLength(0);
      expect(updatedTrailingEditable.className).toContain("inline-block");
    });
  });

  test("keeps shift-enter newlines after file chips in normal inline flow", async () => {
    const rendered = await renderWithFileChip();

    const trailingEditable = getLastTextSegment(rendered.container);

    fireEvent.keyDown(trailingEditable, { key: "Enter", shiftKey: true });

    await waitFor(() => {
      const updatedTrailingEditable = getLastTextSegment(rendered.container);
      expect(updatedTrailingEditable.textContent).toBe("\n\u200B");
      const classNames = updatedTrailingEditable.className.split(/\s+/);
      expect(classNames).toContain("inline");
      expect(classNames).not.toContain("inline-block");
      expect(classNames).not.toContain("min-w-[1px]");
      expect(classNames).toContain("after:w-px");
    });
  });

  test("removes a shift-enter trailing blank line after file chips with one backspace", async () => {
    const rendered = await renderWithFileChip();

    const trailingEditable = getLastTextSegment(rendered.container);

    fireEvent.keyDown(trailingEditable, { key: "Enter", shiftKey: true });
    await waitFor(() => {
      const updatedTrailingEditable = getLastTextSegment(rendered.container);
      expect(updatedTrailingEditable.textContent).toBe("\n\u200B");
    });

    const lineBreakEditable = getLastTextSegment(rendered.container);
    selectionModule.setCaretOffsetWithinElement(lineBreakEditable, 1);
    fireEvent.keyDown(getEditorRoot(rendered.container), { key: "Backspace" });

    await waitFor(() => {
      const updatedTrailingEditable = getLastTextSegment(rendered.container);
      expect(updatedTrailingEditable.textContent).toBe("");
      expect(updatedTrailingEditable.className).toContain("inline-block");
      expect(updatedTrailingEditable.className).not.toContain("after:w-px");
    });
  });

  test("removes current line text after file chips with command backspace without adding an extra row", async () => {
    const rendered = await renderWithFileChip();

    typeIntoEditor(rendered.container, "\nworld");
    fireEvent.keyDown(getEditorRoot(rendered.container), { key: "Backspace", metaKey: true });

    await waitFor(() => {
      const updatedTrailingEditable = getLastTextSegment(rendered.container);
      expect(updatedTrailingEditable.textContent).toBe("\n\u200B");
      expect(updatedTrailingEditable.className).toContain("after:w-px");
    });
  });

  test("removes a current line containing a file reference with command backspace", async () => {
    const file = buildFileSearchResult({ path: "src/main.ts", name: "main.ts" });
    const rendered = render(
      <EditorHarness
        initialDraft={{
          segments: [
            createTextSegment("hello\n", "text-before"),
            createFileReferenceSegment(file, "file-chip"),
            createTextSegment("world", "text-after"),
          ],
          attachments: [],
        }}
      />,
    );

    const trailingEditable = rendered.container.querySelectorAll("[data-text-segment-id]")[1];
    if (!(trailingEditable instanceof HTMLElement)) {
      throw new Error("Expected trailing editable text segment");
    }
    selectionModule.setCaretOffsetWithinElement(trailingEditable, 5);
    fireEvent.keyDown(getEditorRoot(rendered.container), { key: "Backspace", metaKey: true });

    await expectComposerText(rendered.container, "hello\n");
    expect(rendered.container.querySelector("[data-chip-segment-id]")).toBeNull();
    const textSegment = getLastTextSegment(rendered.container);
    expect(textSegment.textContent).toBe("hello\n\u200B");
    expect(textSegment.className).toContain("after:w-px");
  });

  test("removes selected current-line text after file chips without adding an extra row", async () => {
    const rendered = await renderWithFileChip();

    const trailingEditable = typeIntoEditor(rendered.container, "\nworld");
    selectTextSegmentRange(trailingEditable, 1, 6);
    fireEvent.keyDown(getEditorRoot(rendered.container), { key: "Backspace" });

    await waitFor(() => {
      const updatedTrailingEditable = getLastTextSegment(rendered.container);
      expect(updatedTrailingEditable.textContent).toBe("\n\u200B");
      expect(updatedTrailingEditable.className).toContain("after:w-px");
    });
  });

  test("removes a selected line containing a file reference without adding an extra row", async () => {
    const file = buildFileSearchResult({ path: "src/main.ts", name: "main.ts" });
    const rendered = render(
      <EditorHarness
        initialDraft={{
          segments: [
            createTextSegment("hello\n", "text-before"),
            createFileReferenceSegment(file, "file-chip"),
            createTextSegment("world", "text-after"),
          ],
          attachments: [],
        }}
      />,
    );

    const editorRoot = selectRangeAcrossTextSegments(rendered.container, 6, 5);
    fireEvent.keyDown(editorRoot, { key: "Backspace" });

    await expectComposerText(rendered.container, "hello\n");
    expect(rendered.container.querySelector("[data-chip-segment-id]")).toBeNull();
    const textSegment = getLastTextSegment(rendered.container);
    expect(textSegment.textContent).toBe("hello\n\u200B");
    expect(textSegment.className).toContain("after:w-px");
  });

  test("switches the trailing text segment back to inline after typing after a file chip", async () => {
    const rendered = await renderWithFileChip();

    await waitFor(() => {
      const editables = Array.from(rendered.container.querySelectorAll("[data-text-segment-id]"));
      expect(editables).toHaveLength(2);
      expect(editables.at(-1)?.className).toContain("inline-block");
    });

    typeIntoEditor(rendered.container, " after");

    await waitFor(() => {
      const updatedTrailingEditable = getLastTextSegment(rendered.container);
      expect(updatedTrailingEditable.className).toContain("inline");
      expect(updatedTrailingEditable.className).not.toContain("inline-block");
      expect(updatedTrailingEditable.className).not.toContain("min-w-[1px]");
    });
  });

  test("preserves the trailing text segment id after typing after a file chip", async () => {
    const rendered = render(<EditorHarness searchFiles={async () => [buildFileSearchResult()]} />);

    const editable = await typeFileQuery(rendered.container, "check @");
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /main.ts/i })).toBeDefined();
    });
    fireEvent.keyDown(editable, { key: "Enter" });

    await waitFor(() => {
      expect(rendered.container.querySelector("[data-chip-segment-id]")?.textContent).toContain(
        "main.ts",
      );
    });

    const originalTrailingEditable =
      rendered.container.querySelectorAll("[data-text-segment-id]")[1];
    if (!(originalTrailingEditable instanceof HTMLElement)) {
      throw new Error("Expected trailing editable text segment");
    }

    const trailingSegmentId = originalTrailingEditable.dataset.textSegmentId;
    typeIntoEditor(rendered.container, " ");

    await waitFor(() => {
      const updatedTrailingEditable =
        rendered.container.querySelectorAll("[data-text-segment-id]")[1];
      if (!(updatedTrailingEditable instanceof HTMLElement)) {
        throw new Error("Expected the trailing file-chip text segment");
      }
      expect(updatedTrailingEditable.dataset.textSegmentId).toBe(trailingSegmentId);
      expect(updatedTrailingEditable.textContent).toBe(" ");
    });
  });

  test("repairs root-collapsed selection after a file chip so continued typing stays trailing", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const rendered = render(<EditorHarness searchFiles={searchFiles} />);

    await typeFileQuery(rendered.container, "check @");
    const fileButton = await screen.findByRole("option", { name: /main.ts/i });
    fireEvent.pointerDown(fileButton);

    await waitFor(() => {
      expect(rendered.container.querySelector("[data-chip-segment-id]")?.textContent).toContain(
        "main.ts",
      );
    });

    typeIntoEditor(rendered.container, "x");
    collapseSelectionOnEditorRoot(rendered.container);
    typeIntoEditor(rendered.container, "x then @AuthContext");

    await waitFor(() => {
      const composerRoot = rendered.container.querySelector("[data-composer-editor]");
      expect(composerRoot?.textContent).toContain("check ");
      expect(composerRoot?.textContent).toContain("main.ts");
      expect(composerRoot?.textContent).toContain("x then @AuthContext");
    });

    await waitFor(() => {
      expect(within(rendered.container).getByRole("option", { name: /main.ts/i })).toBeDefined();
    });
  });
});
