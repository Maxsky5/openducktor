import "../../test-support/dom-environment";
import { expect, test } from "bun:test";
import { REMOTE_HISTORY_SUBAGENTS_CAPABILITY } from "@openducktor/contracts";
import type { AgentSessionHistoryMessage, LoadAgentSessionHistoryInput } from "@openducktor/core";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createAgentOperationsFixture } from "../../test-support/agent-operations-fixture";
import { buildMessage } from "../../test-support/agent-chat-transcript-fixtures";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import {
  createAgentSessionFixture,
  createSettingsSnapshotFixture,
} from "../../test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { createAgentSessionsStore } from "../agent-sessions-store";
import { AgentOperationsContext, AgentSessionsContext } from "../session-contexts";
import { type SubagentTreeRoot, useSubagentTree } from "./use-subagent-tree";

const parent = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "root",
  sessionScope: { kind: "repository" as const, workspaceId: "workspace" },
};

const root: SubagentTreeRoot = {
  workspaceId: "workspace",
  parent,
  chat: null,
  links: undefined,
  status: { kind: "ready" },
};

const historyOf = (...ids: string[]): AgentSessionHistoryMessage[] =>
  ids.map((id) => ({
    messageId: `message:${id}`,
    role: "assistant",
    timestamp: "2026-12-21T08:00:00.000Z",
    text: "",
    parts: [
      {
        kind: "subagent",
        messageId: `message:${id}`,
        partId: id,
        correlationKey: id,
        status: "completed",
        description: `Task ${id}`,
        externalSessionId: id,
      },
    ],
  }));

const subagentMessage = (id: string) =>
  buildMessage("system", "", {
    id: `live:${id}`,
    meta: {
      kind: "subagent",
      partId: id,
      correlationKey: id,
      status: "running",
      description: `Task ${id}`,
      externalSessionId: id,
    },
  });

/** Renders the tree with a host whose subagent reads the test answers. */
const renderTree = ({
  read,
  readsSupported = true,
}: {
  read: (input: LoadAgentSessionHistoryInput) => Promise<AgentSessionHistoryMessage[]>;
  readsSupported?: boolean;
}) => {
  const client = {
    subagentsList: async () => [],
    workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
  };
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client,
      hasCapability: (capability) =>
        readsSupported || capability !== REMOTE_HISTORY_SUBAGENTS_CAPABILITY,
    }),
  });
  const store = createAgentSessionsStore("workspace");
  const calls: string[] = [];
  const operations = createAgentOperationsFixture({
    readSessionSubagentHistory: (input) => {
      calls.push(input.externalSessionId);
      return read(input);
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <AgentOperationsContext value={operations}>
        <AgentSessionsContext value={store}>{children}</AgentSessionsContext>
      </AgentOperationsContext>
    </ClientConnectionProvider>
  );
  const view = renderHook(() => useSubagentTree(root), { wrapper });
  return { view, store, calls };
};

test("runs at most four subagent reads at a time, upper levels first", async () => {
  const children = Array.from({ length: 10 }, (_value, index) => `child-${index}`);
  const pending = new Map<string, PromiseWithResolvers<AgentSessionHistoryMessage[]>>();
  const { view, calls } = renderTree({
    read: async ({ externalSessionId }) => {
      if (externalSessionId === "root") return historyOf(...children);
      const deferred = Promise.withResolvers<AgentSessionHistoryMessage[]>();
      pending.set(externalSessionId, deferred);
      return deferred.promise;
    },
  });
  try {
    await waitFor(() => expect(view.result.current.counts.total).toBe(10));
    await waitFor(() => expect(calls).toHaveLength(5));
    expect(calls[0]).toBe("root");
    await act(async () => pending.get(calls[1]!)!.resolve([]));
    await waitFor(() => expect(calls).toHaveLength(6));
    expect(new Set(calls).size).toBe(6);
  } finally {
    view.unmount();
  }
});

test("shows the live rows and an update notice when the host cannot read subagents", async () => {
  const { view, store, calls } = renderTree({
    readsSupported: false,
    read: async () => historyOf("unused"),
  });
  try {
    act(() =>
      store.replaceSession(
        createAgentSessionFixture({ ...parent, messages: [subagentMessage("a")] }),
      ),
    );
    await waitFor(() => expect(view.result.current.counts.total).toBe(1));
    expect(view.result.current.notice).toBe("Update the host to see the subagents of subagents.");
    expect(calls).toEqual([]);
  } finally {
    view.unmount();
  }
});

test("reads a subagent again when its session leaves the live store", async () => {
  const { view, store, calls } = renderTree({
    read: async ({ externalSessionId }) => (externalSessionId === "root" ? historyOf("a") : []),
  });
  try {
    const child = { ...parent, externalSessionId: "a" };
    act(() =>
      store.replaceSession(createAgentSessionFixture({ ...child, livePresence: "present" })),
    );
    await waitFor(() => expect(calls.filter((id) => id === "a")).toHaveLength(1));
    act(() => store.updateSession(child, (session) => ({ ...session, livePresence: "absent" })));
    await waitFor(() => expect(calls.filter((id) => id === "a")).toHaveLength(2));
  } finally {
    view.unmount();
  }
});

test("keeps the same tree while other sessions or text change", async () => {
  const { view, store } = renderTree({
    read: async ({ externalSessionId }) => (externalSessionId === "root" ? historyOf("a") : []),
  });
  try {
    const rootSession = createAgentSessionFixture({
      ...parent,
      messages: [subagentMessage("b")],
    });
    act(() => store.replaceSession(rootSession));
    await waitFor(() => expect(view.result.current.counts.total).toBe(2));
    await waitFor(() => expect(view.result.current.status.kind).toBe("ready"));
    const tree = view.result.current;
    act(() => {
      store.replaceSession(
        createAgentSessionFixture({ ...parent, externalSessionId: "other", messages: [] }),
      );
      // The store keeps the earlier message objects when a part streams.
      store.updateSession(parent, (session) => ({
        ...session,
        messages: {
          ...session.messages,
          items: [...session.messages.items, buildMessage("assistant", "Streamed text")],
          version: session.messages.version + 1,
        },
      }));
    });
    expect(view.result.current).toBe(tree);
  } finally {
    view.unmount();
  }
});
