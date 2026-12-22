import { describe, expect, mock, test } from "bun:test";
import type { AgentEvent } from "@openducktor/core";
import type { CodexAppServerThreadItem } from "@openducktor/contracts";
import {
  codexSessionRuntimeRef,
  codexThreadFixture,
  codexTurnFixture,
  createAdapterWithTransport,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  RecordingTransport,
  requestThreadId,
} from "./codex-app-server-adapter.test-harness";
import { codexCollabAgentToolCallFixture } from "./test-fixtures/codex-protocol";
import type { CodexAppServerAdapterOptions, CodexJsonRpcRequest } from "./index";

const activity = (kind: "started" | "completed", childThreadId = "child-thread") => ({
  type: "subAgentActivity" as const,
  id: `${childThreadId}-${kind}`,
  kind,
  agentThreadId: childThreadId,
  agentPath: "/root/review_code",
});

class SubagentProfileTransport extends RecordingTransport {
  child = codexThreadFixture({
    id: "child-thread",
    parentThreadId: "parent-thread",
    agentNickname: "Raman",
    agentRole: "explorer",
    preview: "An unrelated thread preview",
    name: "An unrelated thread title",
    status: { type: "idle" },
  });
  items: CodexAppServerThreadItem[] = [activity("started"), activity("completed")];

  constructor() {
    super("runtime-live", false);
  }

  override async request(request: CodexJsonRpcRequest) {
    if (request.method === "thread/read") {
      const id = requestThreadId(request.params);
      if (id === "child-thread" || id === "grandchild-thread") {
        this.calls.push(request);
        return {
          thread:
            id === "child-thread"
              ? this.child
              : { ...this.child, id, parentThreadId: "child-thread" },
        };
      }
    }
    if (request.method === "thread/turns/list") {
      this.calls.push(request);
      return {
        data: [codexTurnFixture({ id: "parent-turn", status: "completed", items: this.items })],
        nextCursor: null,
        backwardsCursor: null,
      };
    }
    return super.request(request);
  }
}

const observeParent = async (
  transport = new SubagentProfileTransport(),
  options: Partial<CodexAppServerAdapterOptions> = {},
) => {
  const stream = createRuntimeStreamSubscription();
  const events: AgentEvent[] = [];
  const adapter = createAdapterWithTransport(transport, {
    ...options,
    subscribeEvents: stream.subscribeEvents,
    onLiveSessionMutation: (mutation) => {
      events.push(...mutation.transcriptEvents);
    },
  });
  await adapter.resumeSession(codexSessionRuntimeRef("parent-thread"));
  return {
    transport,
    stream,
    events,
    async emit(
      kind: "started" | "completed" = "started",
      parentThreadId = "parent-thread",
      childThreadId = "child-thread",
    ) {
      stream.emitNotification({
        method: "item/completed",
        params: {
          threadId: parentThreadId,
          turnId: `${parentThreadId}-turn`,
          completedAtMs: 1_783_683_601_000,
          item: activity(kind, childThreadId),
        },
      });
      await flushCodexAdapterWork();
    },
  };
};

describe("Codex subagent profiles", () => {
  test.each(["live", "history"] as const)(
    "matches aliased directories for %s profiles",
    async (mode) => {
      const transport = new SubagentProfileTransport();
      transport.child.cwd = "/native-worktree";
      const directoriesMatch = mock(
        async (left: string, right: string) =>
          left === right || (left === "/native-worktree" && right === "/repo"),
      );
      if (mode === "live") {
        const live = await observeParent(transport, { directoriesMatch });
        await live.emit();
        expect(live.events.at(-1)).toMatchObject({
          type: "assistant_part",
          part: { externalSessionId: "child-thread", agent: "Raman (explorer)" },
        });
        expect(live.events.some((event) => event.type === "session_error")).toBe(false);
      } else {
        const history = await createAdapterWithTransport(transport, {
          directoriesMatch,
        }).loadSessionHistory(codexSessionRuntimeRef("parent-thread"));
        expect(history.flatMap((message) => message.parts)).toContainEqual(
          expect.objectContaining({
            kind: "subagent",
            externalSessionId: "child-thread",
            agent: "Raman (explorer)",
          }),
        );
      }
      expect(directoriesMatch).toHaveBeenCalledWith("/native-worktree", "/repo");
    },
  );

  test.each([
    { role: "thermo-nuclear-review-subagent", nickname: "Dalton", prompt: null },
    { role: "thermo-nuclear-code-quality-review-subagent", nickname: "Godel", prompt: null },
    { role: "explorer", nickname: "Raman", prompt: "Review the adapter" },
  ])(
    "loads the $role profile once at discovery and keeps its names through completion",
    async ({ role, nickname, prompt }) => {
      const live = await observeParent();
      Object.assign(live.transport.child, { agentRole: role, agentNickname: nickname });
      if (prompt) {
        live.stream.emitNotification({
          method: "item/completed",
          params: {
            threadId: "parent-thread",
            turnId: "parent-thread-turn",
            completedAtMs: 1_783_683_600_000,
            item: codexCollabAgentToolCallFixture({
              id: "legacy-spawn",
              tool: "spawnAgent",
              status: "completed",
              senderThreadId: "parent-thread",
              receiverThreadIds: ["child-thread"],
              prompt,
              agentsStates: { "child-thread": { status: "running", message: null } },
            }),
          },
        });
        await flushCodexAdapterWork();
      }
      await live.emit();
      await live.emit();
      const agent = `${nickname} (${role})`;
      expect(live.events.at(-1)).toMatchObject({
        type: "assistant_part",
        part: { agent, status: "running" },
      });
      await live.emit("completed");

      const last = live.events.at(-1);
      expect(last).toMatchObject({
        type: "assistant_part",
        externalSessionId: "parent-thread",
        part: {
          kind: "subagent",
          externalSessionId: "child-thread",
          agent,
          description: prompt ?? "review_code",
          status: "completed",
        },
      });
      if (last?.type !== "assistant_part") throw new Error("Expected a subagent update");
      if (prompt) expect(last.part).toMatchObject({ prompt });
      else expect(last.part).not.toHaveProperty("prompt");
      expect(live.transport.calls.filter((call) => call.method === "thread/read")).toHaveLength(1);
    },
  );

  test.each([
    { nickname: "Raman", role: "explorer", sourceRole: "reviewer", expected: "Raman (explorer)" },
    { nickname: null, role: null, sourceRole: "reviewer", expected: "Dalton (reviewer)" },
    { nickname: "Raman", role: null, sourceRole: null, expected: "Raman" },
  ])(
    "loads history names from the child profile: $expected",
    async ({ nickname, role, sourceRole, expected }) => {
      const transport = new SubagentProfileTransport();
      Object.assign(transport.child, { agentNickname: nickname, agentRole: role });
      transport.child.source = {
        subAgent: {
          thread_spawn: {
            parent_thread_id: "parent-thread",
            depth: 1,
            agent_path: "/root/review_code",
            agent_nickname: "Dalton",
            agent_role: sourceRole,
          },
        },
      };
      const history = await createAdapterWithTransport(transport).loadSessionHistory(
        codexSessionRuntimeRef("parent-thread"),
      );
      const parts = history.flatMap((message) => message.parts);

      expect(parts.map((part) => (part.kind === "subagent" ? part.status : part.kind))).toEqual([
        "running",
        "completed",
      ]);
      for (const part of parts) {
        // The task name wins over the thread name, and the preview is never a name.
        expect(part).toMatchObject({ agent: expected, description: "review_code" });
        expect(part).not.toHaveProperty("prompt");
      }
      expect(
        transport.calls.filter(
          (call) =>
            call.method === "thread/read" && requestThreadId(call.params) === "child-thread",
        ),
      ).toHaveLength(1);
    },
  );

  test("omits the agent when Codex gives no nickname or role", async () => {
    const transport = new SubagentProfileTransport();
    Object.assign(transport.child, { agentNickname: null, agentRole: null });
    const history = await createAdapterWithTransport(transport).loadSessionHistory(
      codexSessionRuntimeRef("parent-thread"),
    );

    for (const part of history.flatMap((message) => message.parts)) {
      expect(part).not.toHaveProperty("agent");
    }
  });

  test.each([
    { name: "the activity time", times: { completedAtMs: 1_000 } },
    { name: "only the start time", times: { startedAtMs: 1_000 } },
  ])("starts a subagent after reload at $name of its started activity", async ({ times }) => {
    const transport = new SubagentProfileTransport();
    transport.items = [
      { ...activity("started"), ...times },
      { ...activity("completed"), completedAtMs: 5_000 },
    ];
    const history = await createAdapterWithTransport(transport).loadSessionHistory(
      codexSessionRuntimeRef("parent-thread"),
    );

    expect(history.flatMap((message) => message.parts)).toEqual([
      expect.objectContaining({ status: "running", startedAtMs: 1_000 }),
      expect.objectContaining({ status: "completed", startedAtMs: 1_000, endedAtMs: 5_000 }),
    ]);
  });

  test("keeps older history without item times untimed", async () => {
    const history = await createAdapterWithTransport(
      new SubagentProfileTransport(),
    ).loadSessionHistory(codexSessionRuntimeRef("parent-thread"));

    for (const part of history.flatMap((message) => message.parts)) {
      expect(part).not.toHaveProperty("startedAtMs");
      expect(part).not.toHaveProperty("endedAtMs");
    }
  });

  test("keeps the spawn start of a subagent that the parent waits on twice", async () => {
    const transport = new SubagentProfileTransport();
    const collab = (
      id: string,
      tool: "spawnAgent" | "wait",
      status: "running" | "completed",
      startedAtMs: number,
      completedAtMs: number,
    ) => ({
      ...codexCollabAgentToolCallFixture({
        id,
        tool,
        status: "completed",
        senderThreadId: "parent-thread",
        receiverThreadIds: ["child-thread"],
        prompt: tool === "spawnAgent" ? "Review the adapter" : null,
        agentsStates: { "child-thread": { status, message: null } },
      }),
      startedAtMs,
      completedAtMs,
    });
    transport.items = [
      collab("spawn", "spawnAgent", "running", 1_000, 1_100),
      collab("wait-1", "wait", "running", 2_000, 3_000),
      collab("wait-2", "wait", "completed", 4_000, 5_000),
    ];
    const history = await createAdapterWithTransport(transport).loadSessionHistory(
      codexSessionRuntimeRef("parent-thread"),
    );

    expect(history.flatMap((message) => message.parts).at(-1)).toMatchObject({
      kind: "subagent",
      status: "completed",
      description: "Review the adapter",
      startedAtMs: 1_000,
      endedAtMs: 5_000,
    });
  });

  test("starts a live subagent at its started activity", async () => {
    const live = await observeParent();
    await live.emit();
    await live.emit("completed");

    expect(live.events.at(-1)).toMatchObject({
      type: "assistant_part",
      part: { status: "completed", startedAtMs: 1_783_683_601_000 },
    });
  });

  test.each(["working directory", "agentRole"])(
    "reports invalid %s without retrying or publishing a generic card",
    async (field) => {
      const transport = new SubagentProfileTransport();
      if (field === "working directory") transport.child.cwd = "/another-repo";
      else Object.assign(transport.child, { agentRole: 123 });
      const live = await observeParent(transport);
      await live.emit();
      await live.emit();

      expect(live.events).toContainEqual(
        expect.objectContaining({
          type: "session_error",
          externalSessionId: "parent-thread",
          message: expect.stringContaining(field),
        }),
      );
      expect(live.events.some((event) => event.type === "assistant_part")).toBe(false);
      expect(transport.calls.filter((call) => call.method === "thread/read")).toHaveLength(1);
    },
  );

  test("routes a grandchild profile through its unretained parent", async () => {
    const live = await observeParent();
    await live.emit();
    await live.emit("started", "child-thread", "grandchild-thread");

    expect(live.events).toContainEqual(
      expect.objectContaining({
        type: "assistant_part",
        externalSessionId: "child-thread",
        part: expect.objectContaining({
          externalSessionId: "grandchild-thread",
          agent: "Raman (explorer)",
        }),
      }),
    );
    expect(live.events.some((event) => event.type === "session_error")).toBe(false);
  });

  test("does not read profiles for interaction targets that are not owned children", async () => {
    const transport = new SubagentProfileTransport();
    transport.items = [
      { ...activity("started"), kind: "interacted" },
      { ...activity("completed"), kind: "interrupted" },
    ];
    const history = await createAdapterWithTransport(transport).loadSessionHistory(
      codexSessionRuntimeRef("parent-thread"),
    );

    expect(history).toEqual([]);
    expect(
      transport.calls.filter(
        (call) => call.method === "thread/read" && requestThreadId(call.params) === "child-thread",
      ),
    ).toHaveLength(0);
  });

  test.each(["id", "parentThreadId", "cwd"] as const)(
    "rejects child metadata with a mismatched %s",
    async (field) => {
      const transport = new SubagentProfileTransport();
      transport.child.cwd = "/native-worktree";
      transport.child[field] = "another-scope";
      const directoriesMatch = mock(async (left: string, right: string) => left === right);
      await expect(
        createAdapterWithTransport(transport, { directoriesMatch }).loadSessionHistory(
          codexSessionRuntimeRef("parent-thread"),
        ),
      ).rejects.toThrow("subagent metadata");
      if (field !== "cwd") {
        expect(directoriesMatch).not.toHaveBeenCalledWith("/native-worktree", "/repo");
      }
    },
  );
});
