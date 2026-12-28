import { expect, test } from "bun:test";
import type { AgentEvent } from "@openducktor/core";
import {
  codexSessionRuntimeRef,
  codexStartSessionInput,
  codexTurnFixture,
  createHarness,
  createRuntimeStreamSubscription,
  createTranscriptRecorder,
  flushCodexAdapterWork,
} from "./codex-app-server-adapter.test-harness";
import { codexImageGenerationItemFixture } from "./test-fixtures/codex-protocol";

const imageParts = (events: AgentEvent[]) =>
  events.flatMap((event) =>
    event.type === "assistant_part" && event.part.kind === "image_generation" ? [event.part] : [],
  );

test("external turns ignore stale idle cutoffs and publish the original settlement timestamp", async () => {
  const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
  const { events, onLiveSessionMutation } = createTranscriptRecorder();
  const { adapter } = createHarness({ subscribeEvents, onLiveSessionMutation });
  await adapter.startSession(codexStartSessionInput());
  const ref = codexSessionRuntimeRef();
  const start = "2026-09-06T10:00:02.000Z";
  const end = "2026-09-06T10:00:03.000Z";
  const idle = {
    method: "thread/status/changed",
    params: { threadId: ref.externalSessionId, status: { type: "idle" } },
  };
  try {
    emitNotification(
      {
        method: "turn/started",
        params: {
          threadId: ref.externalSessionId,
          turn: codexTurnFixture({ id: "external", status: "inProgress", items: [] }),
        },
      },
      start,
    );
    emitNotification(
      {
        method: "item/started",
        params: {
          threadId: ref.externalSessionId,
          turnId: "external",
          startedAtMs: Date.parse(start),
          item: codexImageGenerationItemFixture({ id: "image", status: "in_progress" }),
        },
      },
      start,
    );
    emitNotification(idle, "2026-09-06T10:00:01.000Z");
    await flushCodexAdapterWork();
    expect(events.filter((event) => event.type === "session_error")).toEqual([]);
    expect(events.filter((event) => event.type === "image_generation_settled")).toEqual([]);
    expect(events.filter((event) => event.type === "assistant_part").at(-1)).toMatchObject({
      part: { status: "running" },
    });
    emitNotification(idle, end);
    await flushCodexAdapterWork();
    expect(events.filter((event) => event.type === "image_generation_settled")).toMatchObject([
      { timestamp: end },
    ]);
    expect(events.filter((event) => event.type === "assistant_part").at(-1)).toMatchObject({
      timestamp: end,
      part: { status: "incomplete" },
    });
    events.length = 0;
    emitNotification(idle, end);
    emitNotification(idle, "2026-09-06T10:00:01.000Z");
    await flushCodexAdapterWork();
    expect(
      events.filter(
        (event) => event.type === "image_generation_settled" || event.type === "assistant_part",
      ),
    ).toEqual([]);
  } finally {
    adapter.releaseRuntime("runtime-live");
  }
});

test("failed completion corrects provisional idle before later idle replay", async () => {
  const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
  const { events, onLiveSessionMutation } = createTranscriptRecorder();
  const { adapter } = createHarness({ subscribeEvents, onLiveSessionMutation });
  await adapter.startSession(codexStartSessionInput());
  const ref = codexSessionRuntimeRef();
  try {
    emitNotification({
      method: "turn/started",
      params: {
        threadId: ref.externalSessionId,
        turn: codexTurnFixture({ id: "turn", status: "inProgress", items: [] }),
      },
    });
    emitNotification({
      method: "item/started",
      params: {
        threadId: ref.externalSessionId,
        turnId: "turn",
        startedAtMs: 0,
        item: codexImageGenerationItemFixture({ id: "image", status: "in_progress" }),
      },
    });
    const idle = {
      method: "thread/status/changed",
      params: { threadId: ref.externalSessionId, status: { type: "idle" } },
    };
    emitNotification(idle);
    await flushCodexAdapterWork();
    expect(imageParts(events).at(-1)).toMatchObject({
      status: "incomplete",
      incompleteReason: "turn_ended",
    });
    emitNotification({
      method: "turn/completed",
      params: {
        threadId: ref.externalSessionId,
        turn: codexTurnFixture({ id: "turn", status: "failed", items: [] }),
      },
    });
    await flushCodexAdapterWork();
    expect(imageParts(events).at(-1)).toMatchObject({
      status: "incomplete",
      incompleteReason: "runtime_failure",
    });
    emitNotification(idle);
    await flushCodexAdapterWork();
    expect(imageParts(events).at(-1)).toMatchObject({
      status: "incomplete",
      incompleteReason: "runtime_failure",
    });
  } finally {
    adapter.releaseRuntime("runtime-live");
  }
});

test("ordered live image events retain terminal output through replay and turn completion", async () => {
  const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
  const { events, onLiveSessionMutation } = createTranscriptRecorder();
  const { adapter } = createHarness({ subscribeEvents, onLiveSessionMutation });
  await adapter.startSession(codexStartSessionInput());
  const ref = codexSessionRuntimeRef();
  const image = codexImageGenerationItemFixture({ id: "image", status: "in_progress" });
  const started = {
    method: "item/started",
    params: { threadId: ref.externalSessionId, turnId: "turn", startedAtMs: 0, item: image },
  };
  try {
    emitNotification(started);
    emitNotification({
      method: "item/completed",
      params: {
        ...started.params,
        completedAtMs: 1,
        item: { ...image, status: "completed", result: "private-bytes" },
      },
    });
    emitNotification(started);
    emitNotification({
      method: "turn/completed",
      params: {
        threadId: ref.externalSessionId,
        turn: codexTurnFixture({ id: "turn", items: [], status: "completed" }),
      },
    });
    await flushCodexAdapterWork();
    expect(events.filter((event) => event.type === "session_error")).toEqual([]);
    expect(imageParts(events).map((part) => part.status)).toEqual([
      "running",
      "completed",
      "completed",
    ]);
    expect(imageParts(events).every((part) => part.turnId === "turn")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("private-bytes");
  } finally {
    adapter.releaseRuntime("runtime-live");
  }
});

for (const outcome of ["interrupted", "failed", "completed", "stop"] as const) {
  test(`unfinished image settles on ${outcome}`, async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const { events, onLiveSessionMutation } = createTranscriptRecorder();
    const { adapter } = createHarness({ subscribeEvents, onLiveSessionMutation });
    await adapter.startSession(codexStartSessionInput());
    const ref = codexSessionRuntimeRef();
    try {
      emitNotification({
        method: "item/started",
        params: {
          threadId: ref.externalSessionId,
          turnId: "turn",
          startedAtMs: 0,
          item: codexImageGenerationItemFixture({ id: "image", status: "in_progress" }),
        },
      });
      await flushCodexAdapterWork();
      if (outcome === "stop") {
        const settled = adapter.settleGeneratedImages("runtime-live", ref);
        expect(settled).toHaveLength(2);
        expect(settled[0]).toMatchObject({
          type: "image_generation_settled",
          reason: "turn_ended",
        });
        expect(settled[1]).toMatchObject({
          type: "assistant_part",
          sessionRef: {
            runnerId: ref.runnerId,
            workspaceId: ref.workspaceId,
            runtimeKind: ref.runtimeKind,
            workingDirectory: ref.workingDirectory,
            externalSessionId: ref.externalSessionId,
          },
          part: { status: "incomplete" },
        });
        expect(adapter.settleGeneratedImages("runtime-live", ref)).toMatchObject([
          { type: "image_generation_settled" },
        ]);
        await adapter.stopSession(ref);
        return;
      }
      emitNotification({
        method: "turn/completed",
        params: {
          threadId: ref.externalSessionId,
          turn: codexTurnFixture({ id: "turn", items: [], status: outcome }),
        },
      });
      await flushCodexAdapterWork();
      expect(imageParts(events).at(-1)?.status).toBe(
        outcome === "interrupted" ? "interrupted" : "incomplete",
      );
    } finally {
      adapter.releaseRuntime("runtime-live");
    }
  });
}

test("a failed live turn replaces an unknown image reason only in its own turn", async () => {
  const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
  const { events, onLiveSessionMutation } = createTranscriptRecorder();
  const { adapter } = createHarness({ subscribeEvents, onLiveSessionMutation });
  await adapter.startSession(codexStartSessionInput());
  const ref = codexSessionRuntimeRef();
  try {
    for (const turnId of ["turn", "other-turn"]) {
      emitNotification({
        method: "item/completed",
        params: {
          threadId: ref.externalSessionId,
          turnId,
          completedAtMs: 1,
          item: codexImageGenerationItemFixture({ id: `image-${turnId}`, status: "future_status" }),
        },
      });
    }
    await flushCodexAdapterWork();
    expect(imageParts(events).map((part) => part.incompleteReason)).toEqual([
      "unknown_status",
      "unknown_status",
    ]);
    emitNotification({
      method: "turn/completed",
      params: {
        threadId: ref.externalSessionId,
        turn: codexTurnFixture({ id: "turn", items: [], status: "failed" }),
      },
    });
    await flushCodexAdapterWork();
    expect(imageParts(events).slice(2)).toMatchObject([
      { turnId: "turn", status: "incomplete", incompleteReason: "runtime_failure" },
    ]);
  } finally {
    adapter.releaseRuntime("runtime-live");
  }
});
