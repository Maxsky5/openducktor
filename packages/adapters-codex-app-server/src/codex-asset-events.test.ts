import { describe, expect, test } from "bun:test";
import { CodexAssetEvents, type CodexMcpNotification } from "./codex-asset-events";
import type { CodexRuntimeStreamEvent } from "./codex-runtime-event-schema";

const notificationEvent = (
  runtimeId: string,
  message: Extract<CodexRuntimeStreamEvent, { kind: "notification" }>["message"],
): CodexRuntimeStreamEvent => ({
  runtimeId,
  kind: "notification",
  receivedAt: "2026-11-21T10:00:00.000Z",
  message,
});

const startup: CodexMcpNotification = {
  method: "mcpServer/startupStatus/updated",
  params: { threadId: "thread-1", name: "docs", status: "ready", error: null },
};

describe("CodexAssetEvents", () => {
  test("gives MCP notifications to the listeners of their runtime only", () => {
    const events = new CodexAssetEvents();
    const first: string[] = [];
    const other: string[] = [];
    events.subscribe("runtime-1", {
      onNotification: (notification) => first.push(notification.params.name),
      onRuntimeStopped: () => {},
    });
    events.subscribe("runtime-2", {
      onNotification: (notification) => other.push(notification.params.name),
      onRuntimeStopped: () => {},
    });

    expect(events.observe(notificationEvent("runtime-1", startup))).toBe(true);

    expect(first).toEqual(["docs"]);
    expect(other).toEqual([]);
  });

  test("takes the notifications of asset threads and leaves other threads alone", () => {
    const events = new CodexAssetEvents();
    const turn = (threadId: string) =>
      notificationEvent("runtime-1", {
        method: "thread/goal/cleared",
        params: { threadId },
      });
    events.addThread("runtime-1", "asset-thread");

    expect(events.observe(turn("asset-thread"))).toBe(true);
    expect(events.observe(turn("session-thread"))).toBe(false);
    events.removeThread("runtime-1", "asset-thread");
    expect(events.observe(turn("asset-thread"))).toBe(false);
  });

  test("tells listeners when their runtime stops and forgets its threads", () => {
    const events = new CodexAssetEvents();
    let stopped = 0;
    events.subscribe("runtime-1", { onNotification: () => {}, onRuntimeStopped: () => stopped++ });
    events.addThread("runtime-1", "asset-thread");

    events.clearRuntime("runtime-1");

    expect(stopped).toBe(1);
    expect(
      events.observe(
        notificationEvent("runtime-1", {
          method: "thread/goal/cleared",
          params: { threadId: "asset-thread" },
        }),
      ),
    ).toBe(false);
  });
});
