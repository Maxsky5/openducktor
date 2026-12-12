import { createSessionMessagesState } from "../support/messages";
import { sessionMessagesToArray } from "../../../test-support/session-message-test-helpers";
import { expect, test } from "bun:test";
import type { AgentSessionRecord, WorkflowLaunchResult } from "@openducktor/contracts";
import { QueryClient } from "@tanstack/react-query";
import { createAgentSessionsStore } from "../../agent-sessions-store";
import { agentSessionQueryKeys } from "../../../queries/agent-sessions";
import { projectWorkflowLaunch } from "./workflow-launch-projection";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const model = { runtimeKind: "codex" as const, providerId: "openai", modelId: "model" };
const outcome: WorkflowLaunchResult = {
  workspaceId: "workspace",
  taskId: "task",
  role: "build",
  status: "completed",
  startMode: "fresh",
  model,
  session: {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "saved",
    runtimeKind: "codex",
    workingDirectory: "/worktree",
    startedAt: "2026-10-04T00:00:00.000Z",
    status: "idle",
  },
};

test("registers saved preparation ownership before live delivery without reading history", () => {
  const store = createAgentSessionsStore("workspace");
  const queryClient = new QueryClient();
  const key = agentSessionQueryKeys.list({ workspaceId: "workspace" }, "task");
  queryClient.setQueryData(key, []);
  projectWorkflowLaunch(store, queryClient, outcome);
  expect(store.getSessionSnapshot(outcome.session!)).toMatchObject({
    sessionAssociation: {
      kind: "workflow",
      workspaceId: "workspace",
      taskId: "task",
      role: "build",
    },
    livePresence: "present",
    status: "idle",
    selectedModel: model,
    historyLoadState: "not_requested",
  });
  expect(queryClient.getQueryData<AgentSessionRecord[]>(key)).toEqual([
    expect.objectContaining({ externalSessionId: "saved", role: "build" }),
  ]);
  queryClient.clear();
});

test.each(["both", "store", "cache"] as const)(
  "a late launch response preserves the model already bound in the %s",
  (binding) => {
    const store = createAgentSessionsStore("workspace");
    const queryClient = new QueryClient();
    const key = agentSessionQueryKeys.list({ workspaceId: "workspace" }, "task");
    const selectedModel = { ...model, modelId: "new-model" };
    const record: AgentSessionRecord = {
      ...outcome.session!,
      role: outcome.role,
      selectedModel,
    };
    if (binding !== "cache") {
      projectWorkflowLaunch(store, queryClient, outcome);
      store.updateSession(outcome.session!, (session) => ({ ...session, selectedModel }));
    }
    queryClient.setQueryData(key, binding === "store" ? [] : [record]);

    projectWorkflowLaunch(store, queryClient, outcome);

    expect(store.getSessionSnapshot(outcome.session!)?.selectedModel).toEqual(selectedModel);
    expect(queryClient.getQueryData<AgentSessionRecord[]>(key)?.[0]?.selectedModel).toEqual(
      selectedModel,
    );
    queryClient.clear();
  },
);

test("preparation presentation preserves newer activity and cannot populate a different workspace view", () => {
  const store = createAgentSessionsStore("workspace");
  const queryClient = new QueryClient();
  projectWorkflowLaunch(store, queryClient, outcome);
  store.updateSession(outcome.session!, (session) => ({
    ...session,
    status: "running",
    pendingQuestions: [{ requestId: "new-question", questions: [] }],
  }));
  projectWorkflowLaunch(store, queryClient, outcome);
  expect(store.getSessionSnapshot(outcome.session!)?.pendingQuestions).toHaveLength(1);
  expect(store.getSessionSnapshot(outcome.session!)?.status).toBe("running");
  const other = createAgentSessionsStore("other");
  projectWorkflowLaunch(other, queryClient, outcome);
  expect(other.listSessionSnapshots()).toEqual([]);
  queryClient.clear();
});

test("a failed launch registers its saved session without claiming live presence", () => {
  const store = createAgentSessionsStore("workspace");
  const queryClient = new QueryClient();
  projectWorkflowLaunch(store, queryClient, {
    ...outcome,
    status: "failed",
    failure: { message: "Kickoff failed", cleanupErrors: [] },
  });
  const session = store.getSessionSnapshot(outcome.session!);
  expect(session).toMatchObject({
    sessionAssociation: {
      kind: "workflow",
      workspaceId: "workspace",
      taskId: "task",
      role: "build",
    },
    historyLoadState: "not_requested",
  });
  expect(session?.livePresence).not.toBe("present");
  queryClient.clear();
});

test("a launch without a saved session changes nothing", () => {
  const store = createAgentSessionsStore("workspace");
  const queryClient = new QueryClient();
  const key = agentSessionQueryKeys.list({ workspaceId: "workspace" }, "task");
  queryClient.setQueryData(key, []);
  const { session: _session, ...withoutSession } = outcome;
  projectWorkflowLaunch(store, queryClient, {
    ...withoutSession,
    status: "failed",
    failure: { message: "Runtime is offline", cleanupErrors: [] },
  });
  expect(store.listSessionSnapshots()).toEqual([]);
  expect(queryClient.getQueryData<AgentSessionRecord[]>(key)).toEqual([]);
  queryClient.clear();
});

test("selects each workspace saved binding across two switches while native history stays live", () => {
  const first = { workspaceId: "first-workspace" };
  const second = { workspaceId: "second-workspace" };
  // Each workspace has its own session store. The registry finds the store of a launch.
  const stores = new Map([
    [first.workspaceId, createAgentSessionsStore(first.workspaceId)],
    [second.workspaceId, createAgentSessionsStore(second.workspaceId)],
  ]);
  const store = {
    ...createAgentSessionsStore(),
    getWorkspaceStore: (workspaceId: string) => stores.get(workspaceId) ?? null,
  };
  const queryClient = new QueryClient();
  const firstRecord: AgentSessionRecord = {
    ...outcome.session!,
    role: "build",
    selectedModel: { ...model, modelId: "first-model" },
  };
  const secondRecord: AgentSessionRecord = {
    ...outcome.session!,
    role: "qa",
    selectedModel: { ...model, modelId: "second-model" },
  };
  const firstKey = agentSessionQueryKeys.list(first, "task");
  const secondKey = agentSessionQueryKeys.list(second, "task");
  queryClient.setQueryData(firstKey, [firstRecord]);
  queryClient.setQueryData(secondKey, [secondRecord]);
  const messages = createSessionMessagesState("saved", [
    {
      id: "native-message",
      role: "user",
      content: "Keep native history",
      timestamp: "2026-10-04T00:01:00Z",
    },
  ]);
  for (const selected of [first, second]) {
    projectWorkflowLaunch(store, queryClient, { ...outcome, ...selected });
    stores.get(selected.workspaceId)!.updateSession(outcome.session!, (session) => ({
      ...session,
      messages,
      status: "running",
      livePresence: "present",
    }));
  }
  for (const selected of [second, first, second]) {
    const expected = selected === first ? firstRecord : secondRecord;
    projectWorkflowLaunch(store, queryClient, { ...outcome, ...selected, role: expected.role });
    const projected = stores.get(selected.workspaceId)!.getSessionSnapshot(outcome.session!)!;
    expect(projected.sessionAssociation).toEqual({
      kind: "workflow",
      workspaceId: selected.workspaceId,
      taskId: "task",
      role: expected.role,
    });
    expect(projected.selectedModel).toEqual(expected.selectedModel);
    expect(projected.status).toBe("running");
    expect(sessionMessagesToArray(projected).map(({ content }) => content)).toEqual([
      "Keep native history",
    ]);
    expect(queryClient.getQueryData(firstKey)).toEqual([firstRecord]);
    expect(queryClient.getQueryData(secondKey)).toEqual([secondRecord]);
  }
  queryClient.clear();
});
