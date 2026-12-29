import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import type {
  AgentChatRef,
  RunnersListResult,
  SessionSnooze,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { act, type PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { runnerQueryKeys } from "../../queries/runner-keys";
import { sessionSnoozesOptions } from "../../queries/session-snoozes";
import { sideChatInventoryOptions } from "../../queries/side-chats";
import { useSessionSnooze } from "../../sessions/navigation/use-session-snooze";
import {
  createLiveSessionStreams,
  createLiveSnapshotEnvelope,
} from "../../test-support/agent-session-live-fixture";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { TEST_RUNNER_ID, testTwoRunnerWorkspace } from "../../test-support/runner-fixture";
import { createWorkspaceRecordFixture } from "../../test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { WorkspaceScopeContext } from "../app-state-contexts";
import { WorkspaceActivityProvider } from "./workspace-activity-provider";

const chat: AgentChatRef = { kind: "workspace_session", workspaceId: "a", sessionId: "chat" };
const snooze: SessionSnooze = { chat, snoozedAt: 1, wakeAt: null };

type Status = RunnersListResult["runners"][number]["status"];

const createHarness = async (first: Status, second: Status) => {
  const { list, checkouts } = testTwoRunnerWorkspace();
  const workspace: WorkspaceRecord = createWorkspaceRecordFixture({ workspaceId: "a", checkouts });
  const listOf = (statuses: Status[], revision: number): RunnersListResult => ({
    ...list,
    revision,
    runners: list.runners.map((runner, index) => ({ ...runner, status: statuses[index]! })),
  });
  let saved: SessionSnooze[] = [];
  const streams = createLiveSessionStreams();
  const reads = mock(async () => [...saved]);
  const sideChatReads = mock(async () => []);
  const set = mock(async (): Promise<undefined> => {
    saved = [snooze];
  });
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      observeAgentSessionLive: async (scope, listener) => {
        const stop = streams.observe(scope, listener);
        listener(
          createLiveSnapshotEnvelope({
            ...scope,
            sequence: 1,
            sessions: [],
            isConnectionSnapshot: true,
          }),
        );
        return stop;
      },
      client: {
        sessionSnoozesList: reads,
        sideChatsList: sideChatReads,
        sessionSnoozeSet: set,
        sessionSnoozeWake: async () => {
          saved = [];
        },
        workspaceSessionListArchived: async () => [],
      },
    }),
  });
  const { queryClient } = connection;
  queryClient.setQueryData(runnerQueryKeys.list, listOf([first, second], 0));
  await queryClient.fetchQuery(sideChatInventoryOptions({ workspaceId: "a" }));
  const wrapper = ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceScopeContext value={{ workspaces: [workspace], activeWorkspace: workspace }}>
        <WorkspaceActivityProvider>{children}</WorkspaceActivityProvider>
      </WorkspaceScopeContext>
    </ClientConnectionProvider>
  );
  const harness = createHookHarness(
    () => ({
      list: useQuery(sessionSnoozesOptions({ workspaceId: "a" })).data,
      sideChats: useQuery(sideChatInventoryOptions({ workspaceId: "a" })).data,
      actions: useSessionSnooze(),
    }),
    undefined,
    { wrapper },
  );
  await harness.mount();
  await harness.waitFor(({ list: rows }) => rows !== undefined);
  let revision = 0;
  return {
    ...harness,
    reads,
    sideChatReads,
    set,
    streams,
    setSaved: (rows: SessionSnooze[]) => {
      saved = rows;
    },
    setStatuses: (...statuses: Status[]) =>
      act(async () => {
        revision += 1;
        queryClient.setQueryData(runnerQueryKeys.list, listOf(statuses, revision));
        // TanStack Query notifies its readers in the next task.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }),
    dispose: async () => {
      await harness.unmount();
      await connection.dispose();
    },
  };
};

test("snooze and wake show while every runner of the workspace is offline", async () => {
  const h = await createHarness("offline", "revoked");
  try {
    expect(h.streams.active.size).toBe(0);
    await act(() => h.getLatest().actions.snooze(chat, null));
    await h.waitFor(({ list }) => list?.length === 1);
    await act(() => h.getLatest().actions.wake(chat));
    await h.waitFor(({ list }) => list?.length === 0);
    expect(h.reads).toHaveBeenCalledTimes(3);
  } finally {
    await h.dispose();
  }
});

test("a refused snooze reads nothing again", async () => {
  const h = await createHarness("offline", "offline");
  try {
    h.set.mockImplementation(async () => {
      throw new Error("Reload the session list.");
    });
    await act(() => h.getLatest().actions.snooze(chat, null));
    expect(h.reads).toHaveBeenCalledTimes(1);
  } finally {
    await h.dispose();
  }
});

test("an online runner streams the change, so a command reads nothing again", async () => {
  const h = await createHarness("online", "offline");
  try {
    await act(() => h.getLatest().actions.snooze(chat, null));
    expect(h.reads).toHaveBeenCalledTimes(1);
    expect(h.getLatest().list).toEqual([]);
    await act(async () =>
      h.streams.current({ runnerId: TEST_RUNNER_ID, workspaceId: "a" })!.emit({
        type: "session_snooze_changed",
        runnerId: TEST_RUNNER_ID,
        workspaceId: "a",
        chat,
        snooze,
      }),
    );
    await h.waitFor(({ list }) => list?.length === 1);
    expect(h.reads).toHaveBeenCalledTimes(1);
  } finally {
    await h.dispose();
  }
});

test("the first snapshot of each stream reads no saved list again", async () => {
  const h = await createHarness("online", "online");
  try {
    expect(h.streams.active.size).toBe(2);
    expect(h.sideChatReads).toHaveBeenCalledTimes(1);
    expect(h.reads).toHaveBeenCalledTimes(1);
  } finally {
    await h.dispose();
  }
});

test.each(["offline from the start", "offline later"])(
  "a reconnected runner reads the changes of other clients once: %s",
  async (start) => {
    const h = await createHarness(start === "offline later" ? "online" : "offline", "offline");
    try {
      if (start === "offline later") await h.setStatuses("offline", "offline");
      expect(h.streams.active.size).toBe(0);
      expect(h.reads).toHaveBeenCalledTimes(1);
      h.setSaved([snooze]);
      await h.setStatuses("online", "offline");
      await h.waitFor(({ list }) => list?.length === 1);
      // A status change of the other runner starts no read for this one.
      await h.setStatuses("online", "recovering");
      expect(h.reads).toHaveBeenCalledTimes(2);
      expect(h.sideChatReads).toHaveBeenCalledTimes(2);
    } finally {
      await h.dispose();
    }
  },
);
