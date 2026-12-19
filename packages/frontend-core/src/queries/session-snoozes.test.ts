import { describe, expect, mock, test } from "bun:test";
import type { AgentChatRef, SessionSnooze } from "@openducktor/contracts";
import { createTestClientConnection } from "../test-support/test-client-connection";
import {
  observeTimedSnoozeWakes,
  sessionSnoozesOptions,
  updateSessionSnooze,
} from "./session-snoozes";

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
});
