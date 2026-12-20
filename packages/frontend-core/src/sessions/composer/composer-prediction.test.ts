import "../../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { act, createElement, type PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createAgentSessionFixture } from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { type AgentSessionsStore, createAgentSessionsStore } from "../agent-sessions-store";
import { AgentSessionsContext } from "../session-contexts";
import { useSessionComposerPrediction } from "./composer-prediction";

const session = (turnId: string | null) => {
  const state = createAgentSessionFixture({ externalSessionId: "session-1", status: "idle" });
  if (turnId !== null) state.composerPrediction = { turnId, text: "Run the tests" };
  return state;
};

const mountWith = async (
  connection: ReturnType<typeof createTestClientConnection>,
  sessions: AgentSessionsStore,
) => {
  const harness = createHookHarness(useSessionComposerPrediction, session(null), {
    wrapper: ({ children }: PropsWithChildren) =>
      createElement(
        ClientConnectionProvider,
        { connection },
        createElement(AgentSessionsContext.Provider, { value: sessions }, children),
      ),
  });
  await harness.mount();
  return harness;
};

const storeWith = (turnId: string | null): AgentSessionsStore => {
  const sessions = createAgentSessionsStore("/repo");
  sessions.replaceSession(session(turnId));
  return sessions;
};

describe("useSessionComposerPrediction", () => {
  test("keeps a dismissed turn hidden after a remount and shows the next turn", async () => {
    const connection = createTestClientConnection();
    const sessions = storeWith("turn-1");
    const first = await mountWith(connection, sessions);
    expect(first.getLatest()?.text).toBe("Run the tests");
    await act(async () => first.getLatest()?.suppress());
    expect(first.getLatest()).toBeNull();
    await first.unmount();

    const remounted = await mountWith(connection, sessions);
    expect(remounted.getLatest()).toBeNull();
    await act(async () => sessions.replaceSession(session("turn-2")));
    expect(remounted.getLatest()?.text).toBe("Run the tests");
    await remounted.unmount();
  });

  test("keeps the dismissals of each connection apart", async () => {
    const sessions = storeWith("turn-1");
    const first = await mountWith(createTestClientConnection(), sessions);
    await act(async () => first.getLatest()?.suppress());
    await first.unmount();

    const other = await mountWith(createTestClientConnection(), sessions);
    expect(other.getLatest()?.text).toBe("Run the tests");
    await other.unmount();
  });

  test("reads no prediction for a session without one", async () => {
    const harness = await mountWith(createTestClientConnection(), storeWith(null));
    expect(harness.getLatest()).toBeNull();
    await harness.unmount();
  });
});
