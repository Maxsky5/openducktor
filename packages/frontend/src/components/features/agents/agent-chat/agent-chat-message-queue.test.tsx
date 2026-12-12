import { createShortcutLabelStore } from "@/features/shortcuts/shortcut-label-store";
import { QueryProvider } from "@/test-utils/query-provider";
import { CommandPaletteRegistryContext } from "@/features/command-palette/command-palette-registry-context";
import type { CommandPalettePageCommand } from "@/features/command-palette/command-palette-types";
import { commandDefinition } from "@/features/shortcuts/catalogue";
import { resolvePageCommand } from "@/features/shortcuts/command-resolution";
import { SessionViewContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import type { ReactNode } from "react";
import { describe, expect, jest, mock, spyOn, test } from "bun:test";
import {
  type AgentMessageQueueSnapshot,
  type AgentQueuedMessage,
  appendWorkflowEditorContext,
} from "@openducktor/contracts";
import {
  act,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toast } from "sonner";
import { formatCitationsBlock } from "@openducktor/frontend-core/citations/chat-citation-block";
import type {
  AgentChatMessageQueueAction,
  AgentChatMessageQueueModel,
} from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { type AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToSerializedText } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { buildModel } from "./agent-chat-composer-test-helpers";
import {
  AgentChatMessageQueue,
  type AgentChatMessageQueueComposerModel,
  AgentChatMessageQueuePauseNotice,
} from "./agent-chat-message-queue";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const render = (element: ReactNode) => renderView(element, { wrapper: QueryProvider });

type WaitingEntry = Exclude<AgentQueuedMessage, { state: "editing" }>;

const entry = (
  submissionId: string,
  text: string,
  overrides: Partial<WaitingEntry> = {},
): WaitingEntry => ({
  submissionId,
  parts: [{ kind: "text", text }],
  queuedAt: "2026-10-08T10:00:00.000Z",
  state: "queued",
  ...overrides,
});

const editingEntry = (submissionId: string, text: string, editId: string): AgentQueuedMessage => ({
  ...entry(submissionId, text),
  state: "editing",
  editId,
});

const queueOf = (
  entries: AgentQueuedMessage[],
  pause: AgentMessageQueueSnapshot["pause"] = null,
): AgentMessageQueueSnapshot => ({
  target: {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "codex",
    workingDirectory: "/repo",
    externalSessionId: "session-1",
    sessionScope: { kind: "repository", workspaceId: "workspace-1" },
  },
  revision: 1,
  entries,
  pause,
});

const itemAt = (items: HTMLElement[], index: number): HTMLElement => {
  const item = items[index];
  if (!item) throw new Error(`Expected queued message ${index}.`);
  return item;
};

const renderQueue = (
  queue: AgentMessageQueueSnapshot | null,
  steerBlockedReason: string | null = null,
) => {
  const onAction = mock(async (_action: AgentChatMessageQueueAction) => {});
  const onSaveEdit = mock(
    async (
      _edit: { readonly submissionId: string; readonly editId: string },
      _draft: AgentChatComposerDraft,
    ) => {},
  );
  const model: AgentChatMessageQueueModel = { queue, onAction, onSaveEdit };
  const composer: AgentChatMessageQueueComposerModel = {
    ...buildModel(),
    steerBlockedReason,
    isSessionWorking: true,
  };
  const view = render(<AgentChatMessageQueue model={model} composer={composer} />);
  const rerenderQueue = (
    nextQueue: AgentMessageQueueSnapshot | null,
    displayedSessionKey = composer.displayedSessionKey,
  ) =>
    view.rerender(
      <AgentChatMessageQueue
        model={{ ...model, queue: nextQueue }}
        composer={{ ...composer, displayedSessionKey }}
      />,
    );
  return { onAction, onSaveEdit, rerenderQueue, unmount: view.unmount };
};

describe("AgentChatMessageQueue", () => {
  test("shows queued messages in order with their controls", async () => {
    const { onAction } = renderQueue(queueOf([entry("s-1", "First"), entry("s-2", "Second")]));

    const items = within(screen.getByRole("list", { name: "Queued messages" })).getAllByRole(
      "listitem",
    );
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("First"),
      expect.stringContaining("Second"),
    ]);

    await act(async () => {
      fireEvent.click(within(itemAt(items, 1)).getByRole("button", { name: /Steer now/ }));
      fireEvent.click(within(itemAt(items, 0)).getByRole("button", { name: /Edit/ }));
    });

    expect(onAction.mock.calls).toEqual([
      [{ kind: "steer", submissionId: "s-2" }],
      [{ kind: "begin_edit", submissionId: "s-1" }],
    ]);
  });

  test("fans the stack out after a short rest and shows every message in full until it closes", () => {
    jest.useFakeTimers();
    const { unmount } = renderQueue(
      queueOf([
        entry("s-1", "First", {
          parts: [
            { kind: "text", text: "First" },
            {
              kind: "attachment",
              attachment: { id: "a-1", path: "/tmp/brief.pdf", name: "brief.pdf", kind: "pdf" },
            },
          ],
        }),
        entry("s-2", "Second"),
        entry("s-3", "Third"),
      ]),
    );
    try {
      const list = screen.getByRole("list", { name: "Queued messages" });
      const stack = list.parentElement;
      if (!stack) throw new Error("Expected the stack around the list.");
      const items = within(list).getAllByRole("listitem");
      const advance = (ms: number): void => {
        act(() => {
          jest.advanceTimersByTime(ms);
        });
      };
      // A closed stack counts the attachments of a message. An open stack shows them.
      const showsFull = (): boolean => {
        const isFull = within(list).queryByTitle("brief.pdf") !== null;
        expect(within(list).queryByLabelText("1 attachment") === null).toBe(isFull);
        return isFull;
      };
      // The first message goes out first, so it waits at the back of the stack.
      expect(items.map((item) => item.getAttribute("data-depth"))).toEqual(["2", "1", "0"]);
      expect(within(itemAt(items, 2)).getByText("3 queued")).toBeTruthy();
      expect(showsFull()).toBe(false);

      // A pointer that only crosses the stack does not fan it out.
      fireEvent.pointerEnter(list);
      advance(60);
      fireEvent.pointerLeave(list);
      advance(400);
      expect(stack.getAttribute("data-spread")).toBe("false");

      fireEvent.pointerEnter(list);
      advance(100);
      expect(stack.getAttribute("data-spread")).toBe("true");
      expect(showsFull()).toBe(true);
      // A pointer that slips past the edge and comes back keeps the stack open.
      fireEvent.pointerLeave(list);
      advance(100);
      fireEvent.pointerEnter(list);
      advance(400);
      expect(stack.getAttribute("data-spread")).toBe("true");

      // The whole messages stay until the cards have shrunk back to one line.
      fireEvent.pointerLeave(list);
      advance(180);
      expect(stack.getAttribute("data-spread")).toBe("false");
      expect(showsFull()).toBe(true);
      advance(250);
      expect(showsFull()).toBe(false);
    } finally {
      unmount();
      // Unmount schedules resource cache cleanup on the fake clock.
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }
  });

  test("shows references with the transcript chips", () => {
    renderQueue(
      queueOf([
        {
          ...entry("s-1", ""),
          parts: [
            { kind: "text", text: "Use" },
            {
              kind: "skill_mention",
              skill: { id: "address-pr", name: "address-pr", path: "/skills/address-pr" },
            },
            { kind: "text", text: "on" },
            {
              kind: "file_reference",
              file: { id: "f-1", path: "src/app.ts", name: "app.ts", kind: "code" },
            },
          ],
        },
      ]),
    );

    const card = screen.getByRole("listitem");
    expect(card.querySelector("p")?.textContent).toBe("Useaddress-pronapp.ts");
    expect(within(card).getByText("app.ts").closest("[title]")?.getAttribute("title")).toBe(
      "src/app.ts",
    );
  });

  test("opens the queue from its disclosure without a hover", async () => {
    const { rerenderQueue } = renderQueue(
      queueOf([
        entry("s-1", "First", {
          parts: [
            { kind: "text", text: "First" },
            {
              kind: "attachment",
              attachment: { id: "a-1", path: "/tmp/brief.pdf", name: "brief.pdf", kind: "pdf" },
            },
          ],
        }),
        entry("s-2", "Second"),
      ]),
    );

    const list = screen.getByRole("list", { name: "Queued messages" });
    const disclosure = screen.getByRole("button", { name: "2 queued" });
    expect(disclosure.getAttribute("aria-controls")).toBe(list.id);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(within(list).queryByTitle("brief.pdf")).toBeNull();

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(within(list).getByTitle("brief.pdf")).toBeTruthy();

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(disclosure);
    // The empty queue runs its exit animation, which ends after the rerender.
    await act(async () => {
      rerenderQueue(queueOf([]));
    });
    await act(async () => {
      rerenderQueue(queueOf([entry("s-3", "New message")]));
    });
    expect(screen.getByRole("button", { name: "1 queued" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  test("shows a workflow editor chat message without its open workflow", () => {
    const text = appendWorkflowEditorContext("Add a QA state", {
      workflowId: "bug-fix",
      name: "Bug fix",
      source: "custom",
      hasDraft: true,
      version: null,
    });
    renderQueue(queueOf([entry("s-1", text)]));

    expect(screen.getByRole("listitem").querySelector("p")?.textContent).toBe("Add a QA state");
  });

  test("hides cards behind the third one until the stack fans out", () => {
    renderQueue(queueOf(["A", "B", "C", "D"].map((text, index) => entry(`s-${index}`, text))));

    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => item.getAttribute("data-buried"))).toEqual([
      "true",
      "false",
      "false",
      "false",
    ]);
  });

  // The table in agent-chat-steering.test.ts covers each steering rule.
  test("explains why steering is unavailable, disables Steer now, and keeps the message", async () => {
    const { onAction } = renderQueue(
      queueOf([entry("s-1", "First")]),
      "Update Codex to 0.106.0 or later.",
    );

    const steer = screen.getByRole("button", {
      name: /Steer now/,
      description: "Update Codex to 0.106.0 or later.",
    });
    expect(steer.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Update Codex to 0.106.0 or later/)).toBeTruthy();
    fireEvent.click(steer);
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByRole("listitem").textContent).toContain("First");
    expect(
      screen.getByRole("button", { name: "Remove queued message" }).hasAttribute("disabled"),
    ).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit queued message" }));
    });
    expect(onAction).toHaveBeenCalledWith({ kind: "begin_edit", submissionId: "s-1" });
  });

  test("shows a started delivery without actions and keeps its error visible", () => {
    renderQueue(
      queueOf([
        entry("s-1", "First", { state: "sending" }),
        entry("s-2", "Second", { error: "Runtime is not ready." }),
      ]),
    );

    const items = screen.getAllByRole("listitem");
    expect(within(itemAt(items, 0)).getByText("Sending…")).toBeTruthy();
    expect(within(itemAt(items, 0)).queryByRole("button")).toBeNull();
    expect(within(itemAt(items, 1)).getByRole("alert").textContent).toBe("Runtime is not ready.");
  });

  test("shows a pause with its cause and resumes the queue", async () => {
    const onAction = mock(async (_action: AgentChatMessageQueueAction) => {});
    render(
      <AgentChatMessageQueuePauseNotice
        model={{
          queue: queueOf([entry("s-1", "First")], { message: "You stopped the agent." }),
          onAction,
          onSaveEdit: async () => {},
        }}
      />,
    );

    expect(screen.getByText("Message queue paused")).toBeTruthy();
    expect(screen.getByText("You stopped the agent.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Resume queue/ }));

    await waitFor(() => expect(onAction).toHaveBeenCalledWith({ kind: "resume" }));
  });

  test("resumes through the visible queue command with pending and failure behavior", async () => {
    const commands = new Map<string, CommandPalettePageCommand>();
    const registry = {
      pageCommands: [],
      listedCommands: [],
      shortcutLabels: createShortcutLabelStore(),
      subscribe: () => () => {},
      invalidatePageCommands: () => {},
      registerPageCommand: (command: CommandPalettePageCommand) => {
        commands.set(command.id, command);
        return () => {
          commands.delete(command.id);
        };
      },
    };
    const resumed = Promise.withResolvers<void>();
    const onAction = mock(() => resumed.promise);
    const failure = spyOn(toast, "error").mockImplementation(() => "error");
    const queue = queueOf([entry("s-1", "First")], { message: "You stopped the agent." });
    const notice = (isActive: boolean, paused = true) => (
      <CommandPaletteRegistryContext value={registry}>
        <SessionViewContext value={{ id: "session-1", isActive }}>
          <AgentChatMessageQueuePauseNotice
            model={{
              queue: paused ? queue : { ...queue, pause: null },
              onAction,
              onSaveEdit: async () => {},
            }}
          />
        </SessionViewContext>
      </CommandPaletteRegistryContext>
    );
    const view = render(notice(true));
    const button = screen.getByRole("button", { name: /Resume queue/ });
    const rects = spyOn(button, "getClientRects").mockReturnValue({
      0: new DOMRect(),
      length: 1,
      item: () => new DOMRect(),
      [Symbol.iterator]: () => [new DOMRect()][Symbol.iterator](),
    });
    const command = () =>
      resolvePageCommand(
        [...commands.values()],
        commandDefinition("session-resume-queue")!,
        button,
        { palette: false, typing: false },
      );
    try {
      expect(command()).not.toBeNull();
      act(() => command()!.run());
      expect(onAction).toHaveBeenCalledWith({ kind: "resume" });
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(command()).toBeNull();
      await act(async () => {
        resumed.reject(new Error("Runtime disconnected."));
        await resumed.promise.catch(() => {});
      });
      expect(failure).toHaveBeenCalledWith("Could not resume the queue", {
        description: "Runtime disconnected.",
      });
      expect(command()).not.toBeNull();
      view.rerender(notice(false));
      expect(commands.size).toBe(0);
      view.rerender(notice(true, false));
      expect(commands.size).toBe(0);
    } finally {
      view.unmount();
      rects.mockRestore();
      failure.mockRestore();
    }
  });

  test("keeps the cited passages of a queued message out of its edit text", async () => {
    const block = formatCitationsBlock([
      {
        source: { kind: "reply", messageId: "msg-1", textIndex: 0 },
        selector: { quote: "Run the build.", occurrence: 0 },
        markdown: "Run the build.",
        comment: "Which build?",
      },
    ]);
    const { onSaveEdit } = renderQueue(
      queueOf([editingEntry("s-1", `Original\n\n${block}`, "edit-1")]),
    );

    const editor = screen.getByRole("combobox", { name: "Message composer" });
    expect(editor.textContent).toContain("Original");
    expect(editor.textContent).not.toContain("cited_passages");
    expect(screen.getByRole("group", { name: "Feedback" }).textContent).toContain("Which build?");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaveEdit).toHaveBeenCalledTimes(1));
    const [, draft] = onSaveEdit.mock.calls[0] ?? [];
    expect(draft ? draftToSerializedText(draft) : null).toBe(`Original\n\n${block}`);
  });

  test("edits a queued message in its card and saves the new draft", async () => {
    const { onAction, onSaveEdit } = renderQueue(
      queueOf([editingEntry("s-1", "Original", "edit-1")]),
    );

    expect(screen.getByRole("combobox", { name: "Message composer" }).textContent).toContain(
      "Original",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaveEdit).toHaveBeenCalledTimes(1));
    const [edit, draft] = onSaveEdit.mock.calls[0] ?? [];
    expect(edit).toEqual({ submissionId: "s-1", editId: "edit-1" });
    expect(draft ? draftToSerializedText(draft) : null).toBe("Original");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(onAction).toHaveBeenCalledWith({
        kind: "cancel_edit",
        submissionId: "s-1",
        editId: "edit-1",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove queued message" }));
    await waitFor(() =>
      expect(onAction).toHaveBeenCalledWith({
        kind: "remove",
        submissionId: "s-1",
        editId: "edit-1",
      }),
    );
  });

  test("cancels an edit with Escape", async () => {
    const { onAction } = renderQueue(queueOf([editingEntry("s-1", "Original", "edit-1")]));

    fireEvent.keyDown(screen.getByRole("combobox", { name: "Message composer" }), {
      key: "Escape",
    });

    await waitFor(() =>
      expect(onAction).toHaveBeenCalledWith({
        kind: "cancel_edit",
        submissionId: "s-1",
        editId: "edit-1",
      }),
    );
  });

  test("shows the composer failure for a file type that an edit cannot attach", () => {
    const failure = spyOn(toast, "error").mockImplementation(() => "failure");
    try {
      renderQueue(queueOf([editingEntry("s-1", "Original", "edit-1")]));

      fireEvent.change(screen.getByLabelText("Add attachments to queued message"), {
        target: { files: [new File(["notes"], "notes.txt", { type: "text/plain" })] },
      });

      expect(failure).toHaveBeenCalledTimes(1);
      const [title, options] = failure.mock.calls[0] ?? [];
      expect(title).toBe("Unsupported attachment type");
      const description = options?.description;
      if (!isValidElement(description)) throw new Error("Expected a description element.");
      expect(renderToStaticMarkup(description)).toBe(
        "<span><code>notes.txt</code> is not an image, audio file, video, or PDF.</span>",
      );
      expect(screen.queryByTitle("notes.txt")).toBeNull();
    } finally {
      failure.mockRestore();
    }
  });

  test("moves focus into the edit card while the Edit action still runs", async () => {
    const { onAction, rerenderQueue } = renderQueue(queueOf([entry("s-1", "Original")]));
    onAction.mockImplementationOnce(() => new Promise<void>(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Edit queued message" }));

    await act(async () => {
      rerenderQueue(queueOf([editingEntry("s-1", "Original", "edit-1")]));
    });

    const editor = screen.getByRole("combobox", { name: "Message composer" });
    expect(editor.getAttribute("aria-disabled")).toBe("false");
    expect(editor.contains(document.activeElement)).toBe(true);
  });

  test("lets the menus of the editor show outside an edit card once it has opened", async () => {
    const { rerenderQueue } = renderQueue(queueOf([entry("s-1", "Original")]));
    await act(async () => {
      rerenderQueue(queueOf([editingEntry("s-1", "Original", "edit-1")]));
    });

    const card = document.querySelector(".queued-message-edit");
    if (!card) throw new Error("Expected an edit card.");
    // The card clips its content only while it grows in.
    expect(card.getAttribute("data-open")).toBe("false");
    fireEvent.transitionEnd(card);
    expect(card.getAttribute("data-open")).toBe("true");
  });

  test("asks for confirmation before dismissing an unconfirmed message", async () => {
    const { onAction } = renderQueue(
      queueOf([entry("s-1", "First", { state: "acceptance_unknown" })], {
        message: "Check the conversation and dismiss the unconfirmed message.",
      }),
    );
    expect(screen.getByText("Delivery unknown")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Message queue paused");
    expect(screen.queryByRole("button", { name: /Resume queue/ })).toBeNull();
    const card = within(screen.getByRole("listitem"));
    expect(card.queryByRole("button", { name: /edit|steer|remove/i })).toBeNull();

    fireEvent.click(card.getByRole("button", { name: "Dismiss" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/check the conversation/i)).toBeTruthy();
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(onAction).not.toHaveBeenCalled();

    fireEvent.click(card.getByRole("button", { name: "Dismiss" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(onAction).toHaveBeenCalledWith({ kind: "dismiss", submissionId: "s-1" }),
    );
  });

  test("warns on the closed stack when an older message is unconfirmed", () => {
    renderQueue(
      queueOf([entry("s-1", "First", { state: "acceptance_unknown" }), entry("s-2", "Second")], {
        message: "Check the conversation and dismiss the unconfirmed message.",
      }),
    );
    const warns = (text: string) =>
      screen.getByText(text).closest("li")?.querySelector('[class*="triangle"]') !== null;

    expect(warns("Second")).toBe(true);
    expect(warns("First")).toBe(true);
  });

  test("shows the save spinner only while Save runs", async () => {
    const { onAction } = renderQueue(queueOf([editingEntry("s-1", "First", "edit-1")]));
    onAction.mockImplementationOnce(() => new Promise<void>(() => {}));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true),
    );
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(save.querySelector(".animate-spin")).toBeNull();
  });

  test("keeps the actions of each message closed until its own action ends", async () => {
    const { onAction } = renderQueue(queueOf([entry("s-1", "First"), entry("s-2", "Second")]));
    const remove = Promise.withResolvers<void>();
    const steer = Promise.withResolvers<void>();
    onAction.mockImplementationOnce(() => remove.promise);
    onAction.mockImplementationOnce(() => steer.promise);
    const items = within(screen.getByRole("list", { name: "Queued messages" })).getAllByRole(
      "listitem",
    );
    const removeButtonOf = (index: number): HTMLElement =>
      within(itemAt(items, index)).getByRole("button", { name: "Remove queued message" });

    fireEvent.click(removeButtonOf(0));
    fireEvent.click(within(itemAt(items, 1)).getByRole("button", { name: /Steer now/ }));
    // A second action does not open the buttons of the first message while its action runs.
    expect(removeButtonOf(0).hasAttribute("disabled")).toBe(true);
    expect(removeButtonOf(1).hasAttribute("disabled")).toBe(true);

    await act(async () => {
      remove.resolve();
      await remove.promise;
    });
    await waitFor(() => expect(removeButtonOf(0).hasAttribute("disabled")).toBe(false));
    expect(removeButtonOf(1).hasAttribute("disabled")).toBe(true);

    await act(async () => {
      steer.resolve();
      await steer.promise;
    });
    await waitFor(() => expect(removeButtonOf(1).hasAttribute("disabled")).toBe(false));
  });

  test("keeps an unsaved edit when another chat replaces the queue, until the edit ends", async () => {
    const editing = queueOf([editingEntry("s-keep", "Original", "edit-keep")]);
    const { rerenderQueue, onAction } = renderQueue(editing);
    const composer = () => screen.getByRole("combobox", { name: "Message composer" });
    const segment = composer().querySelector<HTMLElement>("[data-segment-id]");
    if (!segment) throw new Error("Expected an editable segment.");
    segment.textContent = "Unsaved change";
    fireEvent.input(segment);
    await waitFor(() => expect(composer().textContent).toContain("Unsaved change"));

    rerenderQueue(null, "session-2");
    rerenderQueue(editing, "session-1");

    expect(composer().textContent).toContain("Unsaved change");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(onAction).toHaveBeenCalledWith({
        kind: "cancel_edit",
        submissionId: "s-keep",
        editId: "edit-keep",
      }),
    );
    rerenderQueue(null, "session-2");
    rerenderQueue(editing, "session-1");
    expect(composer().textContent).toContain("Original");
  });

  test("keeps the other cards in place when one leaves the queue", async () => {
    const { rerenderQueue } = renderQueue(
      queueOf([entry("s-1", "First"), entry("s-2", "Second"), entry("s-3", "Third")]),
    );
    const cardOf = (text: string): HTMLLIElement => {
      const item = screen.getByText(text).closest("li");
      if (!item) throw new Error(`Expected the card of ${text}.`);
      return item;
    };
    const first = cardOf("First");
    const third = cardOf("Third");

    rerenderQueue(queueOf([entry("s-1", "First"), entry("s-3", "Third")]));
    await act(async () => {
      // The leaving card shrinks out, hidden from assistive technology.
      expect(cardOf("Second").getAttribute("data-presence")).toBe("exiting");
      expect(screen.getAllByRole("listitem")).toEqual([first, third]);
    });

    expect(screen.queryByText("Second")).toBeNull();
    expect(screen.getAllByRole("listitem")).toEqual([first, third]);
  });

  test("renders nothing without a queue", () => {
    renderQueue(null);

    expect(screen.queryByRole("region", { name: "Message queue" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Queued messages" })).toBeNull();
  });
});
