import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import { useLayoutEffect } from "react";
import { createAppVisibilityFake } from "../../test-support/app-visibility-fake";
import { createHookHarness } from "../../test-support/react-hook-harness";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createEmptyComposerDraft,
  createTextSegment,
} from "../../drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "../../drafts/agent-chat-composer-message-parts";
import { createAgentStudioChatDraftPersistence } from "./agent-studio-chat-draft";
import type {
  AgentChatDraftPersistence,
  AgentChatDraftScope,
} from "../send/agent-chat-draft-scope";
import { createAgentChatDraftStore } from "../../drafts/agent-chat-draft-store";
import { createMemoryDraftPersistence } from "../../test-support/memory-draft-persistence";
import { createNewWorkspaceSessionDraftStore } from "../../drafts/new-workspace-session-draft-store";
import { createMemoryClientStorage } from "../../platform/client-storage";
import { createScopedChatDraftPersistence } from "./scoped-chat-draft-persistence";
import { useAgentChatComposerDraftState } from "./use-agent-chat-composer-draft-state";
import { createWorkspaceSessionChatDraftPersistence } from "./workspace-session-chat-draft";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { appendTerminalExcerptToDraft } from "../../test-support/terminal-excerpt-draft";

type HookArgs = Omit<Parameters<typeof useAgentChatComposerDraftState>[0], "visibility">;
type HookResult = ReturnType<typeof useAgentChatComposerDraftState>;

// Stands in for the app visibility, such as the document visibility on desktop.
const visibility = createAppVisibilityFake();
const hideClient = (): void => {
  visibility.setHidden(true);
  visibility.setHidden(false);
};
const useDraftStateWithHideSignal = (args: HookArgs): HookResult =>
  useAgentChatComposerDraftState({ ...args, visibility });

const buildDraft = (text: string): AgentChatComposerDraft => ({
  segments: [createTextSegment(text, "text-1")],
  attachments: [],
});

const createTestDraftStore = () =>
  createAgentChatDraftStore({
    storage: createMemoryClientStorage(),
  });

const STARTED_SESSION = { workspaceId: "workspace-1", workspaceSessionId: "session-1" };

/** Moves the draft of a new chat when its session opens, after the effects of the composer. */
const useSessionTakesDraft = (
  drafts: ReturnType<typeof createTestDraftStore>,
  { startedFromKey }: AgentChatDraftScope,
): void =>
  useLayoutEffect(() => {
    if (!startedFromKey) return;
    drafts.move(drafts.openMemoryDraft("workspace-1", startedFromKey), STARTED_SESSION);
  }, [drafts, startedFromKey]);

/** The draft of a task chat without a session. */
const openTaskChat = (drafts: ReturnType<typeof createTestDraftStore>, chatKey = "planner") =>
  createScopedChatDraftPersistence(drafts, drafts.openMemoryDraft("workspace-1", chatKey), null);

let fakePersistenceId = 0;

const createFakePersistence = (
  initialDraft: AgentChatComposerDraft = createEmptyComposerDraft(),
  flush: () => Promise<void> = async () => {},
) => {
  let draft = initialDraft;
  let version = 0;
  const clear = mock((options?: { onlyIfVersion?: number | null }) => {
    if (
      options?.onlyIfVersion !== undefined &&
      options.onlyIfVersion !== null &&
      options.onlyIfVersion !== version
    ) {
      return false;
    }
    draft = createEmptyComposerDraft();
    return true;
  });
  const adapter: AgentChatDraftPersistence = {
    targetKey: `fake-persistence:${fakePersistenceId++}`,
    hydrate: () => draft,
    set: (nextDraft) => {
      draft = nextDraft;
      version += 1;
      return version;
    },
    readVersion: () => version,
    clear,
    flush: mock(flush),
  };
  return {
    adapter,
    clear,
    readDraft: () => draft,
  };
};

const mountHarness = async (scope: AgentChatDraftScope) => {
  const harness = createHookHarness<HookArgs, HookResult>(useDraftStateWithHideSignal, {
    scope,
  });
  await harness.mount();
  return harness;
};

describe("useAgentChatComposerDraftState", () => {
  test("the session of a first message takes the text that the user wrote during the start", async () => {
    const shown: AgentChatComposerDraft[] = [];
    const drafts = createTestDraftStore();
    const newChat = () => ({ key: "new-chat", persistence: openTaskChat(drafts, "new-chat") });
    const harness = createHookHarness<HookArgs, HookResult>(
      (args) => {
        const state = useDraftStateWithHideSignal(args);
        useSessionTakesDraft(drafts, args.scope);
        shown.push(state.draft);
        return state;
      },
      { scope: newChat() },
    );
    await harness.mount();
    const session = createWorkspaceSessionChatDraftPersistence(drafts, "workspace-1", "session-1");
    const text = buildDraft("And then");
    try {
      await harness.run((state) => state.commitDraft(text));
      shown.length = 0;
      await harness.update({
        scope: { key: "session-1", persistence: session, startedFromKey: "new-chat" },
      });
      // Each render keeps the text, so the editor keeps its caret.
      expect(shown.every((draft) => draft === text)).toBe(true);
      expect(session.hydrate()).toBe(text);

      // The next new chat starts empty.
      await harness.update({ scope: newChat() });
      expect(draftHasMeaningfulContent(harness.getLatest().draft)).toBe(false);
    } finally {
      await harness.unmount();
      await drafts.dispose();
    }
  });

  test("adopts fresh equivalent persistence wrappers without scheduling another render", async () => {
    const adapters: AgentChatDraftPersistence[] = [];
    const hydrate = mock(createEmptyComposerDraft);
    const useInlinePersistenceDraftState = (_props: { render: number }) => {
      const adapter: AgentChatDraftPersistence = {
        targetKey: "equivalent-target",
        hydrate,
        set: mock(() => 1),
        readVersion: () => 0,
        clear: () => true,
        flush: mock(async () => {}),
      };
      adapters.push(adapter);
      return useAgentChatComposerDraftState({
        scope: {
          key: "conversation:equivalent-wrapper",
          persistence: adapter,
        },
        visibility,
      });
    };
    const harness = createHookHarness(useInlinePersistenceDraftState, { render: 0 });

    await harness.mount();
    expect(adapters).toHaveLength(1);

    await harness.update({ render: 1 });
    expect(adapters).toHaveLength(2);
    expect(hydrate).toHaveBeenCalledTimes(1);
    const adoptedAdapter = adapters[1];
    if (!adoptedAdapter) {
      throw new Error("Expected the rerendered persistence adapter.");
    }

    const updatedDraft = buildDraft("updated through adopted wrapper");
    await harness.run((value) => {
      value.commitDraft(updatedDraft);
    });
    expect(adoptedAdapter.set).toHaveBeenCalledWith(updatedDraft);
    expect(adapters).toHaveLength(3);

    const latestAdapter = adapters[2];
    if (!latestAdapter) {
      throw new Error("Expected the latest persistence adapter.");
    }
    hideClient();
    expect(latestAdapter.flush).toHaveBeenCalledTimes(1);

    await harness.unmount();
    expect(latestAdapter.flush).toHaveBeenCalledTimes(2);
  });

  test("keeps local drafts across session navigation", async () => {
    const scope = {
      key: "repository-chat:conversation/42",
      persistence: createMemoryDraftPersistence(),
    };
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("Keep my unsent draft. ", "text-1"),
        {
          id: "file-reference-1",
          kind: "file_reference",
          file: { id: "file-1", path: "src/app.ts", name: "app.ts", kind: "code" },
        },
        createTextSegment(" Check this file.", "text-2"),
      ],
      attachments: [
        {
          id: "attachment-1",
          name: "screen.png",
          kind: "image",
          mime: "image/png",
          path: "/tmp/screen.png",
          previewUrl: "blob:screen",
        },
      ],
    };
    const persistence = createFakePersistence(buildDraft("existing session draft"));
    const existingScope = { key: "existing-session", persistence: persistence.adapter };
    const harness = await mountHarness(scope);

    await harness.run((value) => {
      value.commitDraft(draft);
    });
    await harness.update({ scope: existingScope });
    expect(harness.getLatest().draft).toEqual(buildDraft("existing session draft"));
    await harness.update({ scope });
    expect(harness.getLatest().draft).toEqual(draft);

    const otherScope = {
      key: "repository-chat:conversation/43",
      persistence: createMemoryDraftPersistence(),
    };
    await harness.update({ scope: otherScope });
    expect(draftHasMeaningfulContent(harness.getLatest().draft)).toBe(false);
    await harness.run((value) => value.commitDraft(buildDraft("other local draft")));
    await harness.update({ scope });
    expect(harness.getLatest().draft).toEqual(draft);
    await harness.update({ scope: otherScope });
    expect(harness.getLatest().draft).toEqual(buildDraft("other local draft"));
    expect(persistence.readDraft()).toEqual(buildDraft("existing session draft"));
    await harness.unmount();
  });

  test("flushes the old persistence adapter before switching identities", async () => {
    const events: string[] = [];
    const pendingFlush = Promise.withResolvers<void>();
    const first = createFakePersistence(buildDraft("first"), () => {
      events.push("flush:first");
      return pendingFlush.promise;
    });
    const second = createFakePersistence(buildDraft("second"));
    const hydrateSecond = second.adapter.hydrate;
    second.adapter.hydrate = () => {
      events.push("hydrate:second");
      return hydrateSecond();
    };
    const harness = await mountHarness({
      key: "conversation:first",
      persistence: first.adapter,
    });
    const stableCommitDraft = harness.getLatest().commitDraft;

    await harness.update({
      scope: {
        key: "conversation:second",
        persistence: second.adapter,
      },
    });

    expect(first.adapter.flush).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["flush:first", "hydrate:second"]);
    expect(harness.getLatest().draft.segments[0]).toEqual(
      expect.objectContaining({ text: "second" }),
    );
    await harness.run(() => {
      stableCommitDraft(buildDraft("second updated"));
    });
    expect(second.readDraft().segments[0]).toEqual(
      expect.objectContaining({ text: "second updated" }),
    );
    expect(first.readDraft().segments[0]).toEqual(expect.objectContaining({ text: "first" }));

    pendingFlush.resolve();
    await harness.unmount();
  });

  test("clears only the submitted persisted version", async () => {
    const persistence = createFakePersistence();
    const harness = await mountHarness({
      key: "conversation:versioned",
      persistence: persistence.adapter,
    });
    const submitted = buildDraft("submitted");

    await harness.run((value) => value.commitDraft(submitted));
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(submitted);
    await harness.run((value) => value.commitDraft(buildDraft("new input")));
    await harness.run((value) => value.clearSubmittedDraft(snapshot));

    expect(persistence.clear).toHaveBeenCalledWith({ onlyIfVersion: 1 });
    expect(persistence.readDraft().segments[0]).toEqual(
      expect.objectContaining({ text: "new input" }),
    );
    await harness.unmount();
  });

  test("restores a failed submission when the active draft is still empty", async () => {
    const persistence = createFakePersistence();
    const harness = await mountHarness({
      key: "conversation:failed-send",
      persistence: persistence.adapter,
    });
    const submittedDraft = buildDraft("restore me");

    await harness.run((value) => value.commitDraft(submittedDraft));
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(submittedDraft);
    await harness.run((value) => {
      value.setDisplayedDraft(createEmptyComposerDraft());
    });
    await harness.run((value) => value.restoreSubmittedDraft(snapshot));

    expect(harness.getLatest().draft.segments[0]).toEqual(
      expect.objectContaining({ text: "restore me" }),
    );
    expect(persistence.readDraft().segments[0]).toEqual(
      expect.objectContaining({ text: "restore me" }),
    );
    await harness.unmount();
  });

  test("puts an unsent message before the text that the user wrote after it", async () => {
    const persistence = createFakePersistence();
    const harness = await mountHarness({
      key: "conversation:new-input",
      persistence: persistence.adapter,
    });
    const submittedDraft = buildDraft("submitted");

    await harness.run((value) => value.commitDraft(submittedDraft));
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(submittedDraft);
    await harness.run((value) => {
      value.setDisplayedDraft(createEmptyComposerDraft());
      value.commitDraft(buildDraft("new input"));
    });
    await harness.run((value) => value.restoreSubmittedDraft(snapshot));

    expect(harness.getLatest().draft.segments[0]).toEqual(
      expect.objectContaining({ text: "submitted\n\nnew input" }),
    );
    await harness.unmount();
  });

  test.each(["first", "second"])(
    "unsent messages come back in the order of the user, each one once, when the %s fails first",
    async (order) => {
      const persistence = createFakePersistence();
      const harness = await mountHarness({ key: "stopped", persistence: persistence.adapter });
      const send = async (text: string) => {
        await harness.run((state) => state.commitDraft(buildDraft(text)));
        const snapshot = harness.getLatest().createSubmittedDraftSnapshot(buildDraft(text));
        await harness.run((state) => {
          state.clearSubmittedDraft(snapshot);
          state.setDisplayedDraft(createEmptyComposerDraft());
        });
        return snapshot;
      };
      const first = await send("first");
      const second = await send("second");
      await harness.run((state) => state.commitDraft(buildDraft("newer text")));
      await harness.run((state) => {
        for (const sent of order === "first" ? [first, second] : [second, first])
          state.restoreSubmittedDraft(sent);
      });
      expect(harness.getLatest().draft.segments).toMatchObject([
        { text: "first\n\nsecond\n\nnewer text" },
      ]);
      expect(persistence.readDraft()).toEqual(harness.getLatest().draft);
      await harness.unmount();
    },
  );

  test("keeps a failed message out of the empty conversation that the user opened", async () => {
    const first = createFakePersistence();
    const second = createFakePersistence();
    const harness = await mountHarness({ key: "first", persistence: first.adapter });
    const submitted = buildDraft("first submission");
    await harness.run((state) => state.commitDraft(submitted));
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(submitted);

    await harness.update({ scope: { key: "second", persistence: second.adapter } });
    await harness.run((state) => state.restoreSubmittedDraft(snapshot));

    expect(draftHasMeaningfulContent(harness.getLatest().draft)).toBe(false);
    expect(draftHasMeaningfulContent(second.readDraft())).toBe(false);
    await harness.unmount();
  });

  test("flushes active persistence on page hide and unmount", async () => {
    const persistence = createFakePersistence();
    const harness = await mountHarness({
      key: "conversation:page-lifecycle",
      persistence: persistence.adapter,
    });

    hideClient();
    expect(persistence.adapter.flush).toHaveBeenCalledTimes(1);

    await harness.unmount();
    expect(persistence.adapter.flush).toHaveBeenCalledTimes(2);
  });
});

test.each([
  { outcome: "accepted", view: "shows another chat" },
  { outcome: "accepted", view: "is closed" },
  { outcome: "refused", view: "shows another chat" },
  { outcome: "refused", view: "is closed" },
] as const)(
  "the next message goes to the started session after an $outcome start when the composer $view",
  async ({ outcome, view }) => {
    const drafts = createTestDraftStore();
    const session = () =>
      createWorkspaceSessionChatDraftPersistence(drafts, "workspace-1", "session-1");
    const chat = drafts.openMemoryDraft("workspace-1", "planner");
    const harness = await mountHarness({ key: "planner", persistence: openTaskChat(drafts) });
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    const attachment = createComposerAttachment({ name: "brief.pdf", kind: "pdf", file }, "file-1");
    const first = buildDraft("first");
    await harness.run((state) => state.commitDraft(first));
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(first);
    await harness.run((state) => {
      state.clearSubmittedDraft(snapshot);
      state.setDisplayedDraft(createEmptyComposerDraft());
    });
    await harness.run((state) =>
      state.commitDraft({ ...buildDraft("Please review"), attachments: [attachment] }),
    );
    const { restoreSubmittedDraft } = harness.getLatest();
    const spec = createFakePersistence();
    if (view === "is closed") await harness.unmount();
    else await harness.update({ scope: { key: "spec", persistence: spec.adapter } });
    // The user already wrote in the session, which opened in another view.
    session().set(buildDraft("newer text"));

    drafts.move(chat, STARTED_SESSION);
    drafts.move(chat, STARTED_SESSION);
    if (outcome === "refused") restoreSubmittedDraft(snapshot);

    const opened = await mountHarness({ key: "session-1", persistence: session() });
    try {
      const text = outcome === "refused" ? "first\n\nnewer text" : "newer text";
      expect(opened.getLatest().draft).toEqual({
        ...buildDraft(`${text}\n\nPlease review`),
        attachments: [attachment],
      });
      expect(draftHasMeaningfulContent(openTaskChat(drafts).hydrate())).toBe(false);
      expect(draftHasMeaningfulContent(spec.readDraft())).toBe(false);
    } finally {
      await opened.unmount();
      if (view !== "is closed") await harness.unmount();
      drafts.dispose();
    }
  },
);

test.each(["", "Please review"])(
  "a refused first message comes back in the session that the page already opened, before %p",
  async (followUp) => {
    const drafts = createTestDraftStore();
    const session = createWorkspaceSessionChatDraftPersistence(drafts, "workspace-1", "session-1");
    const planner = openTaskChat(drafts);
    const harness = createHookHarness<HookArgs, HookResult>(
      (args) => {
        const state = useDraftStateWithHideSignal(args);
        useSessionTakesDraft(drafts, args.scope);
        return state;
      },
      { scope: { key: "planner", persistence: planner } },
    );
    await harness.mount();
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    const attachment = createComposerAttachment({ name: "brief.pdf", kind: "pdf", file }, "file-1");
    const first = { ...buildDraft("First message"), attachments: [attachment] };
    try {
      await harness.run((state) => state.commitDraft(first));
      const snapshot = harness.getLatest().createSubmittedDraftSnapshot(first);
      await harness.run((state) => {
        state.clearSubmittedDraft(snapshot);
        state.setDisplayedDraft(createEmptyComposerDraft());
      });
      if (followUp) await harness.run((state) => state.commitDraft(buildDraft(followUp)));
      await harness.update({
        scope: { key: "session-1", persistence: session, startedFromKey: "planner" },
      });
      await harness.run((state) => state.restoreSubmittedDraft(snapshot));

      const text = followUp ? `First message\n\n${followUp}` : "First message";
      const returned = { ...buildDraft(text), attachments: [attachment] };
      expect(harness.getLatest().draft).toEqual(returned);
      expect(session.hydrate()).toEqual(returned);
    } finally {
      await harness.unmount();
      drafts.dispose();
    }
  },
);

test("a new task chat keeps its text and its unsent message after its composer closed", async () => {
  const drafts = createTestDraftStore();
  const scope = () => ({ key: "planner", persistence: openTaskChat(drafts) });
  const harness = await mountHarness(scope());
  const first = buildDraft("first");
  await harness.run((state) => state.commitDraft(first));
  const snapshot = harness.getLatest().createSubmittedDraftSnapshot(first);
  await harness.run((state) => {
    state.clearSubmittedDraft(snapshot);
    state.setDisplayedDraft(createEmptyComposerDraft());
  });
  await harness.run((state) => state.commitDraft(buildDraft("next")));
  const { restoreSubmittedDraft } = harness.getLatest();
  await harness.unmount();
  restoreSubmittedDraft(snapshot);

  const reopened = await mountHarness(scope());
  expect(reopened.getLatest().draft).toEqual(buildDraft("first\n\nnext"));
  await reopened.unmount();
});

test("text that comes after the move goes to the session with the text that it had", async () => {
  const drafts = createTestDraftStore();
  const chat = openTaskChat(drafts);
  const chatDraft = drafts.openMemoryDraft("workspace-1", "planner");
  const session = createWorkspaceSessionChatDraftPersistence(drafts, "workspace-1", "session-1");
  session.set(buildDraft("newer text"));
  const harness = await mountHarness({ key: "planner", persistence: chat });
  await harness.run((state) => state.commitDraft(buildDraft("next")));
  await harness.run(() => drafts.move(chatDraft, STARTED_SESSION));
  const joined = buildDraft("newer text\n\nnext");
  expect(harness.getLatest().draft).toEqual(joined);
  const typed = buildDraft("newer text\n\nnext, please");
  await harness.run((state) => state.commitDraft(typed));
  expect(session.hydrate()).toEqual(typed);
  await harness.unmount();
  await drafts.dispose();
});

test("a failed start gives a new session its message once and keeps the next message apart", async () => {
  const drafts = createTestDraftStore();
  const newSessions = createNewWorkspaceSessionDraftStore({
    storage: createMemoryClientStorage(),
    chatDrafts: drafts,
  });
  const { id } = newSessions.createDraft("workspace-1");
  const original = newSessions.composerPersistence(id);
  const next = createWorkspaceSessionChatDraftPersistence(drafts, "workspace-1", id);
  const originalScope = { key: original.targetKey, persistence: original };
  const harness = await mountHarness(originalScope);
  try {
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    const message = {
      ...buildDraft("start"),
      attachments: [createComposerAttachment({ name: "brief.pdf", kind: "pdf", file }, "file-1")],
    };
    await harness.run((state) => state.commitDraft(message));
    const { draft } = harness.getLatest();
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(draft);
    await harness.run((state) => {
      state.clearSubmittedDraft(snapshot);
      state.setDisplayedDraft(createEmptyComposerDraft());
    });
    await harness.update({ scope: { key: next.targetKey, persistence: next } });
    await harness.run((state) => state.commitDraft(buildDraft("follow-up")));

    await harness.run((state) => state.restoreSubmittedDraft(snapshot));
    await harness.update({ scope: originalScope });

    expect(harness.getLatest().draft).toEqual(message);
    expect(original.hydrate()).toEqual(message);
    expect(next.hydrate()).toEqual(buildDraft("follow-up"));
  } finally {
    await harness.unmount();
    newSessions.dispose();
    drafts.dispose();
  }
});

test("a late failure keeps the text that the user wrote after the chat opened again", async () => {
  const drafts = createTestDraftStore();
  const persistence = () =>
    createWorkspaceSessionChatDraftPersistence(drafts, "workspace-1", "session-1");
  const scope = () => ({ key: "session-1", persistence: persistence() });
  const first = await mountHarness(scope());
  const send = async (harness: typeof first, text: string) => {
    const draft = buildDraft(text);
    await harness.run((state) => state.commitDraft(draft));
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(draft);
    await harness.run((state) => {
      state.clearSubmittedDraft(snapshot);
      state.setDisplayedDraft(createEmptyComposerDraft());
    });
    return snapshot;
  };
  const sent = await send(first, "first");
  const { restoreSubmittedDraft } = first.getLatest();
  await first.unmount();

  const second = await mountHarness(scope());
  try {
    const later = await send(second, "second");
    await second.run((state) => state.commitDraft(buildDraft("new unsent text")));
    // The sends fail in another order than the one of the user.
    await second.run(() => restoreSubmittedDraft(sent));
    await second.run((state) => state.restoreSubmittedDraft(later));
    const expected = buildDraft("first\n\nsecond\n\nnew unsent text");
    expect(second.getLatest().draft).toEqual(expected);
    expect(persistence().hydrate()).toEqual(expected);
  } finally {
    await second.unmount();
    drafts.dispose();
  }
});

test.each(["unchanged", "new input", "cleared", "resubmitted"] as const)(
  "retains a canceled persisted draft after changing scope: %s",
  async (laterEdit) => {
    const first = createFakePersistence();
    const second = createFakePersistence(buildDraft("other session"));
    const origin = { key: "persisted-origin", persistence: first.adapter };
    const destination = { key: "persisted-destination", persistence: second.adapter };
    const harness = await mountHarness(origin);
    const submitted = buildDraft("unsent attachment message");
    await harness.run((state) => state.commitDraft(submitted));
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(submitted);
    await harness.run((state) => {
      state.clearSubmittedDraft(snapshot);
      state.setDisplayedDraft(createEmptyComposerDraft());
    });
    await harness.update({ scope: destination });
    if (laterEdit !== "unchanged") {
      await harness.update({ scope: origin });
      await harness.run((state) => state.commitDraft(buildDraft("new input")));
      if (laterEdit === "cleared") {
        await harness.run((state) => state.commitDraft(createEmptyComposerDraft()));
      } else if (laterEdit === "resubmitted") {
        const newer = harness.getLatest().createSubmittedDraftSnapshot(buildDraft("new input"));
        await harness.run((state) => {
          state.clearSubmittedDraft(newer);
          state.setDisplayedDraft(createEmptyComposerDraft());
        });
      }
      await harness.update({ scope: destination });
    }
    const expected =
      laterEdit === "new input" ? buildDraft("unsent attachment message\n\nnew input") : submitted;
    await harness.run((state) => state.restoreSubmittedDraft(snapshot));
    expect(harness.getLatest().draft).toEqual(buildDraft("other session"));
    expect(second.readDraft()).toEqual(buildDraft("other session"));
    expect(first.readDraft()).toEqual(expected);
    await harness.update({ scope: origin });
    expect(harness.getLatest().draft).toEqual(expected);
    await harness.unmount();
  },
);

test.each([false, true])(
  "puts an unsent message back before a text of another adapter: %s",
  async (newerWrite) => {
    const identity = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "draft-recovery-test",
      externalSessionId: crypto.randomUUID(),
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
    };
    const taskId = "task-recovery";
    const drafts = createTestDraftStore();
    const persistence = createScopedChatDraftPersistence(drafts, identity, taskId);
    const scope = { key: "persisted-source", persistence };
    const harness = await mountHarness(scope);
    try {
      const submitted = buildDraft("unsent text");
      await harness.run((state) => state.commitDraft(submitted));
      const snapshot = harness.getLatest().createSubmittedDraftSnapshot(submitted);
      await harness.run((state) => {
        state.clearSubmittedDraft(snapshot);
        state.setDisplayedDraft(createEmptyComposerDraft());
      });
      expect(persistence.readVersion()).toBeNull();
      await harness.update({
        scope: { key: "another-session", persistence: createMemoryDraftPersistence() },
      });
      if (newerWrite) drafts.set(identity, taskId, buildDraft("external edit"));
      await harness.run((state) => state.restoreSubmittedDraft(snapshot));
      await persistence.flush();
      const expected = newerWrite ? buildDraft("unsent text\n\nexternal edit") : submitted;
      expect(persistence.hydrate()).toEqual(expected);
      expect(draftHasMeaningfulContent(harness.getLatest().draft)).toBe(false);
      await harness.update({ scope });
      expect(harness.getLatest().draft).toEqual(expected);
    } finally {
      await harness.unmount();
      drafts.dispose();
    }
  },
);

test("restores external workspace session draft writes into a mounted composer without echoing local commits", async () => {
  const drafts = createTestDraftStore();
  const persistence = createWorkspaceSessionChatDraftPersistence(drafts, "ws-1", "saved-1");
  const externalEvents = mock(() => {});
  const stopExternal = persistence.subscribeExternalChange?.(externalEvents);
  const harness = await mountHarness({ key: persistence.targetKey, persistence });
  try {
    expect(draftHasMeaningfulContent(harness.getLatest().draft)).toBe(false);

    const recovered = buildDraft("Recovered first message");
    await harness.run(() => {
      drafts.set({ workspaceId: "ws-1", workspaceSessionId: "saved-1" }, null, recovered);
    });
    expect(harness.getLatest().draft).toEqual(recovered);
    expect(externalEvents).toHaveBeenCalledTimes(1);

    const edited = buildDraft("User edited message");
    await harness.run((state) => {
      state.commitDraft(edited);
    });
    expect(harness.getLatest().draft).toEqual(edited);
    expect(externalEvents).toHaveBeenCalledTimes(1);
  } finally {
    stopExternal?.();
    await harness.unmount();
    drafts.dispose();
  }
});

test("keeps a terminal excerpt that comes during a send, also when the message comes back", async () => {
  const drafts = createTestDraftStore();
  const persistence = createAgentStudioChatDraftPersistence({
    drafts,
    workspaceId: "ws-1",
    taskId: "task-1",
    session: {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "sess-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktree",
    },
  });
  const scope = { key: persistence.targetKey, persistence };
  const harness = await mountHarness(scope);
  try {
    const initial = appendTerminalExcerptToDraft(
      buildDraft("Check this"),
      { terminalName: "vitest", firstRow: 4, lastRow: 6, text: "FAIL" },
      "excerpt-initial",
    );
    await harness.run((state) => state.commitDraft(initial));
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(initial);
    await harness.run((state) => {
      state.clearSubmittedDraft(snapshot);
      state.setDisplayedDraft(createEmptyComposerDraft());
    });

    // Recovering without newer edits restores the structured excerpt ID and source.
    await harness.run((state) => state.restoreSubmittedDraft(snapshot));
    expect(harness.getLatest().draft).toEqual(initial);

    // A second send followed by an external terminal excerpt add keeps the excerpt when the message comes back.
    const secondSnapshot = harness.getLatest().createSubmittedDraftSnapshot(initial);
    await harness.run((state) => {
      state.clearSubmittedDraft(secondSnapshot);
      state.setDisplayedDraft(createEmptyComposerDraft());
    });
    await harness.run(() => {
      persistence.updateExternal?.((current) =>
        appendTerminalExcerptToDraft(
          current,
          { terminalName: "Shell", firstRow: 10, lastRow: 10, text: "newer error" },
          "excerpt-newer",
        ),
      );
    });
    expect(
      harness
        .getLatest()
        .draft.segments.some(
          (segment) => segment.kind === "terminal_excerpt" && segment.id === "excerpt-newer",
        ),
    ).toBe(true);

    await harness.run((state) => state.restoreSubmittedDraft(secondSnapshot));
    expect(
      harness
        .getLatest()
        .draft.segments.some(
          (segment) => segment.kind === "terminal_excerpt" && segment.id === "excerpt-newer",
        ),
    ).toBe(true);
    expect(
      harness
        .getLatest()
        .draft.segments.some(
          (segment) => segment.kind === "terminal_excerpt" && segment.id === "excerpt-initial",
        ),
    ).toBe(true);

    // The same holds for a scope that no longer shows.
    const thirdSnapshot = harness.getLatest().createSubmittedDraftSnapshot(initial);
    await harness.run((state) => {
      state.clearSubmittedDraft(thirdSnapshot);
      state.setDisplayedDraft(createEmptyComposerDraft());
    });
    const otherScope = { key: "other-scope", persistence: createMemoryDraftPersistence() };
    await harness.update({ scope: otherScope });
    persistence.updateExternal?.((current) =>
      appendTerminalExcerptToDraft(
        current,
        { terminalName: "Shell", firstRow: 12, lastRow: 12, text: "unmounted add" },
        "excerpt-unmounted",
      ),
    );
    await harness.run((state) => state.restoreSubmittedDraft(thirdSnapshot));
    expect(
      persistence!
        .hydrate()
        .segments.filter((segment) => segment.kind === "terminal_excerpt")
        .map((segment) => segment.id),
    ).toEqual(["excerpt-initial", "excerpt-unmounted"]);
  } finally {
    await harness.unmount();
    drafts.dispose();
  }
});
