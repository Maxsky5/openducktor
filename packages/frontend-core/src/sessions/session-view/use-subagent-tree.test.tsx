import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import {
  REMOTE_HISTORY_SUBAGENTS_CAPABILITY,
  type SubagentLink,
  type SubagentRun,
} from "@openducktor/contracts";
import type { AgentSessionHistoryMessage, LoadAgentSessionHistoryInput } from "@openducktor/core";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createAgentOperationsFixture } from "../../test-support/agent-operations-fixture";
import { buildMessage } from "../../test-support/agent-chat-transcript-fixtures";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import {
  subagentHistoryOf as historyOf,
  subagentParent as parent,
} from "../../test-support/subagent-tree-fixture";
import {
  createAgentSessionFixture,
  createSettingsSnapshotFixture,
} from "../../test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixtures";
import { subagentLive } from "../subagent-live";
import { createAgentSessionsStore } from "../agent-sessions-store";
import { AgentOperationsContext, AgentSessionsContext } from "../session-contexts";
import { type SubagentTreeRoot, useSubagentTree } from "./use-subagent-tree";

const root: SubagentTreeRoot = {
  workspaceId: "workspace",
  parent,
  chat: null,
  links: undefined,
};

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
  treeRoot = root,
  subagentsList = async () => [],
}: {
  read: (input: LoadAgentSessionHistoryInput) => Promise<AgentSessionHistoryMessage[]>;
  readsSupported?: boolean;
  treeRoot?: SubagentTreeRoot;
  subagentsList?: () => Promise<SubagentLink[]>;
}) => {
  const client = {
    subagentsList,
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
  const historyLoads: string[] = [];
  const operations = createAgentOperationsFixture({
    loadAgentSessionHistory: async ({ externalSessionId }) => {
      historyLoads.push(externalSessionId);
      return null;
    },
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
  const statuses: string[] = [];
  const rendered = mock(() => {});
  const view = renderHook(
    () => {
      rendered();
      const tree = useSubagentTree(treeRoot);
      if (statuses.at(-1) !== tree.status.kind) statuses.push(tree.status.kind);
      return tree;
    },
    { wrapper },
  );
  return { view, store, calls, statuses, historyLoads, connection, rendered };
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

/** A root whose chat moved from Claude to Codex. Its earlier session is `earlier`. */
const handedOffRoot: SubagentTreeRoot = {
  ...root,
  links: [
    {
      runnerId: TEST_RUNNER_ID,
      from: { externalSessionId: "earlier", runtimeKind: "claude", workingDirectory: "/repo" },
      to: { externalSessionId: "root", runtimeKind: "codex", workingDirectory: "/repo" },
      firstMessageId: "first",
      partialHistory: false,
    },
  ],
};

test("loads on a cold open without an empty state first", async () => {
  const { view, statuses } = renderTree({ read: async () => [] });
  try {
    await waitFor(() => expect(statuses).toEqual(["loading", "ready"]));
    expect(view.result.current.rows).toEqual([]);
  } finally {
    view.unmount();
  }
});

test("fails with a retry when an earlier handoff session of an empty root cannot load", async () => {
  let failing = true;
  const { view, calls } = renderTree({
    treeRoot: handedOffRoot,
    read: async ({ externalSessionId }) => {
      if (externalSessionId === "earlier" && failing) throw new Error("Claude is offline.");
      return externalSessionId === "earlier" ? historyOf("old") : [];
    },
  });
  try {
    await waitFor(() => expect(view.result.current.status.kind).toBe("failed"));
    const status = view.result.current.status;
    expect(status.kind === "failed" && status.reason).toBe("Claude is offline.");
    failing = false;
    act(() => {
      if (status.kind === "failed") status.retry();
    });
    await waitFor(() => expect(view.result.current.counts.total).toBe(1));
    expect(calls.filter((id) => id === "earlier")).toHaveLength(2);
    const [old] = view.result.current.rows;
    expect(old?.kind === "subagent" && old.target?.runtimeKind).toBe("claude");
  } finally {
    view.unmount();
  }
});

test("keeps loading while an earlier handoff session of an empty root still loads", async () => {
  const earlier = Promise.withResolvers<AgentSessionHistoryMessage[]>();
  const { view, calls } = renderTree({
    treeRoot: handedOffRoot,
    read: async ({ externalSessionId }) => (externalSessionId === "earlier" ? earlier.promise : []),
  });
  try {
    await waitFor(() => expect(calls).toContain("root"));
    await waitFor(() => expect(calls).toContain("earlier"));
    expect(view.result.current.status.kind).toBe("loading");
    await act(async () => earlier.resolve([]));
    await waitFor(() => expect(view.result.current.status.kind).toBe("ready"));
  } finally {
    view.unmount();
  }
});

test("shows the load and the failure of the root history while it has no subagents", async () => {
  const { view, store, historyLoads } = renderTree({ read: async () => [] });
  try {
    const rootSession = createAgentSessionFixture({ ...parent, historyLoadState: "loading" });
    act(() => store.replaceSession(rootSession));
    await waitFor(() => expect(view.result.current.status.kind).toBe("loading"));
    act(() =>
      store.updateSession(parent, (session) => ({
        ...session,
        historyLoadState: "failed",
        historyLoadFailure: { code: "request_failed", summary: "Codex is offline.", detail: "x" },
      })),
    );
    const { status } = view.result.current;
    expect(status).toMatchObject({ kind: "failed", reason: "Codex is offline." });
    if (status.kind === "failed") status.retry();
    expect(historyLoads).toEqual(["root"]);
    act(() =>
      store.updateSession(parent, (session) => ({ ...session, historyLoadState: "loaded" })),
    );
    await waitFor(() => expect(view.result.current.status.kind).toBe("ready"));
  } finally {
    view.unmount();
  }
});

test("shows a failed read of the saved subagents with a retry", async () => {
  let failing = true;
  const { view } = renderTree({
    read: async ({ externalSessionId }) => (externalSessionId === "root" ? historyOf("a") : []),
    subagentsList: async () => {
      if (failing) throw new Error("The host database is locked.");
      return [];
    },
  });
  const kinds = () => view.result.current.rows.map((row) => row.kind);
  try {
    await waitFor(() => expect(kinds()).toEqual(["children_failed", "subagent"]));
    const [failure] = view.result.current.rows;
    expect(failure).toMatchObject({ depth: 0, reason: "The host database is locked." });
    failing = false;
    act(() => {
      if (failure?.kind === "children_failed") failure.retry();
    });
    await waitFor(() => expect(kinds()).toEqual(["subagent"]));
  } finally {
    view.unmount();
  }
});

test("only the runs of its own chats change the tree, at all levels", async () => {
  const workspaceId = "workspace";
  const chatOf = (sessionId: string) =>
    ({ kind: "workspace_session", workspaceId, sessionId }) as const;
  const linkOf = (subagentId: string, owner: string): SubagentLink => ({
    kind: "workspace_session",
    parent: chatOf(owner),
    child: chatOf(subagentId),
    subagentId,
    title: `Review ${subagentId}`,
    record: workspaceSessionRecord(subagentId),
  });
  const { view, connection, rendered } = renderTree({
    treeRoot: { ...root, chat: chatOf("root") },
    read: async () => [],
    subagentsList: async () => [linkOf("a", "root"), linkOf("b", "a"), linkOf("z", "other")],
  });
  const report = (owner: string, subagentId: string, status: SubagentRun["status"]) =>
    act(() =>
      subagentLive(connection).observe({
        type: "subagent_run_changed",
        runnerId: TEST_RUNNER_ID,
        workspaceId,
        parent: chatOf(owner),
        run: {
          title: `Review ${subagentId}`,
          subagentId,
          runId: `run-${subagentId}`,
          status,
          startedAt: "2026-03-01T10:00:00Z",
          promptPreview: "Check the change",
          model: {
            runtimeKind: "codex",
            runtimeProfileId: "codex",
            providerId: "openai",
            modelId: "gpt",
          },
          waitingFor: [],
          pendingInput: [],
        },
      }),
    );
  try {
    await waitFor(() => expect(view.result.current.counts.total).toBe(2));
    report("root", "a", "active");
    report("a", "b", "active");
    expect(view.result.current.counts).toMatchObject({ running: 2, total: 2 });
    await waitFor(() => expect(view.result.current.status.kind).toBe("ready"));
    rendered.mockClear();
    report("other", "z", "active");
    report("other", "z", "succeeded");
    expect(rendered).not.toHaveBeenCalled();
    report("a", "b", "succeeded");
    expect(view.result.current.counts).toMatchObject({ running: 1, done: 1 });
  } finally {
    view.unmount();
  }
});
