import { describe, expect, test } from "bun:test";
import type { ReusablePrompt } from "@openducktor/contracts";
import { normalizeAgentUserMessageParts } from "@openducktor/core";
import {
  appendTerminalExcerptToDraft,
  createEmptyComposerDraft,
  createFileReferenceSegment,
  createSlashCommandSegment,
  createTextSegment,
  draftHasMeaningfulContent,
  draftToUserMessageParts,
  insertTerminalExcerptInDraft,
  removeTerminalExcerptFromDraft,
  userMessagePartsToComposerDraft,
} from "../drafts/agent-chat-composer-draft";
import {
  readAgentChatDraftFromStorage,
  serializeAgentChatDraftPayload,
  toAgentChatDraftStorageKey,
  writeAgentChatDraftToStorage,
} from "../drafts/agent-chat-draft-storage";
import { createAgentChatDraftStore } from "../drafts/agent-chat-draft-store";
import { createMemoryClientStorage } from "../platform/client-storage";
import { createAgentStudioChatDraftPersistence } from "../sessions/composer/agent-studio-chat-draft";
import { createWorkspaceSessionChatDraftPersistence } from "../sessions/composer/workspace-session-chat-draft";
import {
  resolveReusablePromptDraftToUserMessageParts,
  toReusablePromptSlashCommand,
} from "../sessions/send/agent-chat-reusable-prompts";
import { draftSteerBlockedReason } from "../sessions/send/agent-chat-steering";
import { createTerminalChatBindingKey } from "./terminal-chat-target";
import {
  captureTerminalSelectionExcerpt,
  formatTerminalExcerptMessage,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
  isValidTerminalExcerpt,
  projectTerminalExcerptToText,
  splitTextWithTerminalExcerpts,
  type TerminalExcerpt,
} from "./terminal-excerpt";

describe("terminal excerpt capture and formatting", () => {
  test("converts zero-based buffer rows for linear and rectangular selections through capture", () => {
    expect(
      captureTerminalSelectionExcerpt({
        terminalName: "Shell",
        text: "abc",
        position: { start: { x: 4, y: 0 }, end: { x: 10, y: 0 } },
        mode: "linear",
      }),
    ).toEqual({ terminalName: "Shell", firstRow: 1, lastRow: 1, text: "abc" });

    expect(
      captureTerminalSelectionExcerpt({
        terminalName: "Shell",
        text: "line10\nline11\nline12\n",
        position: { start: { x: 0, y: 9 }, end: { x: 0, y: 12 } },
        mode: "linear",
      }),
    ).toEqual({
      terminalName: "Shell",
      firstRow: 10,
      lastRow: 12,
      text: "line10\nline11\nline12\n",
    });

    expect(
      captureTerminalSelectionExcerpt({
        terminalName: "Shell",
        text: "col",
        position: { start: { x: 5, y: 9 }, end: { x: 0, y: 12 } },
        mode: "rectangular",
      }),
    ).toEqual({ terminalName: "Shell", firstRow: 10, lastRow: 13, text: "col" });

    expect(
      captureTerminalSelectionExcerpt({
        terminalName: "Shell",
        text: "x",
        position: { start: { x: 3, y: 4 }, end: { x: 3, y: 4 } },
        mode: "linear",
      }),
    ).toBeNull();
  });

  test("preserves whitespace-only and exact multiline copy text, rejecting empty or invalid bounds", () => {
    expect(
      captureTerminalSelectionExcerpt({
        terminalName: "vitest",
        text: "",
        position: { start: { x: 0, y: 0 }, end: { x: 5, y: 0 } },
        mode: "linear",
      }),
    ).toBeNull();

    const whitespaceExcerpt = captureTerminalSelectionExcerpt({
      terminalName: "Shell",
      text: "   \n  ",
      position: { start: { x: 0, y: 20 }, end: { x: 2, y: 21 } },
      mode: "linear",
    });
    expect(whitespaceExcerpt).toEqual({
      terminalName: "Shell",
      firstRow: 21,
      lastRow: 22,
      text: "   \n  ",
    });

    expect(
      isValidTerminalExcerpt({ terminalName: "Shell", firstRow: 1, lastRow: 2, text: "ok" }),
    ).toBe(true);
    expect(
      isValidTerminalExcerpt({ terminalName: "Shell", firstRow: 0, lastRow: 2, text: "ok" }),
    ).toBe(false);
    expect(
      isValidTerminalExcerpt({ terminalName: "Shell", firstRow: 4, lastRow: 2, text: "ok" }),
    ).toBe(false);
    expect(
      isValidTerminalExcerpt({ terminalName: "Shell", firstRow: 1, lastRow: 1, text: "" }),
    ).toBe(false);
  });

  test("formats row ranges, chooses a safe fence, and derives compact deterministic binding keys", () => {
    expect(formatTerminalExcerptRowRange(7, 7)).toBe("line 7");
    expect(formatTerminalExcerptRowRange(7, 11)).toBe("lines 7-11");
    expect(formatTerminalExcerptSource({ terminalName: "build", firstRow: 4, lastRow: 8 })).toBe(
      "build (lines 4-8)",
    );

    const projected = projectTerminalExcerptToText({
      terminalName: "term ```` name\nnext",
      firstRow: 2,
      lastRow: 4,
      text: "\n```ts\nconst x = 1;\n```\n",
    });
    expect(projected).toBe(
      "Terminal output: term ```` name next (lines 2-4)\n`````\n\n```ts\nconst x = 1;\n```\n\n`````",
    );

    const keyA = createTerminalChatBindingKey(["1", "a".repeat(200), "term-1"]);
    const keyB = createTerminalChatBindingKey(["1", "a".repeat(200), "term-2"]);
    expect(keyA.length).toBeLessThan(32);
    expect(keyA).toBe(createTerminalChatBindingKey(["1", "a".repeat(200), "term-1"]));
    expect(keyA).not.toBe(keyB);
  });
});

describe("terminal excerpt draft editing, projection, and reusable prompts", () => {
  const sampleExcerpt: TerminalExcerpt = {
    terminalName: "vitest",
    firstRow: 12,
    lastRow: 14,
    text: "  Error: boom\n  at test.ts:12\n",
  };

  test("appends and removes excerpts independently while preserving text, chips, and attachments", () => {
    const fileSegment = createFileReferenceSegment(
      { id: "file-1", path: "src/app.ts", name: "app.ts", kind: "code" },
      "seg-file",
    );
    const initial = {
      segments: [
        createTextSegment("   ", "seg-space"),
        fileSegment,
        createTextSegment("  ", "seg-tail"),
      ],
      attachments: [
        { id: "att-1", name: "shot.png", kind: "image" as const, path: "/tmp/shot.png" },
      ],
    };

    const withFirst = appendTerminalExcerptToDraft(initial, sampleExcerpt, "excerpt-1");
    const withSecond = appendTerminalExcerptToDraft(withFirst, sampleExcerpt, "excerpt-2");

    expect(withSecond.attachments).toEqual(initial.attachments);
    expect(
      withSecond.segments
        .filter((segment) => segment.kind === "terminal_excerpt")
        .map((segment) => segment.id),
    ).toEqual(["excerpt-1", "excerpt-2"]);
    expect(withSecond.segments.some((segment) => segment.kind === "file_reference")).toBe(true);

    // Invalid excerpts are ignored without mutating the draft reference.
    expect(
      appendTerminalExcerptToDraft(withSecond, { ...sampleExcerpt, firstRow: 5, lastRow: 2 }),
    ).toBe(withSecond);

    const afterRemovingFirst = removeTerminalExcerptFromDraft(withSecond, "excerpt-1");
    expect(
      afterRemovingFirst.segments
        .filter((segment) => segment.kind === "terminal_excerpt")
        .map((segment) => segment.id),
    ).toEqual(["excerpt-2"]);
    expect(afterRemovingFirst.attachments).toEqual(initial.attachments);

    const afterRemovingAll = removeTerminalExcerptFromDraft(afterRemovingFirst, "excerpt-2");
    expect(
      afterRemovingAll.segments.filter((segment) => segment.kind === "terminal_excerpt"),
    ).toEqual([]);
  });

  test("inserts an excerpt at a remembered cursor offset with clean spacing and falls back to end when stale", () => {
    const mid = insertTerminalExcerptInDraft(
      { segments: [createTextSegment("Why did fail?", "seg-0")], attachments: [] },
      sampleExcerpt,
      { segmentId: "seg-0", offset: 7 },
      "ex-mid",
    );
    expect(mid?.draft.segments.map((s) => (s.kind === "text" ? s.text : s.id))).toEqual([
      "Why did ",
      "ex-mid",
      " fail?",
    ]);
    const trailingSegmentId = mid?.draft.segments[2]?.id;
    expect(trailingSegmentId).toBeDefined();
    expect(mid?.focusTarget).toEqual({
      segmentId: trailingSegmentId ?? "",
      offset: 0,
    });

    const atStart = insertTerminalExcerptInDraft(
      { segments: [createTextSegment("fail?", "seg-0")], attachments: [] },
      sampleExcerpt,
      { segmentId: "seg-0", offset: 0 },
      "ex-start",
    );
    expect(atStart?.draft.segments.map((s) => (s.kind === "text" ? s.text : s.id))).toEqual([
      "",
      "ex-start",
      " fail?",
    ]);

    const staleFallback = insertTerminalExcerptInDraft(
      { segments: [createTextSegment("Hello", "seg-0")], attachments: [] },
      sampleExcerpt,
      { segmentId: "missing-segment", offset: 2 },
      "ex-end",
    );
    expect(staleFallback?.draft.segments.map((s) => (s.kind === "text" ? s.text : s.id))).toEqual([
      "Hello ",
      "ex-end",
      "",
    ]);
  });

  test("treats a standalone whitespace-only excerpt as sendable and preserves its exact text through normalization", () => {
    const draft = appendTerminalExcerptToDraft(
      createEmptyComposerDraft(),
      { terminalName: "Shell", firstRow: 1, lastRow: 1, text: "   \t  " },
      "excerpt-space",
    );

    expect(draftHasMeaningfulContent(draft)).toBe(true);

    const parts = draftToUserMessageParts(draft);
    expect(parts).toEqual([
      {
        kind: "text",
        text: "<terminal_excerpt>\nTerminal output: Shell (line 1)\n```\n   \t  \n```\n</terminal_excerpt>",
      },
    ]);
    expect(normalizeAgentUserMessageParts(parts)).toEqual(parts);

    const cleared = removeTerminalExcerptFromDraft(draft, "excerpt-space");
    expect(draftHasMeaningfulContent(cleared)).toBe(false);
  });

  test("projects inline excerpts in reading order and splits sent messages verbatim", () => {
    const excerpt: TerminalExcerpt = {
      terminalName: "build",
      firstRow: 1,
      lastRow: 1,
      text: "ERR",
    };
    const expectedBlock = formatTerminalExcerptMessage(excerpt);

    const plainParts = draftToUserMessageParts(
      appendTerminalExcerptToDraft({ segments: [createTextSegment("Why?")] }, excerpt, "e1"),
    );
    expect(plainParts).toEqual([{ kind: "text", text: `Why? ${expectedBlock}` }]);

    const rebuilt = userMessagePartsToComposerDraft([
      { kind: "text", text: `Why? ${expectedBlock} please` },
    ]);
    expect(
      rebuilt.segments.map((segment) => {
        if (segment.kind === "terminal_excerpt") return segment.excerpt;
        return segment.kind === "text" ? segment.text : segment.kind;
      }),
    ).toEqual(["Why? ", excerpt, " please"]);

    const spacedParts = draftToUserMessageParts(
      appendTerminalExcerptToDraft({ segments: [createTextSegment("Why?\n")] }, excerpt, "e1"),
    );
    expect(spacedParts).toEqual([{ kind: "text", text: `Why?\n${expectedBlock}` }]);

    const trickyFirst: TerminalExcerpt = {
      terminalName: "Shell (run 1)",
      firstRow: 10,
      lastRow: 14,
      text: "\r\n```ts\n</terminal_excerpt>\n<terminal_excerpt>\n  spaced\r\n",
    };
    const trickySecond: TerminalExcerpt = {
      terminalName: "vitest",
      firstRow: 3,
      lastRow: 3,
      text: "   \t  ",
    };
    const sentText = `Compare ${formatTerminalExcerptMessage(trickyFirst)} with ${formatTerminalExcerptMessage(trickySecond)} please`;
    expect(splitTextWithTerminalExcerpts(sentText)).toEqual([
      { kind: "text", text: "Compare " },
      { kind: "terminal_excerpt", excerpt: trickyFirst },
      { kind: "text", text: " with " },
      { kind: "terminal_excerpt", excerpt: trickySecond },
      { kind: "text", text: " please" },
    ]);
    expect(splitTextWithTerminalExcerpts("Plain message without excerpts")).toEqual([
      { kind: "text", text: "Plain message without excerpts" },
    ]);
    expect(
      splitTextWithTerminalExcerpts("<terminal_excerpt>\nnot a valid header\n</terminal_excerpt>"),
    ).toEqual([
      { kind: "text", text: "<terminal_excerpt>\nnot a valid header\n</terminal_excerpt>" },
    ]);
  });

  test("expands reusable prompt arguments with terminal excerpts literally without $-substitution bugs", () => {
    const prompt: ReusablePrompt = {
      id: "prompt-debug",
      name: "debug",
      description: "Debug output",
      content: "Investigate:\n$ARGUMENTS\nDone.",
    };
    const slashSegment = createSlashCommandSegment(toReusablePromptSlashCommand(prompt), "seg-cmd");
    const dollarText = "matched $& and $$ and $1 and $'";
    const draft = appendTerminalExcerptToDraft(
      {
        segments: [
          createTextSegment("", "seg-0"),
          slashSegment,
          createTextSegment(" check this", "seg-1"),
        ],
        attachments: [],
      },
      {
        terminalName: "build",
        firstRow: 5,
        lastRow: 5,
        text: dollarText,
      },
      "excerpt-dollar",
    );

    const parts = resolveReusablePromptDraftToUserMessageParts(draft, [prompt]);
    expect(parts).toEqual([
      {
        kind: "text",
        text: `Investigate:\ncheck this <terminal_excerpt>\nTerminal output: build (line 5)\n\`\`\`\n${dollarText}\n\`\`\`\n</terminal_excerpt>\nDone.`,
      },
    ]);
    expect(
      draftSteerBlockedReason(draft, {
        steerBlockedReason: null,
        runningTurnModel: null,
      }),
    ).toBeNull();
  });
});

describe("terminal excerpt storage persistence and atomic external updates", () => {
  test("round-trips inline terminal excerpts in draft storage and rejects invalid rows", () => {
    const storage = createMemoryClientStorage();
    const identity = { workspaceId: "ws-1", workspaceSessionId: "chat-1" } as const;
    const now = new Date("2026-12-03T12:00:00.000Z");

    const plainSerialized = serializeAgentChatDraftPayload({
      identity,
      taskId: null,
      draft: { segments: [createTextSegment("hello")], attachments: [] },
      updatedAt: now.toISOString(),
    });
    expect(plainSerialized.status).toBe("serialized");
    if (plainSerialized.status === "serialized") {
      expect(Object.keys(JSON.parse(plainSerialized.payload).draft)).toEqual([
        "segments",
        "attachments",
      ]);
    }

    const draft = appendTerminalExcerptToDraft(
      { segments: [createTextSegment("Why did this fail?")], attachments: [] },
      {
        terminalName: "vitest",
        firstRow: 10,
        lastRow: 12,
        text: "\nFAIL src/a.test.ts\n  expected true\n",
      },
      "excerpt-stored-1",
    );

    const writeResult = writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: null,
      draft,
      updatedAt: now.toISOString(),
    });
    expect(writeResult.status).toBe("serialized");

    const readResult = readAgentChatDraftFromStorage({ storage, identity, now });
    expect(readResult.status).toBe("restored");
    if (readResult.status === "restored") {
      expect(
        readResult.value.draft.segments.filter((segment) => segment.kind === "terminal_excerpt"),
      ).toEqual([
        {
          id: "excerpt-stored-1",
          kind: "terminal_excerpt",
          excerpt: {
            terminalName: "vitest",
            firstRow: 10,
            lastRow: 12,
            text: "\nFAIL src/a.test.ts\n  expected true\n",
          },
        },
      ]);
    }

    const serialized = serializeAgentChatDraftPayload({
      identity,
      taskId: null,
      draft,
      updatedAt: now.toISOString(),
    });
    expect(serialized.status).toBe("serialized");
    if (serialized.status === "serialized") {
      const corrupted = serialized.payload.replace(
        '"firstRow":10,"lastRow":12',
        '"firstRow":12,"lastRow":10',
      );
      storage.setItem(toAgentChatDraftStorageKey(identity), corrupted);
      expect(readAgentChatDraftFromStorage({ storage, identity, now }).status).toBe("invalid");
    }
  });

  test("AgentChatDraftStore.update applies atomic writes, rejects no-ops, and notifies external subscribers", () => {
    const store = createAgentChatDraftStore({
      storage: createMemoryClientStorage(),
      stageAttachment: async (file) => {
        throw new Error(`Unexpected stage ${file.name}`);
      },
    });
    const studioIdentity = {
      workspaceId: "ws-1",
      externalSessionId: "sess-1",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
    };
    const studioPersistence = createAgentStudioChatDraftPersistence({
      drafts: store,
      workspaceId: "ws-1",
      taskId: "task-1",
      session: studioIdentity,
    });
    const chatPersistence = createWorkspaceSessionChatDraftPersistence(store, "ws-1", "chat-1");

    expect(studioPersistence).not.toBeNull();
    let studioExternalEvents = 0;
    let chatExternalEvents = 0;
    const unsubscribeStudio = studioPersistence?.subscribeExternalChange?.(() => {
      studioExternalEvents += 1;
    });
    const unsubscribeChat = chatPersistence.subscribeExternalChange?.(() => {
      chatExternalEvents += 1;
    });

    // No-op and null updaters return false and notify no subscriber.
    expect(store.update(studioIdentity, "task-1", () => null)).toBe(false);
    expect(store.update(studioIdentity, "task-1", (current) => current)).toBe(false);
    expect(studioExternalEvents).toBe(0);

    // Local commits do not notify subscribeExternalChange.
    studioPersistence?.set({ segments: [createTextSegment("local text")], attachments: [] });
    expect(studioExternalEvents).toBe(0);

    // Atomic store updates notify subscribers and preserve local text.
    const studioUpdated = store.update(studioIdentity, "task-1", (current) =>
      appendTerminalExcerptToDraft(
        current,
        { terminalName: "Shell", firstRow: 1, lastRow: 2, text: "err" },
        "ex-1",
      ),
    );
    expect(studioUpdated).toBe(true);
    expect(studioExternalEvents).toBe(1);
    expect(
      studioPersistence
        ?.hydrate()
        .segments.filter((segment) => segment.kind === "terminal_excerpt")
        .map((segment) => segment.id),
    ).toEqual(["ex-1"]);

    const chatUpdated = chatPersistence.updateExternal?.((current) =>
      appendTerminalExcerptToDraft(
        current,
        { terminalName: "Build", firstRow: 3, lastRow: 3, text: "warn" },
        "ex-2",
      ),
    );
    expect(chatUpdated).toBe(true);
    expect(chatExternalEvents).toBe(1);

    unsubscribeStudio?.();
    unsubscribeChat?.();
    store.dispose();
  });
});
