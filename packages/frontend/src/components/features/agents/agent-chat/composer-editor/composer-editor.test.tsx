import { describe, expect, mock, test } from "bun:test";
import {
  formatSessionLink,
  GOAL_SLASH_COMMAND,
  type RepositoryGitProviderContext,
  type SessionDirectoryEntry,
} from "@openducktor/contracts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createFileReferenceSegment,
  createModelMentionSegment,
  createSessionMentionSegment,
  createSkillReferenceSegment,
  createSlashCommandSegment,
  createSubagentReferenceSegment,
  createTerminalExcerptSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  sessionDirectoryWorkspaceConnection,
  sessionEntryFixture,
} from "@openducktor/frontend-core/test-support/session-directory-fixtures";
import {
  createGitProviderContextFixture,
  createHostRuntimeStatusContextValue,
  createRuntimeCatalogFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Activity, type ComponentProps, createRef, type ReactNode, useState } from "react";
import { MemoryRouter } from "react-router";
import { SettingsModalContext } from "@/components/features/settings/settings-modal-context";
import { QueryProvider } from "@/test-utils/query-provider";
import { buildComposerCatalog } from "../agent-chat-composer-test-helpers";
import {
  editorOf,
  getEditorRoot,
  textBeforeCaret,
  typeIntoComposer,
} from "./composer-editor.test-support";
import { buildFileSearchResult, createComposerDraft } from "../agent-chat-test-fixtures";
import { SessionChipCardHost } from "../session-chip-card-host";
import { ComposerEditor } from "./composer-editor";
import type { ComposerEditorHandle } from "./composer-editor.types";

const COMPACT = {
  id: "compact",
  trigger: "compact",
  title: "compact",
  description: "Compact the current session",
  hints: [],
};
const MAIN_FILE = buildFileSearchResult();

type HarnessOptions = Omit<Partial<ComponentProps<typeof ComposerEditor>>, "catalog"> & {
  catalog?: Parameters<typeof buildComposerCatalog>[0];
  connection?: ClientConnection;
  /** Rendered under the query client of the editor, such as the session card host. */
  children?: ReactNode;
};

const draftOf = (...segments: AgentChatComposerDraft["segments"]): AgentChatComposerDraft => ({
  segments,
  attachments: [],
});
const draftText = ({ segments }: AgentChatComposerDraft): string =>
  segments
    .map((segment) => (segment.kind === "text" ? segment.text : `[${segment.kind}]`))
    .join("");

/** Renders an editor whose parent keeps its draft, as the composer does. */
const renderEditor = ({
  catalog: catalogOverrides,
  connection,
  children,
  draft: initialDraft = createComposerDraft(""),
  ...props
}: HarnessOptions = {}) => {
  const catalog = buildComposerCatalog({
    slashCommands: { slashCommands: [COMPACT] },
    searchFiles: async () => [MAIN_FILE],
    ...catalogOverrides,
  });
  const shown = { draft: initialDraft, change: (_draft: AgentChatComposerDraft): void => {} };
  const handle = createRef<ComposerEditorHandle>();
  const onSubmit = mock(() => {});
  const onAddFiles = mock((_files: File[]) => {});
  function Harness(next: HarnessOptions) {
    const [draft, setDraft] = useState(initialDraft);
    const current = next.draft ?? draft;
    shown.draft = current;
    shown.change = setDraft;
    return (
      <ComposerEditor
        ref={handle}
        draftKey="draft-1"
        placeholder="Type a message"
        disabled={false}
        onSubmit={onSubmit}
        onAddFiles={onAddFiles}
        {...props}
        {...next}
        catalog={catalog}
        draft={current}
        onDraftChange={(changed) => {
          next.onDraftChange?.(changed);
          setDraft(changed);
        }}
      />
    );
  }
  const element = (next: HarnessOptions) => (
    <MemoryRouter>
      <QueryProvider {...(connection && { connection })}>
        <Harness {...next} />
        {children}
      </QueryProvider>
    </MemoryRouter>
  );
  const view = render(element({}));
  return {
    container: view.container,
    editor: screen.getByRole("combobox", { name: "Message composer" }),
    onSubmit,
    onAddFiles,
    handle: () => {
      if (!handle.current) throw new Error("Expected the handle of the editor.");
      return handle.current;
    },
    text: () => draftText(shown.draft),
    draft: () => shown.draft,
    /** Changes the draft from outside the editor, as a message that returns does. */
    change: (draft: AgentChatComposerDraft) => act(() => shown.change(draft)),
    type: (text: string) => typeIntoComposer(view.container, text),
    // ProseMirror reads the code of Backspace.
    press: (key: string, init: KeyboardEventInit = {}) =>
      fireEvent.keyDown(getEditorRoot(view.container), {
        key,
        keyCode: key === "Backspace" ? 8 : 0,
        ...init,
      }),
    selectAll: () => act(() => void editorOf(view.container).commands.selectAll()),
    undo: () => act(() => void editorOf(view.container).commands.undo()),
    redo: () => act(() => void editorOf(view.container).commands.redo()),
    rerender: (next: HarnessOptions) => view.rerender(element(next)),
    unmount: view.unmount,
  };
};

const paste = (
  editor: HTMLElement,
  {
    text = "",
    html = "",
    files = [],
    items = files,
  }: { text?: string; html?: string; files?: File[]; items?: File[] },
): boolean => {
  const clipboardData = {
    files,
    items: items.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
    types: [...(text ? ["text/plain"] : []), ...(html ? ["text/html"] : [])],
    getData: (type: string) => ({ "text/plain": text, "text/html": html })[type] ?? "",
  };
  return fireEvent.paste(editor, { clipboardData });
};

describe("ComposerEditor", () => {
  test("is a collapsed combobox that tells its open menu and active row", async () => {
    const view = renderEditor();
    const { editor } = view;
    expect(editor.getAttribute("contenteditable")).toBe("true");
    expect(editor.getAttribute("aria-expanded")).toBe("false");
    expect(editor.getAttribute("aria-autocomplete")).toBe("list");
    expect(editor.getAttribute("aria-controls")).toBeNull();

    view.type("/");
    const listbox = screen.getByRole("listbox", { name: "Slash commands" });
    expect(editor.getAttribute("aria-expanded")).toBe("true");
    expect(editor.getAttribute("aria-controls")).toBe(listbox.id);
    expect(editor.getAttribute("aria-activedescendant")).toBe(screen.getByRole("option").id);
    expect(document.activeElement).toBe(editor);

    view.press("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(editor.getAttribute("aria-expanded")).toBe("false");
    expect(editor.getAttribute("aria-activedescendant")).toBeNull();
    view.type("/c");
    expect(screen.getByRole("listbox", { name: "Slash commands" })).toBeDefined();
  });

  test("Escape closes the menu also after a dialog canceled the key, and else goes to the parent", () => {
    const onEscape = mock((_isCanceled: boolean) => {});
    const cancel = (event: KeyboardEvent): void => event.preventDefault();
    const view = renderEditor();
    view.container.addEventListener("keydown", (event) => onEscape(event.defaultPrevented));
    const pressEscape = () => view.press("Escape", { keyCode: 27 });
    pressEscape();
    expect(onEscape.mock.calls).toEqual([[false]]);
    view.type("/");
    document.addEventListener("keydown", cancel, { capture: true });
    try {
      pressEscape();
    } finally {
      document.removeEventListener("keydown", cancel, { capture: true });
    }
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("Enter submits, and the steer shortcut submits with the other key", () => {
    const view = renderEditor();
    view.type("hello");
    view.press("Enter");
    view.press("Enter", { ctrlKey: true });
    view.press("Enter", { ctrlKey: true, repeat: true });
    expect(view.onSubmit.mock.calls.map(([key]: unknown[]) => key)).toEqual([
      "primary",
      "alternate",
    ]);
    expect(view.text()).toBe("hello");
    view.press("Enter", { shiftKey: true });
    expect(view.text()).toBe("hello\n");
  });

  test("a form field takes Enter as a line break", () => {
    const view = renderEditor({ onSubmit: null });
    view.type("one");
    view.press("Enter");
    view.press("Enter");
    expect(view.text()).toBe("one\n\n");
  });

  test.each([
    { where: "a message", props: {}, init: { shiftKey: true } },
    { where: "a form field", props: { onSubmit: null }, init: {} },
  ])("a line break in $where replaces a full selection as one undo step", ({ props, init }) => {
    const view = renderEditor({
      ...props,
      draft: draftOf(createTextSegment("see "), createFileReferenceSegment(MAIN_FILE)),
    });
    view.selectAll();
    view.press("Enter", init);
    expect(view.text()).toBe("\n");
    view.undo();
    expect(view.text()).toBe("see [file_reference]");
    view.redo();
    expect(view.text()).toBe("\n");
  });

  test("a message that returns before an open menu keeps its row, and the pick replaces only its text", async () => {
    const other = buildFileSearchResult({ id: "other", name: "other.ts", path: "src/other.ts" });
    const view = renderEditor({ catalog: { searchFiles: async () => [MAIN_FILE, other] } });
    view.type("@app");
    await screen.findAllByRole("option");
    view.press("ArrowDown");
    view.change(createComposerDraft("failed\n\n@app"));
    view.press("Enter");
    expect(view.draft().segments).toContainEqual(
      expect.objectContaining({ kind: "file_reference", file: other }),
    );
    expect(view.text()).toBe("failed\n\n[file_reference]");
    view.undo();
    expect(view.text()).toBe("failed\n\n@app");
  });

  test("a draft that changes outside the editor closes a menu without its text, and opens none", async () => {
    const view = renderEditor();
    view.type("@app");
    await screen.findByRole("option");
    view.change(createComposerDraft("other"));
    expect(screen.queryByRole("listbox")).toBeNull();
    view.change(createComposerDraft("other @app"));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test.each([
    ["/", "[slash_command]", "Enter"],
    ["see @", "see [file_reference]", "Tab"],
  ])(
    "a menu row of %s goes in with the keyboard, and undo brings the typed text back",
    async (typed, after, key) => {
      const view = renderEditor();
      view.type(typed);
      await screen.findByRole("option");
      view.press(key);
      expect(view.text()).toBe(after);
      expect(view.onSubmit).not.toHaveBeenCalled();
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(document.activeElement).toBe(view.editor);
      view.undo();
      expect(view.text()).toBe(typed);
    },
  );

  test("the pointer picks the row that the user presses", () => {
    const skill = (name: string) => ({ id: name, name, path: `/skills/${name}` });
    const view = renderEditor({
      catalog: {
        support: { supportsSkillReferences: true },
        skills: { skills: [skill("review"), skill("analyze")] },
      },
    });
    view.type("use $");
    fireEvent.pointerDown(screen.getByRole("option", { name: /\$review/ }));
    expect(view.draft().segments).toContainEqual(
      expect.objectContaining({ kind: "skill_mention", skill: skill("review") }),
    );
  });

  test("shows each kind of chip with the chip of the transcript", () => {
    const view = renderEditor({
      draft: draftOf(
        createSlashCommandSegment(GOAL_SLASH_COMMAND),
        createSlashCommandSegment(COMPACT),
        createFileReferenceSegment(MAIN_FILE),
        createSkillReferenceSegment({ id: "s", name: "review", path: "/s" }),
        createSubagentReferenceSegment({ id: "r", name: "reviewer" }),
        createTerminalExcerptSegment({
          terminalName: "vitest",
          firstRow: 1,
          lastRow: 2,
          text: "a",
        }),
      ),
    });
    const chips = [...view.editor.querySelectorAll("[data-composer-chip]")];
    expect(chips.map(({ textContent }) => textContent)).toEqual([
      "Goal",
      "/compact",
      "main.ts",
      "review",
      "reviewer",
      "vitestlines 1-2",
    ]);
  });

  test("keeps the files of the draft while the text changes", () => {
    const attachment = createComposerAttachment({ name: "a.png", kind: "image" }, "a");
    const view = renderEditor({
      draft: { segments: [createTextSegment("text")], attachments: [attachment] },
    });
    view.selectAll();
    view.press("Backspace");
    expect(view.draft()).toMatchObject({ attachments: [attachment] });
    expect(view.text()).toBe("");
  });

  test("starts a new undo history for another draft, and keeps it while its view hides", () => {
    const drafts = {
      a: draftOf(createTextSegment("draft of a")),
      b: draftOf(createTextSegment("draft of b")),
    };
    const changes = mock((_draft: AgentChatComposerDraft) => {});
    const catalog = buildComposerCatalog();
    const element = (draftKey: "a" | "b", mode: "visible" | "hidden" = "visible") => (
      <QueryProvider>
        <Activity mode={mode}>
          <ComposerEditor
            draftKey={draftKey}
            draft={drafts[draftKey]}
            onDraftChange={(draft) => {
              drafts[draftKey] = draft;
              changes(draft);
            }}
            onSubmit={() => {}}
            onAddFiles={() => {}}
            catalog={catalog}
            placeholder=""
            disabled={false}
          />
        </Activity>
      </QueryProvider>
    );
    const view = render(element("a"));
    const undo = () => act(() => void editorOf(view.container).commands.undo());
    const text = () => getEditorRoot(view.container).textContent;
    typeIntoComposer(view.container, "changed in a");
    view.rerender(element("a", "hidden"));
    view.rerender(element("a"));
    expect(text()).toBe("changed in a");
    undo();
    expect(text()).toBe("draft of a");

    typeIntoComposer(view.container, "changed in a");
    changes.mockClear();
    view.rerender(element("b"));
    undo();
    expect(text()).toBe("draft of b");
    expect(changes).not.toHaveBeenCalled();
  });

  test("a field with a smaller font keeps the line height of the editor", () => {
    const { editor } = renderEditor({ field: { className: "min-h-32 text-sm" } });
    expect([...editor.classList]).toEqual(
      expect.arrayContaining(["min-h-32", "text-sm", "leading-6"]),
    );
  });

  test("an older draft that the parent renders late does not replace newer text", () => {
    const seen: AgentChatComposerDraft[] = [];
    const view = renderEditor({ onDraftChange: (draft) => seen.push(draft) });
    view.type("one");
    view.type("one two");
    view.rerender({ draft: seen[0]! });
    expect(view.editor.textContent).toBe("one two");
  });

  test("the handle inserts a terminal excerpt at the caret as one undo step", () => {
    const view = renderEditor({ draft: createComposerDraft("before after") });
    act(() => void editorOf(view.container).commands.setTextSelection(8));
    const excerpt = { terminalName: "Shell", firstRow: 1, lastRow: 1, text: "err" };
    act(() => expect(view.handle().insert(excerpt)).toBe(true));
    expect(view.text()).toBe("before [terminal_excerpt] after");
    view.undo();
    expect(view.text()).toBe("before after");
    view.rerender({ disabled: true });
    act(() => expect(view.handle().insert(excerpt)).toBe(false));
  });
});

describe("paste", () => {
  test("replaces the selection, also over a chip, with plain text as one undo step", () => {
    const view = renderEditor({
      draft: draftOf(
        createTextSegment("before "),
        createFileReferenceSegment(MAIN_FILE),
        createTextSegment(" after"),
      ),
    });
    view.type(" after");
    view.selectAll();
    expect(paste(view.editor, { text: "one\n\ntwo", html: "<b>one</b>" })).toBe(false);
    expect(view.text()).toBe("one\n\ntwo");
    expect(view.editor.querySelector("b")).toBeNull();
    view.undo();
    expect(view.text()).toBe("before [file_reference] after");
  });

  test("attaches each pasted image once, and leaves the selected text alone", () => {
    const view = renderEditor({ draft: createComposerDraft("keep this") });
    view.selectAll();
    const first = new File(["1"], "one.png", { type: "image/png" });
    const second = new File(["2"], "two.jpg", { type: "image/jpeg" });
    paste(view.editor, { text: "no", files: [first], items: [first, second] });
    paste(view.editor, { files: [second], items: [] });
    expect(view.onAddFiles.mock.calls).toEqual([[[first, second]], [[second]]]);
    expect(view.text()).toBe("keep this");
  });

  test("ignores other files, text without a plain form, and a paste in a disabled editor", () => {
    const view = renderEditor({ draft: createComposerDraft("keep this") });
    view.selectAll();
    paste(view.editor, { files: [new File(["pdf"], "a.pdf", { type: "application/pdf" })] });
    expect(paste(view.editor, { html: "<b>no</b>" })).toBe(false);
    view.rerender({ disabled: true });
    paste(view.editor, { text: "no" });
    expect(view.text()).toBe("keep this");
    expect(view.onAddFiles).not.toHaveBeenCalled();
  });

  const SESSION = { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-1" } as const;
  const linkEditor = () =>
    renderEditor({
      connection: sessionDirectoryWorkspaceConnection("ws-1", [
        sessionEntryFixture(SESSION, "Login decision"),
      ]),
      catalog: {
        sessionMentionScope: {
          directory: { workspaceId: "ws-1", currentSessionId: null, context: null },
        },
      },
    });

  test("turns a pasted session link into a chip after the host confirms it", async () => {
    const view = linkEditor();
    view.type("see ");
    const link = formatSessionLink(SESSION);
    paste(view.editor, { text: `${link} now` });
    expect(view.text()).toBe(`see ${link} now`);
    await waitFor(() => expect(view.text()).toBe("see [session_mention] now"));
  });

  test("keeps a pasted link as text when another draft shows before the check ends", async () => {
    const view = linkEditor();
    paste(view.editor, { text: formatSessionLink(SESSION) });
    view.rerender({ draftKey: "draft-2", draft: createComposerDraft("other") });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(view.editor.textContent).toBe("other");
  });
});

describe("the # menu", () => {
  const PULL_REQUEST = {
    number: 42,
    title: "Fix login",
    url: "https://github.com/example/repo/pull/42",
    state: "open" as const,
  };
  const renderWithProvider = (
    provider: RepositoryGitProviderContext = createGitProviderContextFixture(),
  ) =>
    renderEditor({
      connection: createTestClientConnection({
        client: {
          workspaceGetGitProviderContext: async () => provider,
          repoPullRequestsSearch: async () => ({ items: [PULL_REQUEST], recentOnly: false }),
        },
      }),
      catalog: {
        pullRequestSource: {
          workspace: { workspaceId: "workspace-1", targetRunnerId: TEST_RUNNER_ID },
        },
      },
    });

  test("inserts the highlighted pull request on Enter", async () => {
    const view = renderWithProvider();
    view.type("Look at #");
    await screen.findByRole("option", { name: /Fix login.*#42 · Open/ });
    view.press("Enter");
    expect(view.editor.textContent).toContain("#42");
    expect(view.onSubmit).not.toHaveBeenCalled();
    expect(view.draft().segments).toContainEqual(
      expect.objectContaining({
        kind: "pull_request_reference",
        pullRequest: { number: 42, title: "Fix login", url: PULL_REQUEST.url },
      }),
    );
  });

  test("stays closed after Escape while the caret stays in the # text", async () => {
    const view = renderWithProvider();
    view.type("#");
    await screen.findByRole("listbox", { name: "Pull requests" });
    view.press("Escape");
    view.type("#4");
    expect(screen.queryByRole("listbox")).toBeNull();
    view.type("text");
    view.type("#");
    expect(await screen.findByRole("listbox", { name: "Pull requests" })).toBeDefined();
  });

  test("closes when the focus leaves, and opens again when it comes back", async () => {
    const view = renderWithProvider();
    view.type("#");
    await screen.findByRole("listbox", { name: "Pull requests" });
    act(() => view.editor.blur());
    expect(screen.queryByRole("listbox")).toBeNull();
    act(() => view.editor.focus());
    expect(await screen.findByRole("listbox", { name: "Pull requests" })).toBeDefined();
  });

  test("submits the # text on Enter without a Git provider, and Tab reaches the settings", async () => {
    const openSettings = mock(() => {});
    const catalog = buildComposerCatalog({
      pullRequestSource: {
        workspace: { workspaceId: "workspace-1", targetRunnerId: TEST_RUNNER_ID },
      },
    });
    const onSubmit = mock(() => {});
    const { container } = render(
      <SettingsModalContext.Provider value={{ openSettings }}>
        <QueryProvider
          connection={createTestClientConnection({
            client: { workspaceGetGitProviderContext: async () => null },
          })}
        >
          <ComposerEditor
            draftKey="draft"
            draft={createComposerDraft("#42")}
            onDraftChange={() => {}}
            onSubmit={onSubmit}
            onAddFiles={() => {}}
            catalog={catalog}
            placeholder=""
            disabled={false}
          />
        </QueryProvider>
      </SettingsModalContext.Provider>,
    );
    const editor = getEditorRoot(container);
    act(() => editor.focus());
    const button = await screen.findByRole("button", { name: "Open Settings" });
    act(() => button.focus());
    expect(screen.getByRole("button", { name: "Open Settings" })).toBe(button);
    fireEvent.click(button);
    expect(openSettings).toHaveBeenCalledWith({
      deepLink: { kind: "repository-git", workspaceId: "workspace-1" },
    });
    act(() => editor.focus());
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("session chips", () => {
  const address = (id: string) =>
    ({ workspaceId: "ws-1", kind: "workspace", workspaceSessionId: id }) as const;
  const scope = { directory: { workspaceId: "ws-1", currentSessionId: null, context: null } };

  test("show the current title, or that the session is not available", async () => {
    const view = renderEditor({
      connection: sessionDirectoryWorkspaceConnection("ws-1", [
        sessionEntryFixture(address("c-1"), "Renamed plan"),
      ]),
      catalog: { sessionMentionScope: scope },
      draft: draftOf(
        createTextSegment("See "),
        createSessionMentionSegment(address("c-1"), "Old plan"),
        createSessionMentionSegment(address("c-2"), "Gone plan"),
      ),
    });
    await waitFor(() =>
      expect(
        [...view.editor.querySelectorAll("[data-composer-chip]")].map((chip) => chip.textContent),
      ).toEqual(["Renamed plan", "Session not available"]),
    );
    view.selectAll();
    const clipboardData = {
      clearData: () => {},
      setData: mock((_type: string, _data: string) => {}),
    };
    fireEvent.copy(view.editor, { clipboardData });
    const copied = new Map(clipboardData.setData.mock.calls);
    expect(copied.get("text/plain")).toBe("See Renamed planSession not available");
    expect(copied.get("text/html")).toContain("Renamed plan");
  });

  test("open their card without taking the focus, and the card closes with the chip", async () => {
    const entry: SessionDirectoryEntry = {
      ...sessionEntryFixture(address("c-1"), "Queue receiver"),
      model: { providerId: "openai", modelId: "gpt-5", variant: "high" },
    };
    const view = renderEditor({
      connection: sessionDirectoryWorkspaceConnection("ws-1", [entry], {
        gitGetCurrentBranch: async () => ({ name: "main", detached: false }),
      }),
      catalog: { sessionMentionScope: scope },
      draft: draftOf(
        createTextSegment("Ask "),
        createSessionMentionSegment(address("c-1"), "Queue receiver"),
      ),
      children: <SessionChipCardHost />,
    });
    act(() => void view.handle().focus());
    const chip = await screen.findByRole("button", { name: "Open session: Queue receiver" });
    fireEvent.pointerOver(chip, { pointerType: "mouse" });
    const card = await screen.findByTestId("session-hover-card");
    for (const fact of ["Queue receiver", "gpt-5", "high", "main"])
      expect(card.textContent).toContain(fact);
    expect(document.activeElement).toBe(view.editor);
    view.press("Backspace");
    expect(view.text()).toBe("Ask ");
    await waitFor(() => expect(card.isConnected).toBe(false));
  });
});

describe("model mentions", () => {
  const scope = {
    directory: null,
    modelCheckout: { runnerId: TEST_RUNNER_ID, workspaceId: "ws-1", repoPath: "/repo" },
  };
  const TARGET = {
    runtimeKind: "claude",
    runtimeProfileId: "claude",
    modelId: "opus",
    providerId: "anthropic",
  } as const;
  const draft = draftOf(
    createTextSegment("Ask "),
    createModelMentionSegment(TARGET),
    createTextSegment(" for a review"),
  );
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

  test("warn about a model that is not available until it is enabled", async () => {
    let enabled = false;
    const connection = createTestClientConnection({
      client: { agentRuntimeLoadCatalog: async () => opusCatalog(enabled) },
    });
    const { container } = render(
      <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
        <QueryProvider connection={connection}>
          <ComposerEditor
            draftKey="draft"
            draft={draft}
            onDraftChange={() => {}}
            onSubmit={() => {}}
            onAddFiles={() => {}}
            catalog={buildComposerCatalog({ sessionMentionScope: scope })}
            placeholder=""
            disabled={false}
          />
        </QueryProvider>
      </HostRuntimeStatusContext>,
    );
    await screen.findByText(/Model unavailable\. Type @/);
    const editor = getEditorRoot(container);
    await waitFor(() => expect(editor.textContent).toBe("Ask Unavailable · opus for a review"));
    enabled = true;
    await act(async () => {
      await connection.queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() => expect(editor.textContent).toBe("Ask Opus for a review"));
    expect(screen.queryByText(/Model unavailable\. Type @/)).toBeNull();
  });

  test("can take the focus: Escape leaves the mention and Delete removes it", () => {
    const view = renderEditor({ draft });
    const mention = () => screen.getByLabelText("opus · Claude · Default · anthropic");
    act(() => mention().focus());
    fireEvent.keyDown(mention(), { key: "Enter" });
    expect(view.onSubmit).not.toHaveBeenCalled();
    act(() => void fireEvent.keyDown(mention(), { key: "Escape" }));
    expect(document.activeElement).toBe(view.editor);
    act(() => mention().focus());
    act(() => void fireEvent.keyDown(mention(), { key: "Delete" }));
    expect(view.text()).toBe("Ask  for a review");
    expect(document.activeElement).toBe(view.editor);
    expect(textBeforeCaret(view.container)).toBe("Ask ");
    view.undo();
    expect(view.text()).toBe("Ask [model_mention] for a review");
  });

  test("show the space that the sent message gets next to a word", () => {
    const view = renderEditor({
      draft: draftOf(
        createTextSegment("Ask"),
        createModelMentionSegment(TARGET),
        createTextSegment(", then"),
      ),
    });
    const chip = view.editor.querySelector("[data-composer-chip]");
    expect(chip?.className).toContain("before:content-['_']");
    expect(chip?.className).not.toContain("after:content-['_']");
  });
});
