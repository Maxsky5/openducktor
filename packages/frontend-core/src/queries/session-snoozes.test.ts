import { describe, expect, mock, test } from "bun:test";
import type { AgentChatRef, AgentSessionRecord, SessionSnooze } from "@openducktor/contracts";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { sessionReadStateKey } from "../sessions/navigation/session-read-state-store";
import { agentSessionQueryKeys } from "./agent-sessions";
import {
  observeTimedSnoozeWakes,
  sessionSnoozesOptions,
  snoozedChatReadKey,
  updateSessionSnooze,
} from "./session-snoozes";

const native = (externalSessionId: string) => ({
  externalSessionId,
  runtimeKind: "codex" as const,
  workingDirectory: "/repos/alpha",
});
const chat = (sessionId: string): AgentChatRef => ({
  kind: "workspace_session",
  workspaceId: "alpha",
  sessionId,
});
const snooze = (sessionId: string, wakeAt: number | null): SessionSnooze => ({
  chat: chat(sessionId),
  snoozedAt: 1,
  wakeAt,
});

describe("session snoozes", () => {
  test("keeps a change that streams during a list read", async () => {
    let finishRead: (snoozes: SessionSnooze[]) => void = () => {};
    const { queryClient } = createTestClientConnection({
      client: {
        sessionSnoozesList: mock(
          () => new Promise<SessionSnooze[]>((resolve) => (finishRead = resolve)),
        ),
      },
    });
    const read = queryClient.fetchQuery(sessionSnoozesOptions({ workspaceId: "alpha" }));
    await Promise.resolve();

    updateSessionSnooze(queryClient, { workspaceId: "alpha", chat: chat("woke"), snooze: null });
    updateSessionSnooze(queryClient, {
      workspaceId: "alpha",
      chat: chat("new"),
      snooze: snooze("new", 5),
    });
    finishRead([snooze("woke", 2), snooze("kept", null)]);
    await read;

    expect(
      queryClient.getQueryData(sessionSnoozesOptions({ workspaceId: "alpha" }).queryKey),
    ).toEqual([snooze("kept", null), snooze("new", 5)]);
  });

  test("tells listeners only about a timed wake", () => {
    const { queryClient } = createTestClientConnection();
    const listener = mock((_chat: AgentChatRef) => {});
    const stop = observeTimedSnoozeWakes(queryClient, listener);

    updateSessionSnooze(queryClient, { workspaceId: "alpha", chat: chat("manual"), snooze: null });
    updateSessionSnooze(queryClient, {
      workspaceId: "alpha",
      chat: chat("timed"),
      snooze: null,
      timedWake: true,
    });
    stop();
    updateSessionSnooze(queryClient, {
      workspaceId: "alpha",
      chat: chat("late"),
      snooze: null,
      timedWake: true,
    });

    expect(listener.mock.calls).toEqual([[chat("timed")]]);
  });

  test("reads the active session of a task conversation after a runtime handoff", () => {
    const { queryClient } = createTestClientConnection();
    const first: AgentSessionRecord = {
      runnerId: TEST_RUNNER_ID,
      ...native("first"),
      role: "build",
      startedAt: "2026-09-30T08:00:00.000Z",
      selectedModel: null,
      handoff: {
        links: [
          {
            runnerId: TEST_RUNNER_ID,
            from: native("first"),
            to: native("second"),
            firstMessageId: "message-1",
            partialHistory: false,
          },
        ],
      },
    };
    queryClient.setQueryData(agentSessionQueryKeys.list({ workspaceId: "alpha" }, "task-1"), [
      first,
    ]);
    const taskChat: AgentChatRef = {
      kind: "task_session",
      workspaceId: "alpha",
      taskId: "task-1",
      role: "build",
      first: native("first"),
    };

    expect(snoozedChatReadKey(queryClient, taskChat)).toBe(
      sessionReadStateKey("alpha", { runnerId: TEST_RUNNER_ID, ...native("second") }),
    );
    expect(snoozedChatReadKey(queryClient, { ...taskChat, taskId: "unread" })).toBeNull();
  });
});
