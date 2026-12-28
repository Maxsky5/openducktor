import { testWorkflowSettings } from "../../test-support/task-workflows";
import { withSettingsConfigMutationTestMethods } from "../../test-support/settings-config-mutations";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { builtinTaskWorkflows, reviewTaskWorkflows } from "../../test-support/task-workflows";
import { withTaskWorkflowSettings } from "../workspaces/task-workflow-settings";
import type { TaskWorkflowResolver } from "../../ports/task-workflow-port";
import { unbatchedPublications } from "../../test-support/live-publication-test-double";
import { expect, mock, test } from "bun:test";
import {
  globalConfigSchema,
  type AgentSessionHistoryMessage,
  type AgentSessionLiveSnapshot,
  type AgentSessionLiveRef,
  type ExternalTaskSyncEvent,
  type NotificationActionOccurrence,
  type NotificationOccurrence,
  type NotificationStreamFrame,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { emptyArtifactSummary, specPlanBuildReference } from "@openducktor/workflows/test-support";
import { agentSessionRefKey } from "@openducktor/core";
import { Stream, Effect } from "effect";
import { HostOperationError, HostPathAccessError } from "../../effect/host-errors";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { withConfigCommit } from "../../adapters/config/config-commit";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import { createTestOpenCodeLiveSessionAdapterPreparer as createOpenCodeLiveSessionAdapterPreparer } from "../../adapters/agent-sessions/opencode-live-session-adapter.test-support";
import {
  createRuntimeHarness,
  runtime,
  ignoreObservationLoss,
} from "../../adapters/agent-sessions/opencode-live-session-adapter.test-support";
import {
  createAgentSessionLiveStateService,
  type AgentSessionLiveStateService,
} from "../agent-sessions/agent-session-live-state-service";
import { createNotificationService } from "./notification-service";
import type { ReadReply } from "./missed-turn-reply";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { displayTitle } from "../../domain/workspace-sessions/workspace-session-title";
import type { TaskService } from "../tasks/task-service";
import { taskCardFixture } from "../../test-support/task-card-fixture";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { selectedRunner, type RunnerRegistryPort } from "../../ports/runner-registry-port";
import { serverConfigOf } from "../../config/server-settings";
import type { ServerConfig } from "../../ports/settings-config-port";
import { createInMemoryProcessStartAdmission } from "../../test-support/in-memory-process-start-admission";
// The server settings hold no checkout, so the notifications route by workspace ID only.
const config = (): ServerConfig =>
  serverConfigOf(
    globalConfigSchema.parse({
      version: 4,
      workspaces: {
        alpha: repoConfigFixture({
          workspaceId: "alpha",
          workspaceName: "Alpha",
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/alpha" } }],
        }),
        beta: repoConfigFixture({
          workspaceId: "beta",
          workspaceName: "Beta",
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/beta" } }],
        }),
      },
    }),
  );
/** The ref of a session in the checkout folder `repoPath`, whose workspace has the folder name. */
const ref = (repoPath = "/alpha", externalSessionId = "root") => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId: repoPath.slice(1),
  externalSessionId,
  workingDirectory: repoPath,
  runtimeKind: "codex" as const,
});
const snapshot = (overrides: Partial<AgentSessionLiveSnapshot> = {}): AgentSessionLiveSnapshot => ({
  ref: ref(),
  activity: "running",
  executionEpisodeId: "episode",
  title: "Native title",
  startedAt: "2026-09-01T00:00:00Z",
  contextUsage: null,
  pendingApprovals: [],
  pendingQuestions: [],
  ...overrides,
});
const question = (requestId: string, blocking = true) => ({
  requestId,
  blocking,
  questions: [{ header: "Choice", question: "What next?", options: [] }],
});
const association = (repoPath = "/alpha", externalSessionId = "root"): WorkspaceSession => ({
  id: `association-${externalSessionId}`,
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  externalSessionId,
  executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
});
const transition = (
  id: string,
  repoPath = "/alpha",
): Extract<ExternalTaskSyncEvent, { kind: "tasks_updated" }> => ({
  kind: "tasks_updated",
  workspaceId: repoPath.slice(1),
  boardChanges: null,
  eventId: id,
  taskIds: ["task"],
  removedTaskIds: [],
  taskSnapshots: [],
  statusChanges: [
    {
      previousStatus: "in_progress",
      task: {
        workflow: specPlanBuildReference(),
        id: "task",
        title: "Task",
        status: "blocked",
      },
    },
  ],
  emittedAt: "2026-09-01T00:00:00Z",
});
// Effect v4 runs each scheduled fiber step in a setImmediate callback. An input passes through
// several queues and fibers before it reaches a frame, so wait a fixed number of event-loop turns.
const flush = async () => {
  for (let turn = 0; turn < 20; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
};
const occurrences = (frames: NotificationStreamFrame[]) =>
  frames.filter((frame) => frame.type === "occurrence");
const harness = (
  options: {
    baseline?: AgentSessionLiveSnapshot[];
    initialRead?: Promise<void>;
    failWorkspace?: string;
    registry?: RunnerRegistryPort;
    live?: Pick<AgentSessionLiveStateService, "attach">;
    taskWorkflows?: TaskWorkflowResolver;
    readReply?: ReadReply;
  } = {},
) => {
  let saved = config();
  const port: SettingsConfigPort = withSettingsConfigMutationTestMethods({
    readConfig: mock(() => Effect.succeed(saved)),
    updateConfig: (change) =>
      Effect.sync(() => {
        saved = change(structuredClone(saved), Object.values(structuredClone(saved).workspaces));
        return saved;
      }),
  });
  const listTasks = mock<TaskService["listTasks"]>(({ workspaceId }) => {
    if (workspaceId === options.failWorkspace)
      return Effect.fail(
        new HostOperationError({ operation: "test.read", message: "Task store unavailable" }),
      );
    return options.initialRead
      ? Effect.promise(() => options.initialRead!).pipe(Effect.as([]))
      : Effect.succeed([]);
  });
  const listAssociations = mock<TaskService["agentSessionsListForTasks"]>(() => Effect.succeed([]));
  const listActive = mock(({ workspaceId }: { workspaceId: string }) =>
    Effect.succeed([association(`/${workspaceId}`)]),
  );
  const attachLive = mock(({ runnerId, workspaceId }: { runnerId: string; workspaceId: string }) =>
    Effect.succeed({
      type: "snapshot" as const,
      runnerId,
      workspaceId,
      sessions: (options.baseline ?? []).filter(
        (entry) => entry.ref.workspaceId === workspaceId && entry.ref.runnerId === runnerId,
      ),
      messageQueues: [],
    }),
  );
  const service = createNotificationService({
    taskWorkflows: options.taskWorkflows ?? builtinTaskWorkflows,
    // Some tests replace port methods after this call, so only a custom workflow wraps the port.
    settingsConfig: options.taskWorkflows
      ? withTaskWorkflowSettings(port, testWorkflowSettings(options.taskWorkflows))
      : port,
    tasks: { listTasks, agentSessionsListForTasks: listAssociations },
    registry:
      options.registry ??
      createTestRunnerRegistry(
        Object.keys(saved.workspaces).map((workspaceId) => ({
          workspaceId,
          runnerId: TEST_RUNNER_ID,
        })),
      ).registry,
    live: options.live ?? { attach: attachLive },
    workspaceSessions: { listActive },
    readReply: options.readReply ?? (() => Effect.succeed(null)),
    boundIdentity: (id) => id,
  });
  const frames: NotificationStreamFrame[] = [];
  const failures: unknown[] = [];
  Effect.runFork(
    service.stream.subscribe({ cursor: null }).pipe(
      Stream.runForEach((frame) =>
        Effect.sync(() => {
          frames.push(frame);
        }),
      ),
      Effect.catch((cause) =>
        Effect.sync(() => {
          failures.push(cause);
        }),
      ),
    ),
  );
  return {
    service,
    frames,
    failures,
    port,
    listTasks,
    listAssociations,
    listActive,
    attachLive,
    config: saved,
  };
};

test("notification startup attaches both checkouts before a slow runner disconnects", async () => {
  const remote = crypto.randomUUID();
  const disconnect = Promise.withResolvers<void>();
  const attached = new Set<string>();
  const runners = createTestRunnerRegistry([
    { workspaceId: "alpha", runnerId: remote },
    { workspaceId: "alpha", runnerId: TEST_RUNNER_ID },
  ]);
  const h = harness({
    registry: runners.registry,
    live: {
      attach: ({ workspaceId, runnerId }) =>
        Effect.gen(function* () {
          const connection = yield* selectedRunner;
          attached.add(connection.authority.runnerId);
          if (connection.authority.runnerId === remote) {
            yield* Effect.promise(() => disconnect.promise);
            yield* runners.detached(connection);
            return yield* new HostOperationError({
              operation: "live.attach",
              message: "Link closed",
            });
          }
          return {
            type: "snapshot" as const,
            runnerId,
            workspaceId,
            sessions: [snapshot({ pendingQuestions: [question("existing")] })],
            messageQueues: [],
          };
        }),
    },
  });
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    expect(attached).toEqual(new Set([remote, TEST_RUNNER_ID]));
    disconnect.resolve();
    await flush();
    const { runners: current } = await Effect.runPromise(runners.registry.list());
    expect(current.find((row) => row.runnerId === remote)?.status).toBe("offline");
    h.service.acceptLive({
      type: "session_upsert",
      session: snapshot({ pendingQuestions: [question("existing"), question("new")] }),
    });
    await flush();
    expect(
      occurrences(h.frames).map(({ selected }) => selected.occurrence.navigationTarget),
    ).toMatchObject([{ session: { runnerId: TEST_RUNNER_ID }, requestId: "new" }]);
    expect(h.frames.filter((frame) => frame.type === "health" && frame.health.message)).toEqual([]);
  } finally {
    disconnect.resolve();
    await Effect.runPromise(h.service.dispose());
    runners.close();
  }
});

test("routes committed task changes by workspace when task IDs match", async () => {
  const h = harness();
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    expect(h.listTasks.mock.calls.map(([scope]) => scope)).toEqual([
      { workspaceId: "alpha" },
      { workspaceId: "beta" },
    ]);
    h.service.acceptTask({ ...transition("only-beta"), workspaceId: "beta" });
    await flush();
    expect(occurrences(h.frames).map((frame) => frame.selected.occurrence)).toMatchObject([
      {
        workspaceId: "beta",
        repositoryLabel: "Beta",
        task: { id: "task" },
        navigationTarget: { workspaceId: "beta" },
      },
    ]);
    const action: NotificationActionOccurrence = {
      occurrenceId: "duplicate-path-action",
      kind: "agent.session_error",
      workspaceId: "beta",
      repositoryLabel: "Beta",
      task: { id: "task" },
      status: "Launch failed",
      navigationTarget: { type: "agent_studio_task", workspaceId: "beta", taskId: "task" },
    };
    await expect(Effect.runPromise(h.service.publishAction(action, "alpha"))).rejects.toThrow(
      "Notification workspace identities do not match",
    );
    expect(
      (await Effect.runPromise(h.service.publishAction(action, "beta"))).occurrence,
    ).toMatchObject({ workspaceId: "beta", navigationTarget: { workspaceId: "beta" } });
    await expect(
      Effect.runPromise(
        h.service.publishAction({
          ...action,
          occurrenceId: "wrong-owner",
          workspaceId: "alpha",
          navigationTarget: {
            type: "agent_studio_task",
            taskId: "task",
            workspaceId: "beta",
          },
        }),
      ),
    ).rejects.toThrow("Notification navigation does not match its workspace");
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});

test("a task change with an unavailable workflow reports health and keeps notifying", async () => {
  const h = harness();
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    const unknown = transition("unknown-workflow");
    unknown.statusChanges[0]!.task.workflow = {
      id: "openducktor-spec-plan-build",
      revision: 999,
    };
    h.service.acceptTask(unknown);
    await flush();
    expect(
      h.frames.some(
        (frame) =>
          frame.type === "health" &&
          frame.health.scope === "alpha" &&
          frame.health.message?.includes(`"openducktor-spec-plan-build" version 999`),
      ),
    ).toBe(true);
    h.service.acceptTask(transition("known-workflow"));
    await flush();
    expect(occurrences(h.frames)).toHaveLength(1);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});

test("a merged task that the pull request sync cannot close notifies and opens the task", async () => {
  const h = harness();
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    h.service.acceptAutoCloseBlocked(
      { workspaceId: "alpha" },
      {
        taskId: "task",
        message: "Saved chats work in a removed worktree.",
        failedAt: "2026-11-03T10:00:00.000Z",
      },
    );
    await flush();

    expect(occurrences(h.frames).map((frame) => frame.selected.occurrence)).toMatchObject([
      {
        kind: "task.auto_close_blocked",
        workspaceId: "alpha",
        repositoryLabel: "Alpha",
        task: { id: "task" },
        status: "Its pull request merged, but the task could not close. Open the task to see why.",
        navigationTarget: {
          type: "kanban_task",
          workspaceId: "alpha",
          taskId: "task",
        },
      },
    ]);
    expect(h.failures).toEqual([]);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});

test("a session archive after a merge notifies Session archived or Session not archived", async () => {
  const h = harness();
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    const session: WorkspaceSession = {
      id: "chat",
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "opencode",
      externalSessionId: "external-chat",
      executionTarget: {
        kind: "local_worktree",
        workingDirectory: "/worktrees/chat",
        branchName: "odt/chat",
        worktreeState: "present",
      },
      roleSnapshot: null,
      selectedModel: null,
      generatedTitle: null,
      manualTitle: "Fix login",
      targetBranch: null,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: 5,
    };
    h.service.acceptSessionAutoArchived({ workspaceId: "alpha" }, session);
    h.service.acceptSessionAutoArchiveBlocked(
      { workspaceId: "alpha" },
      {
        session: { ...session, archivedAt: null },
        message: "The branch is protected.",
        failedAt: "2026-12-21T10:00:00.000Z",
      },
    );
    await flush();

    expect(occurrences(h.frames).map((frame) => frame.selected.occurrence)).toMatchObject([
      {
        kind: "session.auto_archived",
        sessionLabel: "Fix login",
        navigationTarget: {
          type: "archived_workspace_session",
          workspaceId: "alpha",
          sessionId: "chat",
        },
      },
      {
        kind: "session.auto_archive_blocked",
        sessionLabel: "Fix login",
        status:
          "Its pull request merged, but the session was not archived. The branch is protected.",
        navigationTarget: { type: "agent_session", workspaceId: "alpha" },
      },
    ]);
    expect(h.failures).toEqual([]);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});

test("a timed snooze wake notifies with the session to open and its owner", async () => {
  const h = harness();
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    const session = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "root",
      runtimeKind: "codex" as const,
      workingDirectory: "/alpha",
    };
    const chat = {
      workspaceId: "alpha",
      kind: "workspace_session" as const,
      sessionId: "association-root",
    };
    const taskChat = {
      workspaceId: "alpha",
      kind: "task_session" as const,
      taskId: "task",
      role: "build",
      first: {
        runtimeKind: "codex" as const,
        workingDirectory: "/alpha",
        externalSessionId: "first",
      },
    };
    h.service.acceptSnoozeEnded("alpha", { chat, wakeAt: 1_000, session });
    h.service.acceptSnoozeEnded("alpha", { chat: taskChat, wakeAt: 2_000, session });
    // A closed workspace sends no notification.
    h.service.acceptSnoozeEnded("gamma", {
      chat: { ...chat, workspaceId: "gamma" },
      wakeAt: 1,
      session,
    });
    await flush();

    const [chatEnded, taskEnded, ...others] = occurrences(h.frames).map(
      (frame) => frame.selected.occurrence,
    );
    expect(chatEnded).toEqual({
      occurrenceId: `session.snooze_ended:alpha:${handoffChatKey(chat)}:1000`,
      kind: "session.snooze_ended",
      workspaceId: "alpha",
      repositoryLabel: "Alpha",
      sessionLabel: displayTitle(association()),
      status: "Back in the session list of Alpha.",
      navigationTarget: { type: "agent_session", workspaceId: "alpha", session },
    });
    expect(taskEnded).toEqual({
      occurrenceId: `session.snooze_ended:alpha:${handoffChatKey(taskChat)}:2000`,
      kind: "session.snooze_ended",
      workspaceId: "alpha",
      repositoryLabel: "Alpha",
      task: { id: "task" },
      role: "build",
      status: "Back in the session list of Alpha.",
      navigationTarget: { type: "agent_session", workspaceId: "alpha", taskId: "task", session },
    });
    expect(others).toEqual([]);
    expect(h.failures).toEqual([]);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});

test.each(["close", "shutdown"])(
  "%s stops a workspace opened through a config write",
  async (stop) => {
    const h = harness();
    const closed = { ...h.config, workspaces: {} };
    await Effect.runPromise(h.port.updateConfig(() => closed));
    await Effect.runPromise(h.service.initialize());
    const wrapped = withConfigCommit(h.port, h.service.configCommitted);
    await Effect.runPromise(wrapped.updateConfig(() => h.config));
    await flush();
    expect(h.attachLive).toHaveBeenCalledTimes(2);

    const stopped = await Promise.race([
      Effect.runPromise(
        stop === "close" ? wrapped.updateConfig(() => closed) : h.service.dispose(),
      ).then(() => true),
      Bun.sleep(250).then(() => false),
    ]);
    expect(stopped).toBe(true);
    await Effect.runPromise(h.service.dispose());
  },
);

test.each(["before", "after"])(
  "saved OpenCode sessions notify without a browser refresh when the runtime joins %s startup",
  async (order) => {
    const savedRef = { ...ref("/beta"), runtimeKind: "opencode" as const };
    const savedRoot = {
      ...savedRef,
      sessionScope: { kind: "repository" as const, workspaceId: "beta" },
    };
    const readRoots = mock(({ workspaceId }: { runnerId: string; workspaceId: string }) =>
      Effect.succeed(
        workspaceId === savedRoot.workspaceId
          ? [savedRoot, { ...savedRoot, runtimeKind: "codex" as const }]
          : [],
      ),
    );
    const live = createAgentSessionLiveStateService({
      readModelPreferences: (_, id) => Effect.succeed({ name: id }),
      processStartAdmission: createInMemoryProcessStartAdmission(),
      batchPublications: unbatchedPublications,
      adapterRegistry: createLiveSessionAdapterRegistry(),
      runtimeAdmission: { admit: (_runtimeKind, effect) => effect },
      readSessionRootRefs: readRoots,
      faultLog: () => Effect.void,
      publish: (envelope) => h.service.acceptLive(envelope),
    });
    const h = harness({ live });
    h.config.activeWorkspace = "alpha";
    h.listActive.mockImplementation(({ workspaceId }) =>
      Effect.succeed([{ ...association(`/${workspaceId}`), runtimeKind: "opencode" as const }]),
    );
    const native = createRuntimeHarness({
      sessionSources: [
        {
          runnerId: savedRef.runnerId,
          workspaceId: savedRef.workspaceId,
          externalSessionId: savedRef.externalSessionId,
          workingDirectory: savedRef.workingDirectory,
          sessionAssociation: { kind: "repository", workspaceId: "beta" },
          title: "Saved session",
          startedAt: "2026-09-01T00:00:00Z",
          runtimeActivity: "running",
          pendingApprovals: [],
          pendingQuestions: [question("baseline")],
        },
      ],
    });
    const rootBatches: Array<{ workspaceId: string; roots: AgentSessionLiveRef[] }> = [];
    const prepared = await Effect.runPromise(
      createOpenCodeLiveSessionAdapterPreparer({
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        liveSessionLifecycle: live,
        prepareRuntime: async (input) => {
          const prepared = await native.prepareRuntime(input);
          return {
            ...prepared,
            connection: {
              ...prepared.connection,
              readSessionSources: async (workspace, roots) => {
                rootBatches.push({ workspaceId: workspace.workspaceId, roots: roots ?? [] });
                const read = await prepared.connection.readSessionSources(workspace, roots);
                return {
                  ...read,
                  sources: read.sources.filter((source) =>
                    roots?.some(
                      (root) =>
                        root.externalSessionId === source.externalSessionId &&
                        root.workingDirectory === source.workingDirectory,
                    ),
                  ),
                };
              },
            },
          };
        },
      })(runtime, ignoreObservationLoss),
    );
    try {
      if (order === "after") {
        await Effect.runPromise(h.service.initialize());
        await flush();
      }
      await Effect.runPromise(live.registerRuntimeAdapter(prepared.adapter));
      await Effect.runPromise(prepared.startForwarding());
      if (order === "before") await Effect.runPromise(h.service.initialize());
      await flush();
      expect(readRoots).toHaveBeenCalledWith({ runnerId: TEST_RUNNER_ID, workspaceId: "beta" });
      // The shared runtime restores the saved roots of every open workspace exactly once.
      expect(
        rootBatches.toSorted((left, right) => left.workspaceId.localeCompare(right.workspaceId)),
      ).toEqual([
        { workspaceId: "alpha", roots: [] },
        { workspaceId: "beta", roots: [savedRoot] },
      ]);
      expect(
        await Effect.runPromise(live.list({ runnerId: TEST_RUNNER_ID, workspaceId: "beta" })),
      ).toMatchObject([{ ref: savedRef, title: "Saved session" }]);
      expect(occurrences(h.frames)).toEqual([]);
      const rootReads = readRoots.mock.calls.length;
      const sourceReads = native.sessionSourceReadCalls;

      await native.emit({
        type: "session_event",
        externalSessionId: savedRef.externalSessionId,
        event: {
          type: "question_required",
          externalSessionId: savedRef.externalSessionId,
          timestamp: "2026-09-01T00:01:00Z",
          ...question("live"),
        },
      });
      await flush();
      expect(occurrences(h.frames).map((frame) => frame.selected.occurrence)).toMatchObject([
        {
          kind: "agent.question_asked",
          workspaceId: "beta",
          repositoryLabel: "Beta",
          navigationTarget: {
            inputKind: "question",
            session: {
              runnerId: TEST_RUNNER_ID,
              externalSessionId: savedRef.externalSessionId,
              runtimeKind: savedRef.runtimeKind,
              workingDirectory: savedRef.workingDirectory,
            },
          },
        },
      ]);
      await native.emit({
        type: "session_event",
        externalSessionId: savedRef.externalSessionId,
        event: {
          type: "session_error",
          externalSessionId: savedRef.externalSessionId,
          timestamp: "2026-09-01T00:02:00Z",
          message: "Turn failed.",
        },
      });
      await flush();
      expect(occurrences(h.frames).map((frame) => frame.selected.occurrence.kind)).toEqual([
        "agent.question_asked",
        "agent.session_error",
      ]);
      // Live events reach notifications without another saved-root or native source read.
      expect(readRoots).toHaveBeenCalledTimes(rootReads);
      expect(native.sessionSourceReadCalls).toBe(sourceReads);
      expect(sourceReads).toBe(2);
      expect(native.controlCalls).toEqual([]);
    } finally {
      await Effect.runPromise(h.service.dispose());
      await Effect.runPromise(live.releaseRuntime(runtime.runtimeId));
    }
  },
);
test("two browsers add no notification baseline reads and share ordered committed transitions", async () => {
  const h = harness();
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    const second: NotificationStreamFrame[] = [];
    Effect.runFork(
      h.service.stream.subscribe({ cursor: null }).pipe(
        Stream.runForEach((frame) =>
          Effect.sync(() => {
            second.push(frame);
          }),
        ),
        Effect.ignore,
      ),
    );
    const event = transition("mutation");
    if (event.kind === "tasks_updated")
      event.statusChanges.push(
        {
          previousStatus: "blocked",
          task: {
            workflow: specPlanBuildReference(),
            id: "task",
            title: "Task",
            status: "in_progress",
          },
        },
        {
          previousStatus: "in_progress",
          task: {
            workflow: specPlanBuildReference(),
            id: "task",
            title: "Task",
            status: "blocked",
          },
        },
      );
    h.service.acceptTask(event);
    h.service.acceptTask(event);
    h.service.acceptTask(transition("beta-mutation", "/beta"));
    await flush();
    expect(occurrences(h.frames)).toEqual(occurrences(second));
    expect(occurrences(h.frames).map((frame) => frame.selected.occurrence.kind)).toEqual([
      "workflow.blocked",
      "workflow.in_progress",
      "workflow.blocked",
      "workflow.blocked",
    ]);
    expect(h.port.readConfig).toHaveBeenCalledTimes(1);
    expect(h.listTasks).toHaveBeenCalledTimes(2);
    expect(h.attachLive).toHaveBeenCalledTimes(2);
    expect(h.listActive).toHaveBeenCalledTimes(2);
    expect(h.listAssociations).toHaveBeenCalledTimes(2);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});
test("delivers the state notifications of a custom workflow with its default settings", async () => {
  const h = harness({ taskWorkflows: reviewTaskWorkflows });
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    const event = transition("review");
    if (event.kind === "tasks_updated")
      event.statusChanges = [
        {
          previousStatus: "writing",
          task: {
            workflow: { id: "review", revision: 1 },
            id: "task",
            title: "Task",
            status: "reviewing",
          },
        },
        {
          previousStatus: "approval",
          task: {
            workflow: { id: "review", revision: 1 },
            id: "task",
            title: "Task",
            status: "closed",
          },
        },
      ];
    h.service.acceptTask(event);
    await flush();
    const [reviewing, published] = occurrences(h.frames).map((frame) => frame.selected);
    expect(reviewing?.occurrence).toMatchObject({ kind: "workflow.reviewing", role: "editor" });
    expect(published?.occurrence.kind).toBe("workflow.published");
    expect(reviewing?.settings.kinds).toMatchObject({
      "workflow.reviewing": { enabled: true, target: "both", sound: "inherit" },
      "workflow.published": { enabled: true, target: "in_app", sound: "none" },
    });
    expect(Object.keys(reviewing?.settings.kinds ?? {})).not.toContain("workflow.human_review");
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});
test("a session read fault is not a notification observation failure", async () => {
  const h = harness({ baseline: [snapshot()] });
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    h.service.acceptLive(
      {
        type: "fault",
        runnerId: TEST_RUNNER_ID,
        workspaceId: "alpha",
        ref: ref(),
        operation: "opencode-live-session.refresh-session",
        message: "The linked working directory is unavailable.",
        statusUnavailable: true,
      },
      "live",
    );
    h.service.acceptLive(
      { type: "session_upsert", session: snapshot({ pendingQuestions: [question("after")] }) },
      "live",
    );
    await flush();
    expect(h.frames.filter((frame) => frame.type === "health" && frame.health.message)).toEqual([]);
    expect(occurrences(h.frames).map((frame) => frame.selected.occurrence.kind)).toEqual([
      "agent.question_asked",
    ]);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});
test.each<[name: string, removedRunnerId: string, kinds: NotificationOccurrence["kind"][]]>([
  ["keeps its runner", crypto.randomUUID(), ["agent.session_idle"]],
  ["loses its runner", TEST_RUNNER_ID, []],
])("a held idle notification of a parent that %s", async (_name, removedRunnerId, kinds) => {
  const h = harness();
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    const subagent = ref("/alpha", "subagent");
    h.service.acceptLive({ type: "session_upsert", session: snapshot() });
    h.service.acceptSubagentWork({
      parent: ref(),
      subagent,
      state: "working",
      delivery: undefined,
    });
    h.service.acceptLive({
      type: "transcript_event",
      event: {
        type: "session_idle",
        sessionRef: ref(),
        externalSessionId: "root",
        timestamp: "2026-09-01T00:01:00Z",
      },
    });
    await flush();
    expect(occurrences(h.frames)).toEqual([]);
    h.service.acceptRunnerRemoval(removedRunnerId);
    h.service.acceptSubagentWork({
      parent: ref(),
      subagent,
      state: "settled",
      delivery: "unknown",
    });
    await flush();
    expect(occurrences(h.frames).map((frame) => frame.selected.occurrence.kind)).toEqual(kinds);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});
test.each(["baseline", "committed", "deferred"] as const)(
  "workspace notifications use saved titles from %s associations and later renames",
  async (source) => {
    const session = {
      ...association(),
      generatedTitle: "Generated title",
      manualTitle: "Manual title",
    };
    const h = harness({ baseline: [snapshot()] });
    h.listActive.mockImplementation(({ workspaceId }) =>
      Effect.succeed(workspaceId === "alpha" && source === "baseline" ? [session] : []),
    );
    try {
      await Effect.runPromise(h.service.initialize());
      await flush();
      if (source === "committed") h.service.acceptWorkspaceSession("alpha", session);
      h.service.acceptLive(
        { type: "session_upsert", session: snapshot({ pendingQuestions: [question("title")] }) },
        "live",
      );
      await flush();
      if (source === "deferred") {
        expect(occurrences(h.frames)).toEqual([]);
        h.service.acceptWorkspaceSession("alpha", session);
        await flush();
      }
      h.service.acceptWorkspaceSession("alpha", { ...session, manualTitle: null });
      h.service.acceptLive(
        {
          type: "session_upsert",
          session: snapshot({
            pendingApprovals: [
              { requestId: "title", requestType: "permission_grant", title: "Read files" },
            ],
          }),
        },
        "live",
      );
      await flush();
      h.service.acceptWorkspaceSession("alpha", { ...session, manualTitle: "Renamed ".repeat(30) });
      h.service.acceptLive(
        {
          type: "transcript_event",
          event: {
            type: "session_idle",
            sessionRef: ref(),
            externalSessionId: "root",
            timestamp: "2026-09-01T00:01:00Z",
          },
        },
        "live",
      );
      await flush();
      h.service.acceptWorkspaceSession("alpha", {
        ...session,
        manualTitle: null,
        generatedTitle: null,
      });
      h.service.acceptLive(
        { type: "session_upsert", session: snapshot({ executionEpisodeId: "next" }) },
        "live",
      );
      h.service.acceptLive(
        {
          type: "transcript_event",
          event: {
            type: "session_error",
            sessionRef: ref(),
            externalSessionId: "root",
            timestamp: "2026-09-01T00:02:00Z",
            message: "Session failed",
          },
        },
        "live",
      );
      await flush();
      expect(
        occurrences(h.frames).map(({ selected: { occurrence } }) => [
          occurrence.kind,
          occurrence.sessionLabel,
        ]),
      ).toEqual([
        ["agent.question_asked", "Manual title"],
        ["agent.permission_requested", "Generated title"],
        ["agent.session_idle", "Renamed ".repeat(15).trimEnd()],
        ["agent.session_error", "Untitled session"],
      ]);
      expect(JSON.stringify(occurrences(h.frames))).not.toContain("Native title");
    } finally {
      await Effect.runPromise(h.service.dispose());
    }
  },
);
test.each(["baseline", "committed"] as const)(
  "workflow session notifications use %s task labels without leaking task records",
  async (source) => {
    const task = taskCardFixture({
      artifactSummary: emptyArtifactSummary(),
      id: "task",
      title: "Saved task",
      description: "Private task description",
      status: "in_progress",
      issueType: "task",
      runnerId: TEST_RUNNER_ID,
      createdAt: "2026-09-01T00:00:00Z",
      updatedAt: "2026-09-01T00:00:00Z",
    });
    const h = harness({ baseline: [snapshot()] });
    h.listTasks.mockImplementation(({ workspaceId }) =>
      Effect.succeed(workspaceId === "alpha" ? [task] : []),
    );
    h.listAssociations.mockImplementation(({ workspaceId }) =>
      Effect.succeed(
        workspaceId === "alpha"
          ? [
              {
                taskId: task.id,
                agentSessions: [
                  {
                    runnerId: TEST_RUNNER_ID,
                    externalSessionId: "root",
                    runtimeKind: "codex",
                    runtimeProfileId: "codex",
                    workingDirectory: "/alpha",
                    role: "build",
                    startedAt: "2026-09-01T00:00:00Z",
                    selectedModel: null,
                  },
                ],
              },
            ]
          : [],
      ),
    );
    try {
      await Effect.runPromise(h.service.initialize());
      await flush();
      if (source === "committed") {
        h.service.acceptTask({
          ...transition("task-renamed"),
          taskSnapshots: [
            {
              workflow: specPlanBuildReference(),
              id: task.id,
              title: "Updated task",
              status: task.status,
            },
          ],
          statusChanges: [],
        });
        await flush();
      }
      h.service.acceptLive(
        {
          type: "session_upsert",
          session: snapshot({ pendingQuestions: [question("live-question")] }),
        },
        "live",
      );
      await flush();
      expect(h.frames.filter((frame) => frame.type === "health" && frame.health.message)).toEqual(
        [],
      );
      expect(occurrences(h.frames).map((frame) => frame.selected.occurrence)).toMatchObject([
        {
          kind: "agent.question_asked",
          role: "build",
          navigationTarget: { type: "pending_input", taskId: task.id, requestId: "live-question" },
        },
      ]);
      expect(occurrences(h.frames)[0]?.selected.occurrence.task).toEqual({
        id: task.id,
        title: source === "baseline" ? "Saved task" : "Updated task",
      });
    } finally {
      await Effect.runPromise(h.service.dispose());
    }
  },
);
test.each(["question", "error", "task", "resolved"])(
  "startup handles %s input received before workspace observers exist",
  async (kind) => {
    const h = harness();
    const listTasks = h.listTasks.getMockImplementation()!;
    let injected = false;
    // The input arrives while the first workspace observer starts, before the beta observer exists.
    h.listTasks.mockImplementation((input) => {
      if (!injected) {
        injected = true;
        if (kind === "task") h.service.acceptTask(transition("startup-transition", "/beta"));
        else {
          h.service.acceptLive(
            {
              type: "session_upsert",
              session: snapshot({ ref: ref("/beta"), pendingQuestions: [question("startup")] }),
            },
            "live",
          );
          if (kind === "error")
            h.service.acceptLive(
              {
                type: "transcript_event",
                event: {
                  type: "session_error",
                  sessionRef: ref("/beta"),
                  externalSessionId: "root",
                  timestamp: "2026-09-01T00:01:00Z",
                  message: "Session failed",
                },
              },
              "live",
            );
          if (kind === "resolved")
            h.service.acceptLive(
              { type: "session_upsert", session: snapshot({ ref: ref("/beta") }) },
              "live",
            );
        }
      }
      return listTasks(input);
    });
    try {
      await Effect.runPromise(h.service.initialize());
      await flush();
      expect(occurrences(h.frames).map((frame) => frame.selected.occurrence.kind)).toEqual(
        kind === "task"
          ? ["workflow.blocked"]
          : kind === "error"
            ? ["agent.question_asked", "agent.session_error"]
            : kind === "question"
              ? ["agent.question_asked"]
              : [],
      );
    } finally {
      await Effect.runPromise(h.service.dispose());
    }
  },
);
test("baseline pending input is silent; live input during initialization survives later reads", async () => {
  const gate = Promise.withResolvers<void>();
  const h = harness({
    initialRead: gate.promise,
    baseline: [snapshot({ pendingQuestions: [question("baseline"), question("live")] })],
  });
  try {
    await Effect.runPromise(h.service.initialize());
    h.service.acceptLive(
      { type: "session_upsert", session: snapshot({ pendingQuestions: [question("baseline")] }) },
      "baseline",
    );
    h.service.acceptLive(
      {
        type: "session_upsert",
        session: snapshot({ pendingQuestions: [question("baseline"), question("live")] }),
      },
      "live",
    );
    gate.resolve();
    await flush();
    expect(
      occurrences(h.frames).map((frame) => frame.selected.occurrence.navigationTarget),
    ).toEqual([
      {
        type: "pending_input",
        workspaceId: "alpha",
        session: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "root",
          runtimeKind: "codex",
          workingDirectory: "/alpha",
        },
        inputKind: "question",
        requestId: "live",
      },
    ]);
    h.service.acceptLive(
      {
        type: "session_upsert",
        session: snapshot({ pendingQuestions: [question("baseline"), question("live")] }),
      },
      "live",
    );
    await flush();
    expect(occurrences(h.frames)).toHaveLength(1);
  } finally {
    gate.resolve();
    await Effect.runPromise(h.service.dispose());
  }
});
test.each(["question", "approval", "removed"])(
  "initialization cancels a resolved %s before ownership becomes available",
  async (kind) => {
    const gate = Promise.withResolvers<void>();
    const h = harness({ initialRead: gate.promise });
    try {
      await Effect.runPromise(h.service.initialize());
      const pending = snapshot({
        pendingQuestions: kind === "approval" ? [] : [question("resolved")],
        pendingApprovals:
          kind === "approval"
            ? [
                {
                  requestId: "resolved",
                  requestType: "command_execution",
                  title: "Run command",
                  command: { command: "bun test" },
                },
              ]
            : [],
      });
      h.service.acceptLive({ type: "session_upsert", session: pending }, "live");
      h.service.acceptLive(
        kind === "removed"
          ? { type: "session_removed", ref: pending.ref }
          : { type: "session_upsert", session: snapshot() },
        "live",
      );
      gate.resolve();
      await flush();
      expect(occurrences(h.frames)).toEqual([]);
    } finally {
      gate.resolve();
      await Effect.runPromise(h.service.dispose());
    }
  },
);
test("new pending input waits for ownership, resolves silently, and child questions retain ancestor navigation", async () => {
  const h = harness();
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    const orphan = snapshot({
      ref: ref("/alpha", "orphan"),
      pendingQuestions: [question("resolved")],
    });
    h.service.acceptLive({ type: "session_upsert", session: orphan }, "live");
    h.service.acceptLive(
      { type: "session_upsert", session: { ...orphan, pendingQuestions: [] } },
      "live",
    );
    h.service.acceptWorkspaceSession("alpha", association("/alpha", "orphan"));
    h.service.acceptLive(
      {
        type: "session_upsert",
        session: snapshot({
          ref: ref("/alpha", "child"),
          parentExternalSessionId: "middle",
          pendingQuestions: [question("child-question", false)],
        }),
      },
      "live",
    );
    h.service.acceptLive(
      {
        type: "session_upsert",
        session: snapshot({ ref: ref("/alpha", "middle"), parentExternalSessionId: "root" }),
      },
      "live",
    );
    h.service.acceptLive({ type: "session_upsert", session: snapshot() }, "live");
    await flush();
    expect(occurrences(h.frames)).toHaveLength(1);
    expect(occurrences(h.frames)[0]?.selected.occurrence.navigationTarget).toMatchObject({
      requestId: "child-question",
      session: { externalSessionId: "root" },
    });
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});
test.each(["config", "preferences"] as const)(
  "%s commit changes future selections, failed saves do not, and duplicate actions keep original preferences",
  async (store) => {
    const h = harness();
    try {
      await Effect.runPromise(h.service.initialize());
      await flush();
      const action: NotificationActionOccurrence = {
        occurrenceId: "start",
        kind: "agent.session_started",
        workspaceId: "alpha",
        repositoryLabel: "Untrusted label",
        status: "Started",
        navigationTarget: {
          type: "agent_session",
          workspaceId: "alpha",
          session: {
            runnerId: TEST_RUNNER_ID,
            externalSessionId: "root",
            runtimeKind: "codex",
            workingDirectory: "/alpha",
          },
        },
      };
      const first = await Effect.runPromise(h.service.publishAction(action));
      expect(first.occurrence.repositoryLabel).toBe("Alpha");
      const changed = structuredClone(h.config);
      changed.notifications.volumePercent = 0;
      const wrapped = withConfigCommit(h.port, h.service.configCommitted);
      if (store === "config") {
        await Effect.runPromise(wrapped.updateConfig(() => changed));
      } else {
        const before = h.attachLive.mock.calls.length;
        const saved = await Effect.runPromise(
          h.port.updatePreferences((current) => ({
            ...current,
            notifications: changed.notifications,
          })),
        );
        await Effect.runPromise(h.service.preferencesCommitted(saved.notifications));
        expect(h.attachLive.mock.calls.length).toBe(before);
      }
      expect(await Effect.runPromise(h.service.publishAction(action))).toEqual(first);
      expect(
        (await Effect.runPromise(h.service.publishAction({ ...action, occurrenceId: "second" })))
          .settings.volumePercent,
      ).toBe(0);
      const failing = withConfigCommit(
        {
          ...h.port,
          updateConfig: () =>
            Effect.fail(
              new HostOperationError({ operation: "config.write", message: "Write failed" }),
            ),
          updatePreferences: () =>
            Effect.fail(
              new HostOperationError({ operation: "config.write", message: "Write failed" }),
            ),
        },
        h.service.configCommitted,
      );
      await expect(
        Effect.runPromise(
          store === "config"
            ? failing.updateConfig(() => h.config).pipe(Effect.asVoid)
            : failing
                .updatePreferences((current) => current)
                .pipe(
                  Effect.tap((saved) => h.service.preferencesCommitted(saved.notifications)),
                  Effect.asVoid,
                ),
        ),
      ).rejects.toThrow("Write failed");
      expect(
        (await Effect.runPromise(h.service.publishAction({ ...action, occurrenceId: "third" })))
          .settings.volumePercent,
      ).toBe(0);
      await expect(
        Effect.runPromise(h.service.publishAction({ ...action, status: "Conflicting" })),
      ).rejects.toThrow("Conflicting");
    } finally {
      await Effect.runPromise(h.service.dispose());
    }
  },
);
test("workspace failure is scoped; removal discards late work and re-entry seeds silent state", async () => {
  const gate = Promise.withResolvers<void>();
  const h = harness({
    initialRead: gate.promise,
    failWorkspace: "beta",
    baseline: [snapshot({ pendingQuestions: [question("existing")] })],
  });
  try {
    await Effect.runPromise(h.service.initialize());
    h.service.acceptTask(transition("removed"));
    const removed = structuredClone(h.config);
    delete removed.workspaces.alpha;
    await Effect.runPromise(h.service.configCommitted(removed));
    gate.resolve();
    await flush();
    expect(occurrences(h.frames)).toHaveLength(0);
    expect(
      h.frames.some(
        (frame) =>
          frame.type === "health" &&
          frame.health.scope === "beta" &&
          frame.health.message?.includes("Task store unavailable"),
      ),
    ).toBe(true);
    await Effect.runPromise(h.service.configCommitted(h.config));
    await flush();
    expect(occurrences(h.frames)).toHaveLength(0);
    h.service.acceptLive(
      {
        type: "session_upsert",
        session: snapshot({ pendingQuestions: [question("existing"), question("new")] }),
      },
      "live",
    );
    await flush();
    expect(occurrences(h.frames)).toHaveLength(1);
  } finally {
    gate.resolve();
    await Effect.runPromise(h.service.dispose());
  }
});

test.each(["missing folder", "permission denied"])(
  "workspace initialization reports %s and recovers without stopping other workspaces",
  async (reason) => {
    const h = harness();
    let restored = false;
    const error =
      reason === "missing folder"
        ? new HostOperationError({
            operation: "filesystem.canonicalize",
            message: "ENOENT: no such file or directory, realpath '/beta'",
          })
        : new HostPathAccessError({
            path: "/beta",
            operation: "taskStore.listTasks",
            message: "Permission denied for /beta",
          });
    h.listTasks.mockImplementation(({ workspaceId }) =>
      workspaceId === "beta" && !restored ? Effect.fail(error) : Effect.succeed([]),
    );
    try {
      await Effect.runPromise(h.service.initialize());
      await flush();
      h.service.acceptTask(transition("missing", "/beta"));
      h.service.acceptTask(transition("present"));
      await flush();
      const failures = h.frames.flatMap((frame) =>
        frame.type === "health" && frame.health.message ? [frame.health] : [],
      );
      expect(failures).toMatchObject([{ scope: "beta", source: "initialization" }]);
      expect(failures[0]?.message).toContain(error.message);
      expect(failures[0]?.message).toContain("close and reopen the workspace");
      expect(occurrences(h.frames).map((frame) => frame.selected.occurrence.workspaceId)).toEqual([
        "alpha",
      ]);
      restored = true;
      await Effect.runPromise(h.service.configCommitted(h.config));
      await flush();
      h.service.acceptTask(transition("restored", "/beta"));
      await flush();
      expect(occurrences(h.frames).map((frame) => frame.selected.occurrence.workspaceId)).toEqual([
        "alpha",
        "beta",
      ]);
      expect(
        h.frames.filter((frame) => frame.type === "health" && frame.health.scope === "beta").at(-1),
      ).toMatchObject({
        health: { scope: "beta", source: "initialization", message: null },
      });
    } finally {
      await Effect.runPromise(h.service.dispose());
    }
  },
);

test("closing a workspace clears its initialization failure", async () => {
  const h = harness();
  h.listTasks.mockImplementation(({ workspaceId }) =>
    workspaceId === "beta"
      ? Effect.fail(
          new HostPathAccessError({
            path: "/beta",
            operation: "taskStore.listTasks",
            message: "Permission denied for /beta",
          }),
        )
      : Effect.succeed([]),
  );
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    h.service.acceptTask(transition("present"));
    await flush();
    expect(occurrences(h.frames).map((frame) => frame.selected.occurrence.workspaceId)).toEqual([
      "alpha",
    ]);
    expect(
      h.frames.filter((frame) => frame.type === "health" && frame.health.message),
    ).toMatchObject([
      {
        health: {
          scope: "beta",
          source: "initialization",
          message: expect.stringContaining("Permission denied"),
        },
      },
    ]);
    const removed = structuredClone(h.config);
    delete removed.workspaces.beta;
    await Effect.runPromise(h.service.configCommitted(removed));
    await flush();
    expect(
      h.frames
        .filter(
          (frame) =>
            frame.type === "health" &&
            frame.health.scope === "beta" &&
            frame.health.source === "initialization",
        )
        .at(-1),
    ).toMatchObject({
      health: { scope: "beta", source: "initialization", message: null },
    });
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});

test("startup-captured requests and resolutions stay silent with synchronous baseline reads", async () => {
  const h = harness();
  try {
    h.service.acceptLive(
      {
        type: "session_upsert",
        session: snapshot({ pendingQuestions: [question("resolved-before-startup")] }),
      },
      "live",
    );
    h.service.acceptLive({ type: "session_upsert", session: snapshot() }, "live");
    await Effect.runPromise(h.service.initialize());
    await flush();
    expect(occurrences(h.frames)).toEqual([]);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});

const recovery = (...sessions: AgentSessionLiveSnapshot[]) => ({
  snapshot: {
    type: "snapshot" as const,
    runnerId: TEST_RUNNER_ID,
    workspaceId: "alpha",
    sessions,
    messageQueues: [],
  },
  turnEnds: new Map(),
  replyIds: new Map([[agentSessionRefKey(ref()), "final"]]),
  changes: [],
});

test("a turn that ended in an outage alerts with its reply and holds back no other alert", async () => {
  const read = Promise.withResolvers<AgentSessionHistoryMessage | null>();
  const readReply = mock<ReadReply>(() => Effect.promise(() => read.promise));
  const other = ref("/alpha", "other");
  const h = harness({ baseline: [snapshot(), snapshot({ ref: other })], readReply });
  const statuses = () => occurrences(h.frames).map(({ selected }) => selected.occurrence.status);
  try {
    h.listActive.mockReturnValue(Effect.succeed([association(), association("/alpha", "other")]));
    await Effect.runPromise(h.service.initialize());
    await flush();
    h.service.acceptOutageRecovery(
      recovery(snapshot({ activity: "idle", runtimeProfileId: "team" }), snapshot({ ref: other })),
    );
    h.service.acceptLive({
      type: "session_upsert",
      session: snapshot({ ref: other, pendingQuestions: [question("live")] }),
    });
    await flush();
    expect(statuses()).toEqual(["What next?"]);

    read.resolve({
      role: "assistant",
      messageId: "final",
      timestamp: "2026-09-01T00:00:00Z",
      text: "The cache  is safe.",
      parts: [],
    });
    await flush();
    expect(statuses()).toEqual(["What next?", "The cache is safe."]);
    expect(readReply.mock.calls).toEqual([
      [
        {
          ...ref(),
          runtimeProfileId: "team",
          sessionScope: { kind: "repository", workspaceId: "alpha" },
        },
        "final",
      ],
    ]);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});

test("a turn that ended in an outage still alerts when its reply is not readable", async () => {
  const h = harness({
    baseline: [snapshot()],
    readReply: () =>
      Effect.fail(new HostOperationError({ operation: "test.read", message: "Unreadable." })),
  });
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    h.service.acceptOutageRecovery(recovery(snapshot({ activity: "idle" })));
    await flush();
    expect(occurrences(h.frames)).toMatchObject([
      { selected: { occurrence: { status: "Ready for your next message." } } },
    ]);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});

test("a recovered outage alerts for what a connected runner would have shown", async () => {
  const h = harness({ baseline: [snapshot()] });
  try {
    await Effect.runPromise(h.service.initialize());
    await flush();
    const asked = snapshot({
      activity: "waiting_for_question",
      pendingQuestions: [question("missed")],
    });
    // The snapshot of a connected runner is no change, so the solo host gets no alert from it.
    h.service.acceptLive(recovery(asked).snapshot);
    await flush();
    expect(occurrences(h.frames)).toEqual([]);

    h.service.acceptOutageRecovery(recovery(asked));
    h.service.acceptOutageRecovery(recovery(asked));
    h.service.acceptOutageRecovery(recovery(snapshot({ activity: "idle" })));
    h.service.acceptOutageRecovery(recovery(snapshot({ activity: "idle" })));
    await flush();
    expect(occurrences(h.frames).map(({ selected }) => selected.occurrence.kind)).toEqual([
      "agent.question_asked",
      "agent.session_idle",
    ]);
  } finally {
    await Effect.runPromise(h.service.dispose());
  }
});
