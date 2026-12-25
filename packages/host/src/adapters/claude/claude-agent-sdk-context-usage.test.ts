import { describe, expect, mock, spyOn, test } from "bun:test";
import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import type { HostOperationErrorAggregate } from "../../effect/host-errors";
import type { ClaudeAgentSdkEvent } from "./claude-agent-sdk-types";
import {
  CLAUDE_CONTEXT_USAGE_TIMEOUT_MS,
  flushClaudeLiveContextUsageRefresh,
  readClaudeContextUsageFromQuery,
  scheduleClaudeLiveContextUsageRefresh,
} from "./claude-agent-sdk-context-usage";
import {
  createClaudeContextUsageResponse,
  createClaudeSession,
  emptyClaudeQuery,
  ignoreClaudeBackgroundFailure,
  waitForTimers,
} from "./claude-agent-sdk-session-io.test-support";

describe("readClaudeContextUsageFromQuery", () => {
  test("allows real Claude SDK context usage control calls to take several seconds", () => {
    expect(CLAUDE_CONTEXT_USAGE_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
  });

  const response = (
    totalTokens: number,
    messageTokens: number,
    measured: { input: number; cacheCreation: number; cacheRead: number } | null,
  ): SDKControlGetContextUsageResponse => ({
    ...createClaudeContextUsageResponse(totalTokens, 200_000),
    apiUsage: measured && {
      input_tokens: measured.input,
      output_tokens: 500,
      cache_creation_input_tokens: measured.cacheCreation,
      cache_read_input_tokens: measured.cacheRead,
    },
    categories: [
      { id: "mcp_tools", name: "MCP tools", tokens: 30_000, color: "", kind: "used" },
      { id: "messages", name: "Messages", tokens: messageTokens, color: "", kind: "used" },
      { id: "free_space", name: "Free space", tokens: 100_000, color: "", kind: "free" },
    ],
  });
  const query = (summary: SDKControlGetContextUsageResponse) => {
    const getContextUsage = mock(async (options?: { detail: "summary" }) =>
      options?.detail === "summary" ? summary : response(52_000, 0, null),
    );
    return { getContextUsage };
  };

  test.each([
    {
      name: "the last answer measured the whole context",
      summary: response(95_000, 65_000, { input: 5_000, cacheCreation: 10_000, cacheRead: 80_000 }),
      usedTokens: 95_000,
    },
    {
      name: "a tool result waits after the last answer",
      summary: response(102_000, 72_000, { input: 95_000, cacheCreation: 0, cacheRead: 0 }),
      usedTokens: 102_000,
    },
    {
      name: "the last request is twice as large as the estimated tools",
      summary: response(60_000, 30_000, { input: 60_000, cacheCreation: 0, cacheRead: 0 }),
      usedTokens: 60_000,
    },
  ])("counts no tokens through the API when $name", async ({ summary, usedTokens }) => {
    const sdkQuery = query(summary);

    expect(await readClaudeContextUsageFromQuery(sdkQuery)).toEqual({
      usedTokens,
      maxTokens: 200_000,
    });
    expect(sdkQuery.getContextUsage.mock.calls).toEqual([[{ detail: "summary" }]]);
  });

  test.each([
    { name: "no answer exists yet", summary: response(47_000, 17_000, null) },
    {
      name: "the estimated tools are larger than the last measured request",
      summary: response(30_000, 0, { input: 20_000, cacheCreation: 0, cacheRead: 0 }),
    },
    {
      name: "the tools can be larger than their estimate and the last measured request",
      summary: response(41_000, 11_000, { input: 41_000, cacheCreation: 0, cacheRead: 0 }),
    },
  ])("reads the exact total when $name", async ({ summary }) => {
    const sdkQuery = query(summary);

    expect(await readClaudeContextUsageFromQuery(sdkQuery)).toEqual({
      usedTokens: 52_000,
      maxTokens: 200_000,
    });
    expect(sdkQuery.getContextUsage.mock.calls).toEqual([[{ detail: "summary" }], []]);
  });

  test("keeps the estimate for a caller that asks for a summary", async () => {
    const sdkQuery = query(response(47_000, 17_000, null));

    expect(await readClaudeContextUsageFromQuery(sdkQuery, "summary")).toEqual({
      usedTokens: 47_000,
      maxTokens: 200_000,
    });
    expect(sdkQuery.getContextUsage).toHaveBeenCalledTimes(1);
  });

  test("reports a failed exact read instead of the estimate", async () => {
    const getContextUsage = mock(async (options?: { detail: "summary" }) => {
      if (options?.detail === "summary") return response(52_000, 22_000, null);
      throw new Error("context unavailable");
    });

    await expect(readClaudeContextUsageFromQuery({ getContextUsage })).rejects.toThrow(
      "context unavailable",
    );
  });
});

describe("Claude live context usage refresh", () => {
  test("reports event publication failures through the background failure channel", async () => {
    const contextRead = Promise.withResolvers<SDKControlGetContextUsageResponse>();
    const backgroundFailures: HostOperationErrorAggregate[] = [];
    const publicationError = new Error("Claude live-session adapter was released.");
    const session = createClaudeSession({
      query: Object.assign(emptyClaudeQuery(), {
        getContextUsage: () => contextRead.promise,
      }),
    });

    scheduleClaudeLiveContextUsageRefresh({
      session,
      timestamp: "2026-06-25T20:00:10.000Z",
      emit: () => {
        throw publicationError;
      },
      onBackgroundFailure: (failure) =>
        Effect.sync(() => {
          backgroundFailures.push(failure);
        }),
    });
    const flushPromise = flushClaudeLiveContextUsageRefresh(session);

    contextRead.reject(new Error("Claude context query was closed."));

    await expect(flushPromise).rejects.toBe(publicationError);
    await Promise.resolve();
    expect(backgroundFailures).toEqual([
      expect.objectContaining({
        operation: "claudeRuntime.refreshLiveContextUsage",
        cause: publicationError,
      }),
    ]);
  });

  test.each([
    {
      outcome: "total",
      settle: (read: PromiseWithResolvers<SDKControlGetContextUsageResponse>) =>
        read.resolve(createClaudeContextUsageResponse(52_000, 200_000)),
      event: { type: "session_context_updated", totalTokens: 52_000 },
      warnings: 0,
    },
    {
      outcome: "error",
      settle: (read: PromiseWithResolvers<SDKControlGetContextUsageResponse>) =>
        read.reject(new Error("context unavailable")),
      event: { type: "session_context_error", message: "context unavailable" },
      warnings: 1,
    },
  ])("a flush waits for the exact read and its $outcome", async ({ settle, event, warnings }) => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const summaryRead = Promise.withResolvers<SDKControlGetContextUsageResponse>();
      const exactRead = Promise.withResolvers<SDKControlGetContextUsageResponse>();
      const exactReadStarted = Promise.withResolvers<void>();
      const events: ClaudeAgentSdkEvent[] = [];
      const session = createClaudeSession({
        query: Object.assign(emptyClaudeQuery(), {
          getContextUsage: (options?: { detail: "summary" }) => {
            if (options?.detail === "summary") return summaryRead.promise;
            exactReadStarted.resolve();
            return exactRead.promise;
          },
        }),
      });
      scheduleClaudeLiveContextUsageRefresh({
        session,
        timestamp: "2026-06-25T20:00:10.000Z",
        emit: (_session, emitted) => events.push(emitted),
        onBackgroundFailure: ignoreClaudeBackgroundFailure,
      });
      let flushed = false;
      const flush = flushClaudeLiveContextUsageRefresh(session).then(() => {
        flushed = true;
      });

      summaryRead.resolve({ ...createClaudeContextUsageResponse(47_000, 200_000), apiUsage: null });
      await exactReadStarted.promise;
      await waitForTimers();
      expect(flushed).toBe(false);
      expect(events).toEqual([]);

      settle(exactRead);
      await flush;
      expect(events).toEqual([expect.objectContaining(event)]);
      expect(warn).toHaveBeenCalledTimes(warnings);
    } finally {
      warn.mockRestore();
    }
  });
});
