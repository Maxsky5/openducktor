import { describe, expect, mock, test } from "bun:test";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { managedRunMessage } from "@openducktor/frontend-core/sessions/transcript/managed-subagents";
import { testRunnerWorkspace } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createRowStateStore } from "./transcript-row-state";

describe("createRowStateStore", () => {
  test("reports the streaming message and the Subagent pending counts", () => {
    const store = createRowStateStore();
    store.set("message-1", { "session-a": 2 }, null);

    expect(store.isStreaming("message-1")).toBe(true);
    expect(store.isStreaming("message-2")).toBe(false);
    expect(store.subagentPendingCount("session-a")).toBe(2);
    expect(store.subagentPendingCount("session-b")).toBe(0);
  });

  test("a held card follows the same run while the reader is above the latest message", () => {
    const store = createRowStateStore();
    const meta: SubagentMeta = {
      kind: "subagent",
      partId: "review",
      correlationKey: "review-1",
      status: "running",
      managed: { subagentId: "child" },
    };
    const counts = {};
    const cancelled = { ...meta, status: "cancelled" as const };
    const next = { ...meta, correlationKey: "review-2" };
    store.set(null, counts, [meta]);
    expect(store.subagent(meta)).toBe(meta);
    store.set(null, counts, [cancelled, next]);
    expect(store.subagent(meta)).toBe(cancelled);
    expect(store.subagent(next)).toBe(next);
    store.set(null, counts, null);
    expect(store.subagent(meta)).toBe(meta);
  });

  test("streaming keeps held cards stable and a saved link follows the latest live run", () => {
    const store = createRowStateStore();
    const counts = {};
    const run = {
      title: "Review",
      subagentId: "child",
      runId: "first",
      model: {
        runtimeKind: "claude",
        runtimeProfileId: "claude",
        providerId: "team",
        modelId: "opus",
      },
      status: "active",
      startedAt: "2026-12-01T10:00:00Z",
      pendingInput: [],
      waitingFor: [],
    } satisfies Parameters<typeof managedRunMessage>[0];
    const linked: SubagentMeta = {
      kind: "subagent",
      partId: "linked:child",
      correlationKey: "linked:child",
      status: "pending",
      managed: { subagentId: "child" },
    };
    const project = () => managedRunMessage(run, testRunnerWorkspace()).meta;
    const first = project();
    store.set("response", counts, [first]);
    expect(store.subagent(linked)).toBe(first);
    const listener = mock(() => {});
    store.subscribe(listener);
    store.set("response", counts, [project()]);
    expect(store.subagent(first)).toBe(first);
    expect(listener).not.toHaveBeenCalled();
    const cancelled = managedRunMessage({ ...run, status: "cancelled" }).meta;
    const second = managedRunMessage({ ...run, runId: "second" }).meta;
    store.set("response", counts, [cancelled, second]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.subagent(linked)).toBe(second);
    expect(store.subagent(first)).toBe(cancelled);
  });

  test("notifies only when a value changes", () => {
    const store = createRowStateStore();
    const counts = { "session-a": 1 };
    const listener = mock(() => {});
    store.subscribe(listener);

    store.set("message-1", counts, null);
    store.set("message-1", counts, null);
    expect(listener).toHaveBeenCalledTimes(1);

    store.set(null, counts, null);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.isStreaming("message-1")).toBe(false);
  });
});
