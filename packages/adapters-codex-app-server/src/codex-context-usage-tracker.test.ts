import { describe, expect, test } from "bun:test";
import { CodexContextUsageTracker } from "./codex-context-usage-tracker";

const usageNotification = (lastTotalTokens: number, totalTokens = lastTotalTokens) => ({
  method: "thread/tokenUsage/updated",
  params: {
    threadId: "thread-idle",
    tokenUsage: {
      last: { totalTokens: lastTotalTokens },
      total: { totalTokens },
      modelContextWindow: 200_000,
    },
  },
  receivedAt: "2026-07-06T12:00:00.000Z",
});

describe("CodexContextUsageTracker", () => {
  test("initializes fresh threads at zero without replacing observed usage", () => {
    const tracker = new CodexContextUsageTracker();
    tracker.initializeFreshThread("runtime-live", "thread-idle");
    expect(tracker.latest("runtime-live", "thread-idle")).toEqual({ totalTokens: 0 });

    tracker.observeNotification("runtime-live", usageNotification(42_000));
    tracker.initializeFreshThread("runtime-live", "thread-idle");

    expect(tracker.latest("runtime-live", "thread-idle")).toEqual({
      totalTokens: 42_000,
      contextWindow: 200_000,
    });
  });

  test("accepts zero current usage with a positive cumulative total", () => {
    const tracker = new CodexContextUsageTracker();
    tracker.observeNotification("runtime-live", usageNotification(42_000));
    tracker.observeNotification("runtime-live", usageNotification(0, 42_000));

    expect(tracker.latest("runtime-live", "thread-idle")).toEqual({
      totalTokens: 0,
      contextWindow: 200_000,
    });
  });

  test("accepts zero usage without a model context window", () => {
    const tracker = new CodexContextUsageTracker();
    tracker.observeNotification("runtime-live", {
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "thread-idle",
        tokenUsage: {
          last: { totalTokens: 0 },
          total: { totalTokens: 0 },
        },
      },
      receivedAt: "2026-07-06T12:00:00.000Z",
    });

    expect(tracker.latest("runtime-live", "thread-idle")).toEqual({ totalTokens: 0 });
  });
});
