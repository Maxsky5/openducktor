import {
  specPlanBuildWorkflow,
  createTaskWorkflow,
  taskWorkflowDescriptor,
} from "@openducktor/workflows";
import { workflowRoleCatalog } from "@openducktor/workflows/test-support";
import { promptOverrideKey } from "@openducktor/contracts";
import {
  createSettingsSnapshotFixture,
  createTaskCardFixture,
} from "../../test-support/shared-test-fixtures";
import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import { effectiveRepoConfigFixture } from "../../test-support/repo-config-fixture";
import { act, renderHook } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import type {
  TaskWorktreeSummary,
  WorkflowLaunchResult,
  WorkflowLaunchRequest,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import type { ClientConnection } from "../../connection/client-connection";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import type { StartupProgressListener } from "../../connection/host-connection";
import { createAgentSessionsStore } from "../agent-sessions-store";
import { AgentOperationsContext, AgentSessionsContext } from "../session-contexts";
import { taskWorktreeQueryOptions } from "../../queries/build-runtime";
import { terminalQueryKeys } from "../../queries/terminals";
import type { AgentOperationsContextValue } from "../../types/session-slices";
import { useSessionStartWorkflowRunner } from "./use-session-start-workflow-runner";
import { useSessionStartContext } from "./use-session-start-context";
import type { SessionStartNotificationPublisher } from "./session-start-orchestration";
import { createAgentOperationsFixture } from "../../test-support/agent-operations-fixture";
import { createStartupLiveSourceFake } from "../../test-support/startup-live-source-fake";
import type { AgentMessageSendReceipt } from "../../types/agent-orchestrator";
import {
  registerStartupLiveSource,
  releaseStartupPreparationCheckout,
} from "../startup/startup-prepared-handoff";
import { startupIsPending } from "../startup/startup-navigation";
import { startupFailureRows } from "../startup/startup-trace";
import { TEST_RUNNER_ID, testWorkspaceRecordCheckouts } from "../../test-support/runner-fixture";

const createConnection = (client: Partial<HostClient>): ClientConnection => {
  const connection = createTestClientConnection({
    client,
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  });
  createStartupLiveSourceFake(connection.queryClient);
  return connection;
};

const createWrapper = (
  connection: ClientConnection,
  operations: AgentOperationsContextValue = createAgentOperationsFixture(),
) => {
  const store = createAgentSessionsStore("/repo");
  const wrapper = ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>
      <AgentSessionsContext value={store}>
        <AgentOperationsContext value={operations}>{children}</AgentOperationsContext>
      </AgentSessionsContext>
    </ClientConnectionProvider>
  );
  return wrapper;
};

const workspace = {
  workspaceId: "workspace",
  workspaceName: "Workspace",
  checkouts: testWorkspaceRecordCheckouts(),
};

test("a local launch guard leaves confirmed unsaved feedback without dispatch", async () => {
  const launch = mock(async (): Promise<WorkflowLaunchResult> => {
    throw new Error("Unexpected host dispatch");
  });
  const connection = createConnection({ agentSessionWorkflowLaunch: launch });
  const view = renderHook(() => useSessionStartWorkflowRunner({ workspace }), {
    wrapper: createWrapper(connection),
  });
  try {
    await act(async () => {
      try {
        await view.result.current({
          task: createTaskCardFixture({ id: "task" }),
          request: {
            taskId: "task",
            role: "build",
            launchActionId: "build_implementation_start",
            postStartAction: "none",
            assertBeforeLaunch: () => {
              throw new Error("The task changed before submission.");
            },
          },
          decision: {
            startMode: "fresh",
            selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "model" },
          },
        });
      } catch {
        /* The retained progress reports this rejected submission. */
      }
    });
    expect(launch).not.toHaveBeenCalled();
    const attempt = connection.startupAttempts.getSnapshot()[0];
    expect(attempt?.ownership.state).toBe("not_saved");
    expect(attempt?.status).toEqual({ phase: "failed", confirmation: "current" });
    expect(attempt?.error).toBe("The task changed before submission.");
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test.each([
  { outcome: "accepted", invalidatedAt: "none" },
  { outcome: "accepted", invalidatedAt: "retry" },
  { outcome: "queued", invalidatedAt: "none" },
  { outcome: "queued", invalidatedAt: "retry" },
  { outcome: "acknowledged", invalidatedAt: "none" },
  { outcome: "acknowledged", invalidatedAt: "retry" },
  { outcome: "accepted", invalidatedAt: "repair" },
  { outcome: "accepted", invalidatedAt: "observation" },
] as const)(
  "repairs the saved workflow and retains $outcome retry with preparation invalidated at $invalidatedAt",
  async ({ outcome, invalidatedAt }) => {
    const requests: WorkflowLaunchRequest[] = [];
    const record = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "saved",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/worktree",
      role: "build" as const,
      startedAt: "2026-10-26T00:00:00Z",
      selectedModel: null,
    };
    const native = { ...record, status: "idle" as const };
    const connection = createConnection({
      agentSessionWorkflowLaunch: async (request) => {
        requests.push(request);
        if (!request.startup) throw new Error("Missing startup context");
        const base = { ...workspace, taskId: "task", role: "build" as const, session: native };
        if (requests.length === 1)
          return {
            ...base,
            status: "failed",
            failure: { message: "Workflow update failed", cleanupErrors: [] },
            unsentInstruction: [{ kind: "text", text: "Continue" }],
            startupProgress: {
              ...workspace,
              context: request.startup,
              hostInstanceId: "host",
              revision: 1,
              scope: { kind: "task", taskId: "task", role: "build" },
              phase: "failed",
              steps: [],
              ownership: { state: "saved", target: { kind: "task", record } },
              instruction: { state: "not_sent" },
            },
          };
        const startupProgress = live.prepared({
          workspaceId: workspace.workspaceId,
          context: request.startup,
          scope: { kind: "task", taskId: "task", role: "build" },
          ownership: { state: "saved", target: { kind: "task", record, runtimeSession: native } },
        });
        if (invalidatedAt === "repair") live.remove(startupProgress.prepared!.ref);
        return { ...base, status: "completed", startupProgress };
      },
    });
    const live = createStartupLiveSourceFake(connection.queryClient);
    const sendAgentMessage = mock(
      async (
        recipient: Parameters<AgentOperationsContextValue["sendAgentMessage"]>[0],
      ): Promise<AgentMessageSendReceipt> => {
        if (invalidatedAt === "retry")
          live.remove({ ...recipient, workspaceId: workspace.workspaceId });
        if (outcome === "queued") return { outcome, recipient };
        if (outcome === "acknowledged")
          return {
            outcome,
            recipient,
            submissionId: "retry-submission",
            postAcceptanceFailure: "The transcript update failed after acceptance.",
          };
        return {
          outcome: "accepted" as const,
          recipient,
          acceptedMessage: { type: "command_accepted" as const, commandName: "Continue" },
          postAcceptanceFailure: null,
        };
      },
    );
    const view = renderHook(() => useSessionStartWorkflowRunner({ workspace }), {
      wrapper: createWrapper(connection, createAgentOperationsFixture({ sendAgentMessage })),
    });
    try {
      await act(async () => {
        await view.result.current({
          task: createTaskCardFixture({ id: "task" }),
          request: {
            taskId: "task",
            role: "build",
            launchActionId: "build_after_human_request_changes",
            postStartAction: "send_message",
            message: "Continue",
            beforeStartAction: { eventId: "human-request-changes" },
          },
          decision: {
            startMode: "fresh",
            selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "model" },
            targetBranch: { branch: "main" },
          },
        });
      });
      const id = connection.startupAttempts.getSnapshot()[0]!.id;
      expect(connection.startupAttempts.getAttempt(id)?.recoveryActions?.[0]?.kind).toBe("repair");
      if (invalidatedAt === "observation") {
        releaseStartupPreparationCheckout(connection.queryClient, {
          runnerId: TEST_RUNNER_ID,
          workspaceId: workspace.workspaceId,
        });
        registerStartupLiveSource(connection.queryClient, {
          observeWorkspace: () => () => {},
          observeAgentSessionLive: async () => {
            throw new Error("Reopen the workspace to observe session progress.");
          },
        });
      }
      await act(async () => {
        const repair = connection.startupAttempts.getAttempt(id)?.recoveryActions?.[0]?.run();
        if (invalidatedAt === "observation")
          expect(connection.startupAttempts.getAttempt(id)?.status.phase).toBe("submitting");
        await repair;
      });
      if (invalidatedAt === "observation") {
        expect(requests).toHaveLength(1);
        const failed = connection.startupAttempts.getAttempt(id);
        expect(failed?.ownership).toEqual({ state: "saved", target: { kind: "task", record } });
        expect(failed?.status).toEqual({ phase: "failed", confirmation: "current" });
        expect(failed?.error).toBe("Reopen the workspace to observe session progress.");
        expect(sendAgentMessage).not.toHaveBeenCalled();
        return;
      }
      expect(requests).toHaveLength(2);
      expect(requests[1]).toMatchObject({
        policy: {
          actionId: "build_after_human_request_changes",
          decision: { startMode: "reuse", sourceSession: { externalSessionId: "saved" } },
        },
        instruction: { kind: "none" },
      });
      expect(requests[1]).not.toHaveProperty("beforeStartAction");
      expect(requests[1]).not.toHaveProperty("targetBranch");
      expect(sendAgentMessage).not.toHaveBeenCalled();
      if (invalidatedAt === "repair") {
        const settled = connection.startupAttempts.getAttempt(id);
        expect(settled?.status.confirmation).toBe("unconfirmed");
        expect(settled?.recoveryActions ?? []).toEqual([]);
        expect(settled?.instruction?.state).toBe("not_sent");
        expect(settled?.error).toContain("Check the session");
        return;
      }
      expect(connection.startupAttempts.getAttempt(id)?.status.phase).toBe("failed");
      expect(connection.startupAttempts.getAttempt(id)?.recoveryActions?.[0]?.kind).toBe(
        "retry_message",
      );
      const retryMessage = connection.startupAttempts.getAttempt(id)?.recoveryActions?.[0]?.run;
      await act(async () => {
        await retryMessage?.();
      });
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
      const settled = connection.startupAttempts.getAttempt(id);
      expect(settled?.instruction?.state).toBe(outcome === "queued" ? "queued" : "accepted");
      expect(settled?.recoveryActions ?? []).toEqual([]);
      if (invalidatedAt === "retry") {
        expect(settled?.status.confirmation).toBe("unconfirmed");
        expect(settled?.status.phase).not.toBe("ready");
        expect(settled?.error).toContain(
          outcome === "queued" ? "The message is queued" : "The message was sent",
        );
        expect(settled?.error).toContain("Check the session");
      } else expect(settled?.status.phase).toBe("ready");
      if (outcome === "acknowledged")
        expect(settled?.error).toContain("The transcript update failed after acceptance.");
      await act(async () => {
        await retryMessage?.();
      });
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      await connection.dispose();
    }
  },
);

test.each(["completed", "failed", "disconnected"] as const)(
  "manual launch refreshes the requested worktree and task terminals: %s",
  async (result) => {
    let worktree: TaskWorktreeSummary | null = null;
    const agentSessionWorkflowLaunch: HostClient["agentSessionWorkflowLaunch"] = mock(
      async (request): Promise<WorkflowLaunchResult> => {
        worktree = { workingDirectory: "/repo/task-worktree" };
        if (result === "disconnected") throw new Error("Connection closed after worktree creation");
        const base: WorkflowLaunchResult = {
          workspaceId: request.workspaceId,
          taskId: request.taskId,
          role: "build",
          status: result,
          startMode: "fresh",
        };
        if (result === "failed")
          return {
            ...base,
            failure: { message: "Start failed after worktree creation", cleanupErrors: [] },
          };
        return {
          ...base,
          session: {
            runnerId: TEST_RUNNER_ID,
            externalSessionId: "native",
            runtimeKind: "codex",
            workingDirectory: "/repo/task-worktree",
            startedAt: "2026-10-08T00:00:00Z",
            status: "idle",
          },
        };
      },
    );
    const connection = createConnection({
      taskWorktreeGet: mock(async () => worktree),
      agentSessionWorkflowLaunch,
    });
    const { queryClient } = connection;
    const wrapper = createWrapper(connection);
    const reads = [null, "old-version"].map((taskVersion) =>
      taskWorktreeQueryOptions({
        workspaceId: workspace.workspaceId,
        taskId: "task",
        taskVersion,
      }),
    );
    const otherReads = [
      { workspaceId: workspace.workspaceId, taskId: "other-task" },
      { workspaceId: "other-workspace", taskId: "task" },
    ].map((input) => taskWorktreeQueryOptions(input));
    const terminalKey = terminalQueryKeys.list(TEST_RUNNER_ID, {
      kind: "task",
      workspaceId: workspace.workspaceId,
      taskId: "task",
    });
    const otherTerminalKey = terminalQueryKeys.list(TEST_RUNNER_ID, {
      kind: "task",
      workspaceId: workspace.workspaceId,
      taskId: "other-task",
    });
    for (const key of [terminalKey, otherTerminalKey])
      queryClient.setQueryData(key, { hostInstanceId: "host-1", revision: 1, terminals: [] });
    let unmount: (() => void) | undefined;
    try {
      for (const read of [...reads, ...otherReads])
        expect(await queryClient.fetchQuery(read)).toBeNull();
      const view = renderHook(() => useSessionStartWorkflowRunner({ workspace }), {
        wrapper,
      });
      unmount = view.unmount;
      let error: unknown;
      await act(async () => {
        try {
          await view.result.current({
            task: createTaskCardFixture({ id: "task-1" }),
            request: {
              taskId: "task",
              role: "build",
              launchActionId: "build_implementation_start",
              postStartAction: "none",
            },
            decision: {
              startMode: "fresh",
              selectedModel: { runtimeKind: "codex", providerId: "provider", modelId: "model" },
            },
          });
        } catch (cause) {
          error = cause;
        }
      });
      if (result === "completed") expect(error).toBeUndefined();
      else expect(error).toBeInstanceOf(Error);
      for (const read of reads)
        expect(await queryClient.fetchQuery(read)).toEqual({
          workingDirectory: "/repo/task-worktree",
        });
      for (const read of otherReads) expect(await queryClient.fetchQuery(read)).toBeNull();
      expect(queryClient.getQueryState(terminalKey)?.isInvalidated).toBe(result !== "disconnected");
      expect(queryClient.getQueryState(otherTerminalKey)?.isInvalidated).toBe(false);
    } finally {
      unmount?.();
      queryClient.clear();
    }
  },
);

test.each(["acknowledged", "uncertain", "refused", "not_sent"] as const)(
  "retains a busy saved-session message retry until it settles as %s",
  async (outcome) => {
    const record = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "native",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/task-worktree",
      startedAt: "2026-10-08T00:00:00Z",
      role: "build" as const,
      selectedModel: null,
    };
    const native = { ...record, status: "idle" as const };
    let publish: StartupProgressListener | undefined;
    const agentSessionWorkflowLaunch: HostClient["agentSessionWorkflowLaunch"] = mock(
      async (request): Promise<WorkflowLaunchResult> => {
        if (!request.startup) throw new Error("Missing startup context");
        const prepared = live.prepared({
          workspaceId: workspace.workspaceId,
          context: request.startup,
          scope: { kind: "task", taskId: "task", role: "build" },
          ownership: {
            state: "saved",
            target: { kind: "task", record, runtimeSession: native },
          },
        });
        await publish?.({
          channel: "openducktor://session-startup-progress",
          payload: { ...prepared, phase: "running", instruction: { state: "submitting" } },
        });
        return {
          workspaceId: request.workspaceId,
          taskId: request.taskId,
          role: "build",
          status: "failed",
          startMode: "fresh",
          session: native,
          unsentInstruction: [{ kind: "text", text: "Continue" }],
          failure: { message: "Runtime rejected the message", cleanupErrors: [] },
          startupProgress: {
            ...prepared,
            revision: prepared.revision + 1,
            phase: "failed",
            instruction: { state: "not_sent" },
          },
        };
      },
    );
    const sent = Promise.withResolvers<AgentMessageSendReceipt | null>();
    const sendAgentMessage = mock(
      async (
        _recipient: Parameters<AgentOperationsContextValue["sendAgentMessage"]>[0],
        ..._args: [Parameters<AgentOperationsContextValue["sendAgentMessage"]>[1]]
      ): Promise<AgentMessageSendReceipt | null> => sent.promise,
    );
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        client: { agentSessionWorkflowLaunch },
        subscribeStartupProgress: async (listener) => {
          publish = listener;
          return () => {};
        },
      }),
    });
    const live = createStartupLiveSourceFake(connection.queryClient);
    const view = renderHook((current) => useSessionStartWorkflowRunner({ workspace: current }), {
      initialProps: workspace,
      wrapper: createWrapper(connection, createAgentOperationsFixture({ sendAgentMessage })),
    });
    let retry: void | Promise<void> = undefined;
    try {
      await act(async () => {
        const started = await view.result.current({
          task: createTaskCardFixture({ id: "task" }),
          request: {
            taskId: "task",
            role: "build",
            launchActionId: "build_implementation_start",
            postStartAction: "send_message",
            message: "Continue",
          },
          decision: {
            startMode: "fresh",
            selectedModel: { runtimeKind: "codex", providerId: "provider", modelId: "model" },
          },
        });
        expect(started.postStartActionError?.message).toBe("Runtime rejected the message");
      });
      const attempt = connection.startupAttempts.getSnapshot()[0]!;
      expect(attempt.status).toEqual({ phase: "failed", confirmation: "current" });
      expect(attempt.instruction?.state).toBe("not_sent");
      expect(attempt.recoveryActions?.[0]?.kind).toBe("retry_message");
      expect(sendAgentMessage).not.toHaveBeenCalled();
      const retryMessage = attempt.recoveryActions![0]!.run;
      await act(async () => {
        retry = retryMessage();
        await retryMessage();
      });
      const operation = attempt.operations[0];
      if (!publish || !operation) throw new Error("Missing initial startup progress");
      const result = { type: "exited" as const, exitCode: 0, signal: null, outputTail: ["Ready"] };
      const progress = {
        ...operation,
        revision: operation.revision + 1,
        steps: [
          {
            id: "setup",
            label: "Run setup",
            state: "completed" as const,
            details: [],
            action: {
              actionId: "setup",
              command: "bun install",
              waitBeforeAgentStart: false,
              result,
            },
          },
        ],
      };
      await act(async () => {
        await publish!({
          channel: "openducktor://session-startup-progress",
          payload: progress,
        });
      });
      view.rerender({ ...workspace, checkouts: testWorkspaceRecordCheckouts() });
      const pending = connection.startupAttempts.getAttempt(attempt.id);
      expect(pending?.presentation).toBe("inline");
      expect(pending?.status).toEqual({ phase: "submitting", confirmation: "current" });
      expect(startupIsPending(pending)).toBe(true);
      expect(pending?.recoveryActions).toBeUndefined();
      expect(pending?.instruction?.state).toBe("submitting");
      expect(pending?.ownership).toEqual(attempt.ownership);
      expect(pending?.prepared).toEqual(attempt.prepared);
      expect(pending?.operations).toHaveLength(1);
      expect(pending?.operations[0]?.context).toEqual(operation.context);
      expect(pending?.operations[0]?.steps[0]?.action?.result).toEqual(result);
      connection.startupAttempts.dismiss(attempt.id);
      expect(connection.startupAttempts.getAttempt(attempt.id)).toBe(pending);
      expect(agentSessionWorkflowLaunch).toHaveBeenCalledTimes(1);
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
      expect(sendAgentMessage.mock.calls[0]?.[0]).toMatchObject({ externalSessionId: "native" });
      expect(sendAgentMessage.mock.calls[0]?.[1]).toEqual([{ kind: "text", text: "Continue" }]);
      await act(async () => {
        if (outcome === "refused") sent.reject(new Error("Message refused"));
        else if (outcome === "not_sent") sent.resolve(null);
        else if (outcome === "uncertain")
          sent.resolve({ outcome, recipient: native, submissionId: "retried-message" });
        else
          sent.resolve({
            outcome,
            recipient: native,
            submissionId: "retried-message",
            postAcceptanceFailure: null,
          });
        await retry;
      });
      const beforeLateResult = connection.startupAttempts.getAttempt(attempt.id)!;
      const failure = {
        stage: "setup",
        code: "exit",
        message: "Setup failed",
        nextAction: "Inspect setup.",
      };
      await act(async () => {
        await publish!({
          channel: "openducktor://session-startup-progress",
          payload: {
            ...progress,
            revision: progress.revision + 1,
            steps: progress.steps.map((step) => ({
              ...step,
              state: "failed",
              failure,
              action: { ...step.action, result: { ...result, exitCode: 1 } },
            })),
          },
        });
      });
      const settled = connection.startupAttempts.getAttempt(attempt.id);
      expect(settled?.operations[0]?.revision).toBe(progress.revision + 1);
      expect(settled?.error).toBe(beforeLateResult.error);
      expect(settled?.recoveryActions).toEqual(beforeLateResult.recoveryActions);
      expect(settled?.status.successExpiresAt).toBe(beforeLateResult.status.successExpiresAt);
      expect(startupFailureRows(settled!).map(({ step }) => step.failure)).toEqual([failure]);
      if (outcome === "refused" || outcome === "not_sent") {
        expect(settled?.status).toEqual({ phase: "failed", confirmation: "current" });
        expect(settled?.instruction?.state).toBe("not_sent");
        expect(settled?.recoveryActions?.map((action) => action.kind)).toEqual(["retry_message"]);
        expect(startupIsPending(settled)).toBe(false);
        await act(async () => {
          await settled?.recoveryActions?.[0]?.run();
        });
        expect(sendAgentMessage).toHaveBeenCalledTimes(2);
        expect(agentSessionWorkflowLaunch).toHaveBeenCalledTimes(1);
      } else if (outcome === "uncertain") {
        expect(settled?.status).toEqual({ phase: "failed", confirmation: "unconfirmed" });
        expect(settled?.instruction?.state).toBe("unknown");
        expect(settled?.recoveryActions).toEqual([]);
        expect(connection.startupAttempts.isReadyForHandoff(attempt.id)).toBe(false);
      } else expect(connection.startupAttempts.isReadyForHandoff(attempt.id)).toBe(true);
    } finally {
      sent.resolve(null);
      await retry;
      view.unmount();
      await connection.dispose();
    }
  },
);

test.each([
  { context: "none" as const, override: false },
  { context: "none" as const, override: true },
  { context: "human_feedback" as const, override: false },
  { context: "human_feedback" as const, override: true },
])(
  "renders declared message instructions at the shared launch interface: %j",
  async ({ context, override }) => {
    const descriptor = taskWorkflowDescriptor(specPlanBuildWorkflow);
    const step = descriptor.definition.steps.find(
      (step) => step.kind === "agent" && step.roleId === "build",
    );
    if (step?.kind !== "agent") throw new Error("Missing Builder fixture step");
    const launch = step.launchActions.find(({ id }) => id === "build_implementation_start");
    if (!launch) throw new Error("Missing Builder fixture launch");
    launch.template = { kind: "message", id: "messages.custom_feedback" };
    if (context === "none") delete launch.context;
    else launch.context = context;
    const samples = {
      none: { contents: "{{role}}", required: [] as const, expected: "build" },
      human_feedback: {
        contents: "{{humanFeedback}}",
        required: ["humanFeedback"] as const,
        expected: "Revise the introduction.",
      },
    };
    const { contents, required, expected } = samples[context];
    descriptor.templates.push({
      id: "messages.custom_feedback",
      purpose: "message",
      builtinVersion: 1,
      template: `Default {{task.id}}: ${contents}`,
      label: "Custom feedback",
      description: "Custom feedback",
      roleIds: ["build"],
      requiredPlaceholders: [...required],
    });
    const taskWorkflow = createTaskWorkflow(
      descriptor.definition,
      descriptor.templates,
      workflowRoleCatalog([specPlanBuildWorkflow]),
    );
    const dispatch = mock(
      async (_request: WorkflowLaunchRequest): Promise<WorkflowLaunchResult> => {
        throw new Error("Host refused the test launch");
      },
    );
    const connection = createConnection({
      agentSessionWorkflowLaunch: dispatch,
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
      workspaceGetRepoConfig: async () =>
        effectiveRepoConfigFixture({
          workspaceId: workspace.workspaceId,
          workspaceName: "Workspace",
          checkouts: workspace.checkouts,
          branchPrefix: "odt",
          promptOverrides: override
            ? {
                [promptOverrideKey({
                  ownerKind: "workflow",
                  ownerId: descriptor.definition.id,
                  promptId: "messages.custom_feedback",
                })]: {
                  template: `Override {{task.id}}: ${contents}`,
                  baseVersion: 1,
                  enabled: true,
                },
              }
            : {},
        }),
    });
    const view = renderHook(() => useSessionStartWorkflowRunner({ workspace }), {
      wrapper: createWrapper(connection),
    });
    try {
      await act(async () => {
        try {
          await view.result.current({
            task: { ...createTaskCardFixture({ id: "task" }), taskWorkflow },
            request: {
              taskId: "task",
              role: "build",
              launchActionId: launch.id,
              postStartAction: "send_message",
              humanFeedback: "  Revise the introduction.  ",
            },
            decision: {
              startMode: "fresh",
              targetBranch: { remote: "origin", branch: "chosen" },
              selectedModel: { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
            },
          });
        } catch (cause) {
          expect(cause).toMatchObject({ message: "Host refused the test launch" });
        }
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0]?.[0].instruction).toEqual({
        kind: "message",
        parts: [
          {
            kind: "text",
            text: `${override ? "Override" : "Default"} task: ${expected}`,
          },
        ],
      });
    } finally {
      view.unmount();
      await connection.dispose();
    }
  },
);

test.each([
  { change: "owner unmounts", launches: true },
  { change: "workspace changes", launches: false },
] as const)("a background start after its $change", async ({ change, launches }) => {
  const agentSessionWorkflowLaunch = mock(
    async (request: WorkflowLaunchRequest): Promise<WorkflowLaunchResult> => ({
      workspaceId: request.workspaceId,
      taskId: request.taskId,
      role: "build",
      status: "completed",
      startMode: "fresh",
      session: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "native",
        runtimeKind: "codex",
        workingDirectory: "/repo/task-worktree",
        startedAt: "2026-10-08T00:00:00Z",
        status: "idle",
      },
    }),
  );
  const notifications: SessionStartNotificationPublisher = {
    publishSessionStarted: mock(() => {}),
    publishSessionError: mock(async () => true),
    markInAppFeedbackHandled: mock(() => {}),
    reportFailure: mock(() => {}),
  };
  const connection = createConnection({ agentSessionWorkflowLaunch });
  const wrapper = createWrapper(connection);
  const runnerView = renderHook(() => useSessionStartWorkflowRunner({ workspace, notifications }), {
    wrapper,
  });
  // The start form owns the context, as on mobile, where a background start closes its sheet.
  const owner = renderHook(({ key }) => useSessionStartContext(key), {
    initialProps: { key: workspace.workspaceId },
  });
  // The confirmation of the form calls the check of the render that showed it.
  const isCurrent = owner.result.current;
  if (change === "workspace changes") owner.rerender({ key: "other-workspace" });
  let error: unknown;
  try {
    await act(async () => {
      const start = runnerView.result.current({
        task: createTaskCardFixture({ id: "task" }),
        request: {
          taskId: "task",
          role: "build",
          launchActionId: "build_implementation_start",
          postStartAction: "none",
        },
        decision: {
          startMode: "fresh",
          selectedModel: { runtimeKind: "codex", providerId: "provider", modelId: "model" },
        },
        isCurrent,
      });
      if (change === "owner unmounts") owner.unmount();
      await start.catch((cause: unknown) => {
        error = cause;
      });
    });
    if (launches) {
      expect(error).toBeUndefined();
      expect(agentSessionWorkflowLaunch).toHaveBeenCalledTimes(1);
      expect(notifications.publishSessionStarted).toHaveBeenCalledTimes(1);
    } else {
      expect(error).toMatchObject({
        message: "The session start context changed. Start again in the current workspace.",
      });
      expect(agentSessionWorkflowLaunch).not.toHaveBeenCalled();
      expect(notifications.publishSessionStarted).not.toHaveBeenCalled();
    }
  } finally {
    if (change === "workspace changes") owner.unmount();
    runnerView.unmount();
    await connection.dispose();
  }
});

test("retains workflow launch failure message when startupProgress settled failed without a failed step", async () => {
  const failureMessage =
    "Target branch origin/ephemeral no longer exists on remote origin for repository repo on runner Laptop. Retry or select another target branch.";
  const agentSessionWorkflowLaunch: HostClient["agentSessionWorkflowLaunch"] = mock(
    async (request): Promise<WorkflowLaunchResult> => ({
      workspaceId: request.workspaceId,
      taskId: request.taskId,
      role: "build",
      status: "failed",
      startMode: "fresh",
      failure: { message: failureMessage, cleanupErrors: [] },
      startupProgress: request.startup
        ? {
            hostInstanceId: "host-1",
            revision: 1,
            workspaceId: request.workspaceId,
            context: request.startup,
            scope: { kind: "task", taskId: request.taskId, role: request.role },
            ownership: { state: "not_saved" },
            phase: "failed",
            steps: [
              { id: "prepare", label: "Start session", state: "not_run", details: [] },
              { id: "instruction", label: "Send first message", state: "not_run", details: [] },
            ],
          }
        : undefined,
    }),
  );
  const connection = createConnection({ agentSessionWorkflowLaunch });
  const wrapper = createWrapper(connection);
  const runnerView = renderHook(() => useSessionStartWorkflowRunner({ workspace }), { wrapper });
  const startupAttemptId = connection.startupAttempts.begin({
    origin: {
      workspaceId: workspace.workspaceId,
      runnerId: workspace.checkouts[0]!.runnerId,
      scope: { kind: "task", taskId: "task", role: "build" },
    },
    label: "Start Builder session",
    roleLabel: "Builder",
    presentation: "dialog",
    instructionRequired: true,
  });
  let caught: unknown;
  try {
    await act(async () => {
      await runnerView.result
        .current({
          startupAttemptId,
          task: createTaskCardFixture({ id: "task" }),
          request: {
            taskId: "task",
            role: "build",
            launchActionId: "build_implementation_start",
            postStartAction: "none",
          },
          decision: {
            startMode: "fresh",
            selectedModel: { runtimeKind: "codex", providerId: "provider", modelId: "model" },
          },
        })
        .catch((cause: unknown) => {
          caught = cause;
        });
    });
    expect(caught).toBeInstanceOf(Error);
    expect(connection.startupAttempts.getAttempt(startupAttemptId)).toMatchObject({
      status: { phase: "failed", confirmation: "current" },
      error: failureMessage,
    });
  } finally {
    runnerView.unmount();
    await connection.dispose();
  }
});
