import { expect, test } from "bun:test";
import type { AgentSessionTranscriptEvent } from "@openducktor/contracts";
import { createRuntimeStatusPublisher } from "../composition/node/shared/runtime-lifecycle-publisher";
import { TEST_RUNNER_ID } from "../test-support/runner-id";
import { observeTurn } from "./turn";

const timestamp = "2026-01-01T00:00:00Z";
const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "demo",
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId: "parent",
} as const;
const base = { timestamp, sessionRef: ref, externalSessionId: ref.externalSessionId };

test("a named profile becomes ready without a default runtime event", async () => {
  const turn = observeTurn("codex-review", (text) => text);
  const publish = createRuntimeStatusPublisher(turn.eventBus, "host");
  publish(
    {
      id: "codex-review",
      runtimeKind: "codex",
      name: "Review",
      removed: false,
      revision: 1,
      status: {
        kind: "codex",
        state: "ready",
        enabled: true,
        configuredExecutablePath: "codex",
        effectiveExecutablePath: "/bin/codex",
        version: null,
        trigger: "host_startup",
        runtimeId: "run",
        startedAt: timestamp,
        updatedAt: timestamp,
        failure: null,
        revision: 1,
      },
    },
    null,
  );
  turn.fail("Missed the readiness event.");
  await turn.waitForRuntime();
});

test.each(["session_idle", "session_turn_finished"] as const)(
  "waits for the turn outcome on %s and ignores initial idle",
  async (type) => {
    const turn = observeTurn("codex", (text) => text);
    const emit = (event: AgentSessionTranscriptEvent) =>
      turn.eventBus.publish({
        channel: "openducktor://agent-session-live-event",
        payload: { type: "transcript_event", event },
      });
    emit({ ...base, type: "session_idle" });
    emit({ ...base, type: "assistant_message", messageId: "answer", message: "Done" });
    if (type === "session_idle") emit({ ...base, type, turnOutcome: "completed" });
    else
      emit({
        ...base,
        type,
        turnOutcome: "completed",
        messageIds: ["input"],
        completionId: "result",
      });
    turn.fail("Missed the turn outcome.");
    expect(await turn.waitForAnswer()).toBe("Done");
  },
);
