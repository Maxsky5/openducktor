import { describe, expect, test } from "bun:test";
import type { AgentSessionHistoryMessage, AgentSessionHistoryPage } from "@openducktor/core";
import { createAgentSessionFixture } from "../../../test-support/shared-test-fixtures";
import { createSessionMessagesState } from "./messages";
import { historyToChatMessages } from "./session-history-chat-messages";
import {
  applyLoadedSessionHistoryPage,
  prependEarlierSessionHistoryPage,
} from "./session-history-page-messages";

const makeHistoryMessage = (
  id: string,
  minute: number,
  text: string,
): AgentSessionHistoryMessage => ({
  messageId: id,
  role: "user",
  timestamp: `2026-12-20T08:${String(minute).padStart(2, "0")}:00.000Z`,
  text,
  displayParts: [],
  state: "read",
  parts: [],
});

const baseSession = () =>
  createAgentSessionFixture({
    externalSessionId: "session-1",
    historyLoadState: "loading",
    messages: createSessionMessagesState("session-1"),
    pendingQuestions: [],
  });

describe("session-history-page-messages", () => {
  test("applies tail page pagination state and server-projected pendingQuestions", () => {
    const tailPage: AgentSessionHistoryPage = {
      messages: [makeHistoryMessage("m-4", 4, "Four"), makeHistoryMessage("m-5", 5, "Five")],
      hasEarlier: true,
      nextBeforeMessageId: "m-4",
      totalMessages: 5,
      pendingQuestions: [
        {
          requestId: "q-early",
          blocking: false,
          questions: [{ question: "Continue?", header: "Confirm", options: [] }],
        },
      ],
    };

    const next = applyLoadedSessionHistoryPage(baseSession(), tailPage);
    expect(next.historyLoadState).toBe("loaded");
    expect(next.messages.items.map((item) => item.id)).toEqual(["m-4", "m-5"]);
    expect(next.historyPagination).toEqual({
      hasEarlier: true,
      nextBeforeMessageId: "m-4",
      loadingEarlier: false,
      earlierError: null,
    });
    expect(next.pendingQuestions.map((question) => question.requestId)).toEqual(["q-early"]);
  });

  test("prepends earlier pages after leading system prompts and deduplicates overlapping messages", () => {
    const withSystem = createAgentSessionFixture({
      externalSessionId: "session-1",
      historyLoadState: "loaded",
      messages: createSessionMessagesState("session-1", [
        {
          id: "history:system-prompt:session-1",
          role: "system",
          content: "System prompt:\n\nRules",
          timestamp: "2026-12-20T08:00:00.000Z",
        },
        {
          id: "m-4",
          role: "user",
          content: "Four",
          timestamp: "2026-12-20T08:04:00.000Z",
          meta: { kind: "user", state: "read" },
        },
      ]),
      historyPagination: {
        hasEarlier: true,
        nextBeforeMessageId: "m-4",
        loadingEarlier: true,
        earlierError: null,
      },
    });

    const earlierPage: AgentSessionHistoryPage = {
      messages: [
        makeHistoryMessage("m-2", 2, "Two"),
        makeHistoryMessage("m-3", 3, "Three"),
        makeHistoryMessage("m-4", 4, "Four"),
      ],
      hasEarlier: true,
      nextBeforeMessageId: "m-2",
      totalMessages: 5,
    };

    const next = prependEarlierSessionHistoryPage(withSystem, earlierPage, "m-4");
    expect(next.messages.items.map((item) => item.id)).toEqual([
      "history:system-prompt:session-1",
      "m-2",
      "m-3",
      "m-4",
    ]);
    expect(next.messages.version).toBe(withSystem.messages.version + 1);
    expect(next.historyPagination).toEqual({
      hasEarlier: true,
      nextBeforeMessageId: "m-2",
      loadingEarlier: false,
      earlierError: null,
    });
  });

  test("preserves loaded earlier cursor and completed-start state across tail refreshes", () => {
    const afterTail = applyLoadedSessionHistoryPage(baseSession(), {
      messages: [makeHistoryMessage("m-4", 4, "Four"), makeHistoryMessage("m-5", 5, "Five")],
      hasEarlier: true,
      nextBeforeMessageId: "m-4",
      totalMessages: 5,
    });

    // User scrolled up and loaded page 2 (m-2, m-3).
    const afterPage2 = prependEarlierSessionHistoryPage(
      afterTail,
      {
        messages: [makeHistoryMessage("m-2", 2, "Two"), makeHistoryMessage("m-3", 3, "Three")],
        hasEarlier: true,
        nextBeforeMessageId: "m-2",
        totalMessages: 5,
      },
      "m-4",
    );

    // Reconnect refreshes tail (m-5, m-6): earlier cursor must stay at m-2, not regress to m-5!
    const refreshedPartial = applyLoadedSessionHistoryPage(afterPage2, {
      messages: [makeHistoryMessage("m-5", 5, "Five"), makeHistoryMessage("m-6", 6, "Six")],
      hasEarlier: true,
      nextBeforeMessageId: "m-5",
      totalMessages: 6,
    });
    expect(refreshedPartial.messages.items.map((item) => item.id)).toEqual([
      "m-2",
      "m-3",
      "m-4",
      "m-5",
      "m-6",
    ]);
    expect(refreshedPartial.historyPagination).toEqual({
      hasEarlier: true,
      nextBeforeMessageId: "m-2",
      loadingEarlier: false,
      earlierError: null,
    });

    // User loads the final earliest page (m-1), reaching start of session (hasEarlier: false).
    const atStart = prependEarlierSessionHistoryPage(
      refreshedPartial,
      {
        messages: [makeHistoryMessage("m-1", 1, "One")],
        hasEarlier: false,
        totalMessages: 6,
      },
      "m-2",
    );
    expect(atStart.historyPagination?.hasEarlier).toBe(false);

    // Another tail refresh (m-6, m-7) must keep hasEarlier: false since m-1 is already loaded.
    const refreshedFromStart = applyLoadedSessionHistoryPage(atStart, {
      messages: [makeHistoryMessage("m-6", 6, "Six"), makeHistoryMessage("m-7", 7, "Seven")],
      hasEarlier: true,
      nextBeforeMessageId: "m-6",
      totalMessages: 7,
    });
    expect(refreshedFromStart.historyPagination).toEqual({
      hasEarlier: false,
      nextBeforeMessageId: null,
      loadingEarlier: false,
      earlierError: null,
    });
  });

  test("preserves earlier order with equal timestamps, preserves full live tool details on compact refresh, and merges cross-page subagents", () => {
    const liveSession = createAgentSessionFixture({
      externalSessionId: "session-1",
      historyLoadState: "loaded",
      messages: createSessionMessagesState("session-1", [
        {
          id: "earlier-1",
          role: "user",
          content: "Earlier prompt",
          timestamp: "2026-12-20T08:05:00.000Z",
          meta: { kind: "user", state: "read" },
        },
        {
          id: "tool:m-5:p-edit",
          role: "tool",
          content: "",
          timestamp: "2026-12-20T08:05:00.000Z",
          meta: {
            kind: "tool",
            partId: "p-edit",
            callId: "p-edit",
            tool: "edit",
            toolType: "file_edit",
            status: "completed",
            input: { file_path: "src/a.ts", old_string: "old", new_string: "new" },
            fileDiffs: [
              {
                file: "src/a.ts",
                type: "modified",
                additions: 1,
                deletions: 1,
                diff: "-old\n+new",
              },
            ],
          },
        },
        {
          id: "subagent:session:sub-1",
          role: "system",
          content: "Subagent (research): Done",
          timestamp: "2026-12-20T08:05:10.000Z",
          meta: {
            kind: "subagent",
            partId: "sub-part-end",
            correlationKey: "session:sub-1",
            externalSessionId: "sub-1",
            status: "completed",
            endedAtMs: 2000,
          },
        },
      ]),
      historyPagination: {
        hasEarlier: true,
        nextBeforeMessageId: "earlier-1",
        loadingEarlier: false,
        earlierError: null,
      },
    });

    // Tail refresh with compact fileDiffs and identical timestamp keeps earlier-1 before m-5 AND
    // keeps the already-loaded full diff without regressing to detailsOmitted.
    const refreshed = applyLoadedSessionHistoryPage(liveSession, {
      messages: [
        {
          messageId: "m-5",
          role: "assistant",
          timestamp: "2026-12-20T08:05:00.000Z",
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "m-5",
              partId: "p-edit",
              callId: "p-edit",
              tool: "edit",
              toolType: "file_edit",
              status: "completed",
              input: { file_path: "src/a.ts" },
              fileDiffs: [
                { file: "src/a.ts", type: "modified", additions: 1, deletions: 1, diff: "" },
              ],
              detailsOmitted: { input: true, output: true },
            },
          ],
        },
      ],
      hasEarlier: true,
      nextBeforeMessageId: "m-5",
      totalMessages: 5,
    });

    expect(refreshed.messages.items[0]?.id).toBe("earlier-1");
    expect(refreshed.historyPagination?.nextBeforeMessageId).toBe("earlier-1");
    const toolRow = refreshed.messages.items.find((item) => item.id === "tool:m-5:p-edit");
    expect(toolRow?.meta?.kind).toBe("tool");
    if (toolRow?.meta?.kind === "tool") {
      expect(toolRow.meta.detailsOmitted).toBeUndefined();
      expect(toolRow.meta.fileDiffs?.[0]?.diff).toBe("-old\n+new");
    }

    // Prepending an earlier page containing the start of sub-1 merges into one completed card.
    const mergedSubagent = prependEarlierSessionHistoryPage(
      refreshed,
      {
        messages: [
          {
            messageId: "m-0",
            role: "assistant",
            timestamp: "2026-12-20T08:04:00.000Z",
            text: "",
            parts: [
              {
                kind: "subagent",
                messageId: "m-0",
                partId: "sub-part-start",
                correlationKey: "call:sub-1",
                externalSessionId: "sub-1",
                status: "running",
                description: "Audit runtimes",
                startedAtMs: 1000,
              },
            ],
          },
        ],
        hasEarlier: false,
        totalMessages: 5,
      },
      "earlier-1",
    );
    const subagents = mergedSubagent.messages.items.filter(
      (item) => item.meta?.kind === "subagent",
    );
    expect(subagents).toHaveLength(1);
    if (subagents[0]?.meta?.kind === "subagent") {
      expect(subagents[0].meta.status).toBe("completed");
      expect(subagents[0].meta.startedAtMs).toBe(1000);
      expect(subagents[0].meta.description).toBe("Audit runtimes");
    }
  });

  test("resets disconnected stale history on a disjoint reconnect tail refresh instead of leaving a permanent gap", () => {
    const beforeDisconnect = applyLoadedSessionHistoryPage(baseSession(), {
      messages: [makeHistoryMessage("m-1", 1, "One"), makeHistoryMessage("m-2", 2, "Two")],
      hasEarlier: false,
      totalMessages: 2,
    });
    expect(beforeDisconnect.historyPagination?.hasEarlier).toBe(false);

    // While disconnected, the session advances far past m-2 so the new tail page (m-50, m-51) has
    // zero overlap with [m-1, m-2] and reports hasEarlier: true.
    const reconnected = applyLoadedSessionHistoryPage(beforeDisconnect, {
      messages: [
        makeHistoryMessage("m-50", 50, "Fifty"),
        makeHistoryMessage("m-51", 51, "Fifty-one"),
      ],
      hasEarlier: true,
      nextBeforeMessageId: "m-50",
      totalMessages: 51,
    });
    expect(reconnected.messages.items.map((item) => item.id)).toEqual(["m-50", "m-51"]);
    expect(reconnected.historyPagination).toEqual({
      hasEarlier: true,
      nextBeforeMessageId: "m-50",
      loadingEarlier: false,
      earlierError: null,
    });
  });

  test("releases loadingEarlier when a disjoint refresh moves the cursor and ignores distinct subagent calls sharing a child session", () => {
    const initial = applyLoadedSessionHistoryPage(baseSession(), {
      messages: [
        makeHistoryMessage("m-1", 1, "Start"),
        {
          messageId: "m-2",
          role: "assistant",
          timestamp: "2026-12-20T08:02:00.000Z",
          text: "",
          parts: [
            {
              kind: "subagent",
              messageId: "m-2",
              partId: "sub-first",
              correlationKey: "call:first",
              externalSessionId: "child-shared",
              status: "completed",
            },
          ],
        },
      ],
      hasEarlier: true,
      nextBeforeMessageId: "m-1",
      totalMessages: 20,
    });
    const loadingOldCursor = {
      ...initial,
      historyPagination: {
        ...initial.historyPagination!,
        loadingEarlier: true,
      },
    };

    // Disjoint tail refresh contains a different call to the same child session and a new cursor.
    const refreshed = applyLoadedSessionHistoryPage(loadingOldCursor, {
      messages: [
        makeHistoryMessage("m-50", 50, "Later"),
        {
          messageId: "m-51",
          role: "assistant",
          timestamp: "2026-12-20T08:51:00.000Z",
          text: "",
          parts: [
            {
              kind: "subagent",
              messageId: "m-51",
              partId: "sub-second",
              correlationKey: "call:second",
              externalSessionId: "child-shared",
              status: "completed",
            },
          ],
        },
      ],
      hasEarlier: true,
      nextBeforeMessageId: "m-50",
      totalMessages: 51,
    });
    expect(refreshed.messages.items.map((item) => item.id)).toEqual([
      "m-50",
      "subagent:call:second",
    ]);
    expect(refreshed.historyPagination).toEqual({
      hasEarlier: true,
      nextBeforeMessageId: "m-50",
      loadingEarlier: false,
      earlierError: null,
    });
  });

  test("preserves local user confirmation and re-keyed tools across a bounded tail refresh without treating them as an earlier prefix", () => {
    const liveSession = createAgentSessionFixture({
      externalSessionId: "session-1",
      historyLoadState: "loaded",
      messages: createSessionMessagesState("session-1", [
        {
          id: "local-user-1",
          role: "user",
          content: "Run checks",
          timestamp: "2026-12-20T08:05:00.000Z",
          meta: { kind: "user", state: "read" },
        },
        {
          id: "tool:live:call-1",
          role: "tool",
          content: "",
          timestamp: "2026-12-20T08:05:01.000Z",
          meta: {
            kind: "tool",
            partId: "live-part-1",
            callId: "call-1",
            tool: "bash",
            toolType: "bash",
            status: "completed",
            output: "ok",
          },
        },
      ]),
      historyPagination: {
        hasEarlier: true,
        nextBeforeMessageId: "m-10",
        loadingEarlier: false,
        earlierError: null,
      },
    });

    const refreshed = applyLoadedSessionHistoryPage(liveSession, {
      messages: [
        makeHistoryMessage("m-10", 5, "Run checks"),
        {
          messageId: "m-11",
          role: "assistant",
          timestamp: "2026-12-20T08:05:01.000Z",
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "m-11",
              partId: "hist-part-1",
              callId: "call-1",
              tool: "bash",
              toolType: "bash",
              status: "completed",
              output: "ok",
            },
          ],
        },
      ],
      hasEarlier: true,
      nextBeforeMessageId: "m-10",
      totalMessages: 20,
    });

    expect(refreshed.messages.items.map((item) => item.id)).toEqual([
      "local-user-1",
      "tool:m-11:call-1",
    ]);
    expect(refreshed.historyPagination).toEqual({
      hasEarlier: true,
      nextBeforeMessageId: "m-10",
      loadingEarlier: false,
      earlierError: null,
    });
  });

  test("does not drop live messages when an initial paged load races live turns", () => {
    const loadingSession = createAgentSessionFixture({
      externalSessionId: "session-1",
      historyLoadState: "loading",
      messages: createSessionMessagesState("session-1", [
        {
          id: "m-100",
          role: "assistant",
          content: "Live reply during initial load",
          timestamp: "2026-12-20T08:10:00.000Z",
          meta: { kind: "assistant" },
        },
      ]),
    });

    const loaded = applyLoadedSessionHistoryPage(
      loadingSession,
      {
        messages: [makeHistoryMessage("m-98", 8, "Older"), makeHistoryMessage("m-99", 9, "Recent")],
        hasEarlier: true,
        nextBeforeMessageId: "m-98",
        totalMessages: 99,
      },
      createSessionMessagesState("session-1"),
    );

    expect(loaded.messages.items.map((item) => item.id)).toEqual(["m-98", "m-99", "m-100"]);
    expect(loaded.historyPagination).toEqual({
      hasEarlier: true,
      nextBeforeMessageId: "m-98",
      loadingEarlier: false,
      earlierError: null,
    });
  });

  test("sets hasEarlier false when a live-streamed session from scratch refreshes a bounded tail", () => {
    const liveFromScratch = createAgentSessionFixture({
      externalSessionId: "session-1",
      historyLoadState: "loaded",
      historyPagination: undefined,
      messages: createSessionMessagesState("session-1", [
        {
          id: "m-1",
          role: "user",
          content: "First",
          timestamp: "2026-12-20T08:01:00.000Z",
          meta: { kind: "user", state: "read" },
        },
        {
          id: "m-2",
          role: "user",
          content: "Second",
          timestamp: "2026-12-20T08:02:00.000Z",
          meta: { kind: "user", state: "read" },
        },
      ]),
    });

    const refreshed = applyLoadedSessionHistoryPage(liveFromScratch, {
      messages: [makeHistoryMessage("m-2", 2, "Second"), makeHistoryMessage("m-3", 3, "Third")],
      hasEarlier: true,
      nextBeforeMessageId: "m-2",
      totalMessages: 3,
    });

    expect(refreshed.messages.items.map((item) => item.id)).toEqual(["m-1", "m-2", "m-3"]);
    expect(refreshed.historyPagination).toEqual({
      hasEarlier: false,
      nextBeforeMessageId: null,
      loadingEarlier: false,
      earlierError: null,
    });
  });

  test("retains live tail updates when an earlier page prepends during an in-flight tail refresh", () => {
    const messagesAtReadStart = createSessionMessagesState("session-1", [
      {
        id: "m-4",
        role: "user",
        content: "Four",
        timestamp: "2026-12-20T08:04:00.000Z",
        meta: { kind: "user", state: "read" },
      },
      {
        id: "m-5",
        role: "user",
        content: "Five",
        timestamp: "2026-12-20T08:05:00.000Z",
        meta: { kind: "user", state: "read" },
      },
    ]);

    // While the tail refresh is in flight, an earlier page [m-1, m-2, m-3] is prepended AND a new
    // live message m-6 arrives after messagesAtReadStart.
    const currentSession = createAgentSessionFixture({
      externalSessionId: "session-1",
      historyLoadState: "loaded",
      messages: createSessionMessagesState("session-1", [
        {
          id: "m-1",
          role: "user",
          content: "One",
          timestamp: "2026-12-20T08:01:00.000Z",
          meta: { kind: "user", state: "read" },
        },
        {
          id: "m-2",
          role: "user",
          content: "Two",
          timestamp: "2026-12-20T08:02:00.000Z",
          meta: { kind: "user", state: "read" },
        },
        {
          id: "m-3",
          role: "user",
          content: "Three",
          timestamp: "2026-12-20T08:03:00.000Z",
          meta: { kind: "user", state: "read" },
        },
        ...messagesAtReadStart.items,
        {
          id: "m-6",
          role: "assistant",
          content: "Live six",
          timestamp: "2026-12-20T08:06:00.000Z",
          meta: { kind: "assistant" },
        },
      ]),
      historyPagination: {
        hasEarlier: false,
        nextBeforeMessageId: null,
        loadingEarlier: false,
        earlierError: null,
      },
    });

    const refreshed = applyLoadedSessionHistoryPage(
      currentSession,
      {
        messages: [makeHistoryMessage("m-4", 4, "Four"), makeHistoryMessage("m-5", 5, "Five")],
        hasEarlier: true,
        nextBeforeMessageId: "m-4",
        totalMessages: 5,
      },
      messagesAtReadStart,
    );

    expect(refreshed.messages.items.map((item) => item.id)).toEqual([
      "m-1",
      "m-2",
      "m-3",
      "m-4",
      "m-5",
      "m-6",
    ]);
    expect(refreshed.historyPagination?.hasEarlier).toBe(false);
  });

  test("clears stale earlierError when a tail refresh moves the pagination cursor", () => {
    const withError = createAgentSessionFixture({
      externalSessionId: "session-1",
      historyLoadState: "loaded",
      messages: createSessionMessagesState("session-1", [
        {
          id: "m-4",
          role: "user",
          content: "Four",
          timestamp: "2026-12-20T08:04:00.000Z",
          meta: { kind: "user", state: "read" },
        },
      ]),
      historyPagination: {
        hasEarlier: true,
        nextBeforeMessageId: "m-4",
        loadingEarlier: false,
        earlierError: "Temporary failure",
      },
    });

    const sameCursor = applyLoadedSessionHistoryPage(withError, {
      messages: [makeHistoryMessage("m-4", 4, "Four"), makeHistoryMessage("m-5", 5, "Five")],
      hasEarlier: true,
      nextBeforeMessageId: "m-4",
      totalMessages: 5,
    });
    expect(sameCursor.historyPagination?.earlierError).toBe("Temporary failure");

    const movedCursor = applyLoadedSessionHistoryPage(withError, {
      messages: [makeHistoryMessage("m-50", 50, "Fifty")],
      hasEarlier: true,
      nextBeforeMessageId: "m-50",
      totalMessages: 50,
    });
    expect(movedCursor.historyPagination?.earlierError).toBeNull();
  });

  test("does not retain old pagination when a disjoint reconnect tail only shares a subagent completion", () => {
    const cached = applyLoadedSessionHistoryPage(baseSession(), {
      messages: [
        makeHistoryMessage("m-1", 1, "Prompt"),
        {
          messageId: "m-2",
          role: "assistant",
          timestamp: "2026-12-20T08:02:00.000Z",
          text: "",
          parts: [
            {
              kind: "subagent",
              messageId: "m-2",
              partId: "sub-start",
              correlationKey: "call:sub-1",
              externalSessionId: "sub-1",
              status: "running",
              startedAtMs: 1000,
            },
          ],
        },
        {
          messageId: "m-3",
          role: "assistant",
          timestamp: "2026-12-20T08:03:00.000Z",
          text: "Old assistant",
          parts: [],
        },
      ],
      hasEarlier: false,
      totalMessages: 3,
    });
    expect(cached.historyPagination?.hasEarlier).toBe(false);

    // Server gained two missed messages (m-4, m-5), then m-6 completed sub-1 and m-7 replied.
    const reconnected = applyLoadedSessionHistoryPage(cached, {
      messages: [
        {
          messageId: "m-6",
          role: "assistant",
          timestamp: "2026-12-20T08:06:00.000Z",
          text: "",
          parts: [
            {
              kind: "subagent",
              messageId: "m-6",
              partId: "sub-end",
              correlationKey: "call:sub-1",
              externalSessionId: "sub-1",
              status: "completed",
              endedAtMs: 2000,
            },
          ],
        },
        {
          messageId: "m-7",
          role: "assistant",
          timestamp: "2026-12-20T08:07:00.000Z",
          text: "New assistant",
          parts: [],
        },
      ],
      hasEarlier: true,
      nextBeforeMessageId: "m-6",
      totalMessages: 7,
    });

    expect(reconnected.messages.items.map((item) => item.id)).toEqual([
      "subagent:call:sub-1",
      "m-7",
    ]);
    expect(reconnected.historyPagination).toEqual({
      hasEarlier: true,
      nextBeforeMessageId: "m-6",
      loadingEarlier: false,
      earlierError: null,
    });
  });

  test("reconciles subagent completion into earlier prefix without duplicating when tail overlaps contiguously", () => {
    const cached = applyLoadedSessionHistoryPage(baseSession(), {
      messages: [
        makeHistoryMessage("m-1", 1, "Prompt"),
        {
          messageId: "m-2",
          role: "assistant",
          timestamp: "2026-12-20T08:02:00.000Z",
          text: "",
          parts: [
            {
              kind: "subagent",
              messageId: "m-2",
              partId: "sub-start",
              correlationKey: "call:sub-1",
              externalSessionId: "sub-1",
              status: "running",
              description: "Audit runtimes",
              startedAtMs: 1000,
            },
          ],
        },
        {
          messageId: "m-3",
          role: "assistant",
          timestamp: "2026-12-20T08:03:00.000Z",
          text: "Intervening reply",
          parts: [],
        },
      ],
      hasEarlier: false,
      totalMessages: 3,
    });

    const refreshed = applyLoadedSessionHistoryPage(cached, {
      messages: [
        {
          messageId: "m-3",
          role: "assistant",
          timestamp: "2026-12-20T08:03:00.000Z",
          text: "Intervening reply",
          parts: [],
        },
        {
          messageId: "m-4",
          role: "assistant",
          timestamp: "2026-12-20T08:04:00.000Z",
          text: "",
          parts: [
            {
              kind: "subagent",
              messageId: "m-4",
              partId: "sub-end",
              correlationKey: "session:sub-1",
              externalSessionId: "sub-1",
              status: "completed",
              endedAtMs: 2000,
            },
          ],
        },
      ],
      hasEarlier: true,
      nextBeforeMessageId: "m-3",
      totalMessages: 4,
    });

    expect(refreshed.messages.items.map((item) => item.id)).toEqual([
      "m-1",
      "subagent:call:sub-1",
      "m-3",
    ]);
    expect(refreshed.historyPagination?.hasEarlier).toBe(false);
    const card = refreshed.messages.items[1];
    expect(card?.meta?.kind).toBe("subagent");
    if (card?.meta?.kind === "subagent") {
      expect(card.meta.status).toBe("completed");
      expect(card.meta.startedAtMs).toBe(1000);
      expect(card.meta.endedAtMs).toBe(2000);
    }
  });

  test("moves cross-page merged subagent to its earlier history position matching unpaged order", () => {
    const fullHistory: AgentSessionHistoryMessage[] = [
      makeHistoryMessage("u-1", 1, "First prompt"),
      {
        messageId: "m-1",
        role: "assistant",
        timestamp: "2026-12-20T08:02:00.000Z",
        text: "",
        parts: [
          {
            kind: "subagent",
            messageId: "m-1",
            partId: "sub-start",
            correlationKey: "call:sub-1",
            externalSessionId: "sub-1",
            status: "running",
            description: "Inspect files",
            startedAtMs: 1000,
          },
        ],
      },
      {
        messageId: "m-2",
        role: "assistant",
        timestamp: "2026-12-20T08:03:00.000Z",
        text: "First reply",
        parts: [],
      },
      makeHistoryMessage("u-2", 4, "Second prompt"),
      {
        messageId: "m-3",
        role: "assistant",
        timestamp: "2026-12-20T08:05:00.000Z",
        text: "",
        parts: [
          {
            kind: "subagent",
            messageId: "m-3",
            partId: "sub-end",
            correlationKey: "session:sub-1",
            externalSessionId: "sub-1",
            status: "completed",
            endedAtMs: 2000,
          },
        ],
      },
    ];

    const unpaged = historyToChatMessages(fullHistory, { role: null });
    const afterTail = applyLoadedSessionHistoryPage(baseSession(), {
      messages: fullHistory.slice(2),
      hasEarlier: true,
      nextBeforeMessageId: "m-2",
      totalMessages: fullHistory.length,
    });
    const afterPrepend = prependEarlierSessionHistoryPage(
      afterTail,
      {
        messages: fullHistory.slice(0, 2),
        hasEarlier: false,
        totalMessages: fullHistory.length,
      },
      "m-2",
    );

    expect(afterPrepend.messages.items.map((item) => item.id)).toEqual(
      unpaged.map((item) => item.id),
    );
    const mergedCard = afterPrepend.messages.items[1];
    expect(mergedCard?.meta?.kind).toBe("subagent");
    if (mergedCard?.meta?.kind === "subagent") {
      expect(mergedCard.meta.status).toBe("completed");
      expect(mergedCard.meta.startedAtMs).toBe(1000);
      expect(mergedCard.meta.endedAtMs).toBe(2000);
      expect(mergedCard.meta.description).toBe("Inspect files");
    }

    // An overlapping page that repeats a subagent already at its own source position keeps order.
    const overlappingPrepend = prependEarlierSessionHistoryPage(
      afterTail,
      {
        messages: [makeHistoryMessage("u-0", 0, "Zero"), fullHistory[2]!, fullHistory[4]!],
        hasEarlier: false,
        totalMessages: fullHistory.length + 1,
      },
      "m-2",
    );
    expect(overlappingPrepend.messages.items.map((item) => item.id)).toEqual([
      "u-0",
      "m-2",
      "u-2",
      "subagent:session:sub-1",
    ]);
  });
});
