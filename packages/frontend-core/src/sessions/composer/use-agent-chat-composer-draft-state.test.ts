import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import { createAppVisibilityFake } from "../../test-support/app-visibility-fake";
import { createHookHarness } from "../../test-support/react-hook-harness";
import {
  type AgentChatComposerDraft,
  appendTerminalExcerptToDraft,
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
import { createMemoryClientStorage } from "../../platform/client-storage";
import { toAgentChatDraftStorageKey } from "../../drafts/agent-chat-draft-storage";
import { useAgentChatComposerDraftState } from "./use-agent-chat-composer-draft-state";
import { createWorkspaceSessionChatDraftPersistence } from "./workspace-session-chat-draft";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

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
      persistence: null,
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

    const otherScope = { key: "repository-chat:conversation/43", persistence: null };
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

  test("adopts persistence for the same key and hydrates an empty in-memory draft", async () => {
    const persistence = createFakePersistence(buildDraft("persisted"));
    const harness = await mountHarness({
      key: "conversation:late-persistence",
      persistence: null,
    });

    await harness.update({
      scope: {
        key: "conversation:late-persistence",
        persistence: persistence.adapter,
      },
    });

    expect(harness.getLatest().draft.segments[0]).toEqual(
      expect.objectContaining({ text: "persisted" }),
    );
    await harness.run((value) => {
      value.commitDraft(buildDraft("updated"));
    });
    expect(persistence.readDraft().segments[0]).toEqual(
      expect.objectContaining({ text: "updated" }),
    );

    hideClient();
    expect(persistence.adapter.flush).toHaveBeenCalledTimes(1);
    await harness.unmount();
    expect(persistence.adapter.flush).toHaveBeenCalledTimes(2);
  });

  test("persists newer in-memory input when adding persistence for the same key", async () => {
    const persistence = createFakePersistence(buildDraft("older persisted draft"));
    const harness = await mountHarness({
      key: "conversation:late-persistence",
      persistence: null,
    });

    await harness.run((value) => {
      value.commitDraft(buildDraft("newer in-memory input"));
    });
    await harness.update({
      scope: {
        key: "conversation:late-persistence",
        persistence: persistence.adapter,
      },
    });

    expect(harness.getLatest().draft.segments[0]).toEqual(
      expect.objectContaining({ text: "newer in-memory input" }),
    );
    expect(persistence.readDraft().segments[0]).toEqual(
      expect.objectContaining({ text: "newer in-memory input" }),
    );

    await harness.unmount();
    expect(persistence.adapter.flush).toHaveBeenCalledTimes(1);
  });

  test("keeps newer input when replacing persistence for the same key", async () => {
    const first = createFakePersistence();
    const second = createFakePersistence(buildDraft("older persisted draft"));
    const harness = await mountHarness({
      key: "conversation:replacement",
      persistence: first.adapter,
    });

    await harness.run((value) => {
      value.commitDraft(buildDraft("newer input"));
    });
    await harness.update({
      scope: {
        key: "conversation:replacement",
        persistence: second.adapter,
      },
    });

    expect(first.adapter.flush).toHaveBeenCalledTimes(1);
    expect(harness.getLatest().draft.segments[0]).toEqual(
      expect.objectContaining({ text: "newer input" }),
    );
    expect(second.readDraft().segments[0]).toEqual(
      expect.objectContaining({ text: "newer input" }),
    );

    let snapshot: ReturnType<HookResult["createSubmittedDraftSnapshot"]> | null = null;
    await harness.run((value) => {
      const updatedDraft = buildDraft("replacement updated");
      value.commitDraft(updatedDraft);
      snapshot = value.createSubmittedDraftSnapshot(updatedDraft);
    });
    expect(second.readDraft().segments[0]).toEqual(
      expect.objectContaining({ text: "replacement updated" }),
    );

    await harness.run((value) => {
      if (!snapshot) {
        throw new Error("Expected submitted draft snapshot.");
      }
      value.clearSubmittedDraft(snapshot);
      value.setDisplayedDraft(createEmptyComposerDraft());
    });
    await harness.run((value) => {
      if (!snapshot) {
        throw new Error("Expected submitted draft snapshot.");
      }
      value.restoreSubmittedDraft(snapshot);
    });
    expect(first.clear).not.toHaveBeenCalled();
    expect(second.clear).toHaveBeenCalledWith({ onlyIfVersion: 2 });
    expect(second.readDraft().segments[0]).toEqual(
      expect.objectContaining({ text: "replacement updated" }),
    );

    await harness.unmount();
    expect(first.adapter.flush).toHaveBeenCalledTimes(1);
    expect(second.adapter.flush).toHaveBeenCalledTimes(1);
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
    let snapshot: ReturnType<HookResult["createSubmittedDraftSnapshot"]> | null = null;

    await harness.run((value) => {
      value.commitDraft(buildDraft("submitted"));
      snapshot = value.createSubmittedDraftSnapshot(buildDraft("submitted"));
      value.commitDraft(buildDraft("new input"));
    });
    await harness.run((value) => {
      if (!snapshot) {
        throw new Error("Expected submitted draft snapshot.");
      }
      value.clearSubmittedDraft(snapshot);
    });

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
    let snapshot: ReturnType<HookResult["createSubmittedDraftSnapshot"]> | null = null;

    await harness.run((value) => {
      value.commitDraft(submittedDraft);
      snapshot = value.createSubmittedDraftSnapshot(submittedDraft);
      value.setDisplayedDraft(createEmptyComposerDraft());
    });
    await harness.run((value) => {
      if (!snapshot) {
        throw new Error("Expected submitted draft snapshot.");
      }
      value.restoreSubmittedDraft(snapshot);
    });

    expect(harness.getLatest().draft.segments[0]).toEqual(
      expect.objectContaining({ text: "restore me" }),
    );
    expect(persistence.readDraft().segments[0]).toEqual(
      expect.objectContaining({ text: "restore me" }),
    );
    await harness.unmount();
  });

  test("keeps new input instead of restoring an older submitted draft", async () => {
    const persistence = createFakePersistence();
    const harness = await mountHarness({
      key: "conversation:new-input",
      persistence: persistence.adapter,
    });
    const submittedDraft = buildDraft("submitted");
    let snapshot: ReturnType<HookResult["createSubmittedDraftSnapshot"]> | null = null;

    await harness.run((value) => {
      value.commitDraft(submittedDraft);
      snapshot = value.createSubmittedDraftSnapshot(submittedDraft);
      value.setDisplayedDraft(createEmptyComposerDraft());
      value.commitDraft(buildDraft("new input"));
    });
    await harness.run((value) => {
      if (!snapshot) {
        throw new Error("Expected submitted draft snapshot.");
      }
      value.restoreSubmittedDraft(snapshot);
    });

    expect(harness.getLatest().draft.segments[0]).toEqual(
      expect.objectContaining({ text: "new input" }),
    );
    await harness.unmount();
  });

  test("ignores a late restore for a no-longer-active identity", async () => {
    const first = createFakePersistence();
    const second = createFakePersistence();
    const harness = await mountHarness({
      key: "conversation:first",
      persistence: first.adapter,
    });
    const submittedDraft = buildDraft("first submission");
    let snapshot: ReturnType<HookResult["createSubmittedDraftSnapshot"]> | null = null;

    await harness.run((value) => {
      value.commitDraft(submittedDraft);
      snapshot = value.createSubmittedDraftSnapshot(submittedDraft);
      value.setDisplayedDraft(createEmptyComposerDraft());
    });
    await harness.update({
      scope: {
        key: "conversation:second",
        persistence: second.adapter,
      },
    });
    await harness.run((value) => {
      if (!snapshot) {
        throw new Error("Expected submitted draft snapshot.");
      }
      value.restoreSubmittedDraft(snapshot);
    });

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

test("keeps first-message recovery pending for the exact created session", async () => {
  const harness = await mountHarness({ key: "new", persistence: null });
  const draft = buildDraft("retry first message");
  const snapshot = harness.getLatest().createSubmittedDraftSnapshot(draft);
  await harness.update({ scope: { key: "other-task", persistence: null } });
  await harness.run((state) =>
    state.restoreSubmittedDraft(snapshot, {
      kind: "recover_draft",
      originKey: "new",
      recoveryKey: "created",
      error: new Error("failed"),
    }),
  );
  expect(draftHasMeaningfulContent(harness.getLatest().draft)).toBe(false);
  await harness.update({ scope: { key: "created", persistence: null } });
  expect(harness.getLatest().draft).toEqual(draft);
  await harness.unmount();
});

test("first-message recovery does not overwrite newer session input", async () => {
  const persistence = createFakePersistence(buildDraft("newer input"));
  const harness = await mountHarness({ key: "new", persistence: null });
  const snapshot = harness.getLatest().createSubmittedDraftSnapshot(buildDraft("old input"));
  await harness.run((state) =>
    state.restoreSubmittedDraft(snapshot, {
      kind: "recover_draft",
      originKey: "new",
      recoveryKey: "created",
      error: new Error("failed"),
    }),
  );
  await harness.update({ scope: { key: "created", persistence: persistence.adapter } });
  expect(harness.getLatest().draft).toEqual(buildDraft("newer input"));
  await harness.unmount();
});

test.each(["current", "pending"] as const)(
  "stores %s first-message recovery before page hide and remount",
  async (timing) => {
    const persistence = createFakePersistence();
    const scope = { key: "created", persistence: persistence.adapter };
    const harness = await mountHarness({ key: "new", persistence: null });
    const draft = buildDraft("retry first message");
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(draft);
    if (timing === "current") await harness.update({ scope });
    await harness.run((state) => {
      state.restoreSubmittedDraft(snapshot, {
        kind: "recover_draft",
        originKey: "new",
        recoveryKey: "created",
        error: new Error("failed"),
      });
    });
    if (timing === "pending") await harness.update({ scope });
    expect(harness.getLatest().draft).toEqual(draft);
    expect(persistence.readDraft()).toEqual(draft);
    hideClient();
    expect(persistence.adapter.flush).toHaveBeenCalled();
    await harness.unmount();

    const remounted = await mountHarness(scope);
    expect(remounted.getLatest().draft).toEqual(draft);
    await remounted.unmount();
  },
);

test.each([
  { action: "edit", persisted: true },
  { action: "clear", persisted: true },
  { action: "resubmit", persisted: true },
  { action: "edit", persisted: false },
  { action: "clear", persisted: false },
  { action: "resubmit", persisted: false },
] as const)(
  "does not restore an old recovery after $action and navigation with persisted=$persisted",
  async ({ action, persisted }) => {
    const persistence = persisted ? createFakePersistence().adapter : null;
    const scope = { key: "created", persistence };
    const harness = await mountHarness({ key: "new", persistence: null });
    const draft = buildDraft("old recovery");
    const snapshot = harness.getLatest().createSubmittedDraftSnapshot(draft);
    await harness.update({ scope });
    await harness.run((state) => {
      state.restoreSubmittedDraft(snapshot, {
        kind: "recover_draft",
        originKey: "new",
        recoveryKey: "created",
        error: new Error("failed"),
      });
    });
    const expected = action === "edit" ? buildDraft("new input") : createEmptyComposerDraft();
    await harness.run((state) => {
      if (action === "resubmit") {
        state.clearSubmittedDraft(state.createSubmittedDraftSnapshot(state.draft));
        state.setDisplayedDraft(expected);
      } else {
        state.commitDraft(expected);
      }
    });
    await harness.update({ scope: { key: "other", persistence: null } });
    await harness.update({ scope });
    if (action === "edit") expect(harness.getLatest().draft).toEqual(expected);
    else expect(draftHasMeaningfulContent(harness.getLatest().draft)).toBe(false);
    await harness.unmount();
  },
);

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
    const expected = laterEdit === "unchanged" ? submitted : first.readDraft();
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
  "restores the cleared store version unless another adapter writes: %s",
  async (newerWrite) => {
    const identity = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "draft-recovery-test",
      externalSessionId: crypto.randomUUID(),
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
    };
    const taskId = "task-recovery";
    const drafts = createAgentChatDraftStore({
      storage: createMemoryClientStorage(),
      stageAttachment: async (file) => {
        throw new Error(`The test draft store cannot stage '${file.name}'.`);
      },
    });
    const persistence: AgentChatDraftPersistence = {
      targetKey: toAgentChatDraftStorageKey(identity),
      hydrate: () => drafts.hydrate(identity, taskId),
      set: (draft) => drafts.set(identity, taskId, draft),
      readVersion: () => drafts.readVersion(identity),
      clear: (options) => drafts.clear(identity, options),
      flush: () => drafts.flush(identity),
    };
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
      await harness.update({ scope: { key: "another-session", persistence: null } });
      if (newerWrite) drafts.set(identity, taskId, buildDraft("external edit"));
      await harness.run((state) => state.restoreSubmittedDraft(snapshot));
      await persistence.flush();
      const expected = newerWrite ? buildDraft("external edit") : submitted;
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
  const drafts = createAgentChatDraftStore({
    storage: createMemoryClientStorage(),
    stageAttachment: async (file) => {
      throw new Error(`The test draft store cannot stage '${file.name}'.`);
    },
  });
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

test("restores terminal excerpts on failed send and prevents stale recovery from overwriting newer external adds", async () => {
  const drafts = createAgentChatDraftStore({
    storage: createMemoryClientStorage(),
    stageAttachment: async (file) => {
      throw new Error(`The test draft store cannot stage '${file.name}'.`);
    },
  });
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
  expect(persistence).not.toBeNull();
  const scope = { key: persistence!.targetKey, persistence: persistence! };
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
    await harness.run((state) =>
      state.restoreSubmittedDraft(snapshot, {
        kind: "recover_draft",
        originKey: scope.key,
        recoveryKey: scope.key,
        error: new Error("network failed"),
      }),
    );
    expect(harness.getLatest().draft).toEqual(initial);

    // A second send followed by an external terminal excerpt add must not be clobbered by stale recovery.
    const secondSnapshot = harness.getLatest().createSubmittedDraftSnapshot(initial);
    await harness.run((state) => {
      state.clearSubmittedDraft(secondSnapshot);
      state.setDisplayedDraft(createEmptyComposerDraft());
    });
    await harness.run(() => {
      persistence!.updateExternal?.((current) =>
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

    await harness.run((state) =>
      state.restoreSubmittedDraft(secondSnapshot, {
        kind: "recover_draft",
        originKey: scope.key,
        recoveryKey: scope.key,
        error: new Error("stale failure"),
      }),
    );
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
    ).toBe(false);

    // Even when the scope is no longer mounted (no active external subscription), readVersion guards
    // against stale recovery overwriting a newer external add.
    const thirdSnapshot = harness.getLatest().createSubmittedDraftSnapshot(initial);
    await harness.run((state) => {
      state.clearSubmittedDraft(thirdSnapshot);
      state.setDisplayedDraft(createEmptyComposerDraft());
    });
    const otherScope = { key: "other-scope", persistence: null };
    await harness.update({ scope: otherScope });
    persistence!.updateExternal?.((current) =>
      appendTerminalExcerptToDraft(
        current,
        { terminalName: "Shell", firstRow: 12, lastRow: 12, text: "unmounted add" },
        "excerpt-unmounted",
      ),
    );
    await harness.run((state) =>
      state.restoreSubmittedDraft(thirdSnapshot, {
        kind: "recover_draft",
        originKey: scope.key,
        recoveryKey: scope.key,
        error: new Error("late failure while away"),
      }),
    );
    expect(
      persistence!
        .hydrate()
        .segments.filter((segment) => segment.kind === "terminal_excerpt")
        .map((segment) => segment.id),
    ).toEqual(["excerpt-unmounted"]);
  } finally {
    await harness.unmount();
    drafts.dispose();
  }
});
