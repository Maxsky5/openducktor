import { createAutopilotRunner } from "./autopilot-runner";
import { BUILTIN_TASK_ASSIGNMENT } from "../tasks/task-workflows";
import { createTaskSyncService } from "../tasks/sync/task-sync-service";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { afterEach, describe, expect, test } from "bun:test";
import { noMergeDetection } from "../tasks/sync/task-sync-service.test-support";
import {
  type AutopilotOutcome,
  type AutopilotRunEvent,
  autopilotStateSchema,
  type GlobalConfig,
  globalConfigSchema,
  type HostEventEnvelope,
  type NotificationActionOccurrence,
  type WorkflowLaunchResult,
  type RunnerSummary,
  type RunnersListResult,
} from "@openducktor/contracts";
import { createSpecPlanBuildNotificationSettings } from "@openducktor/workflows/test-support";
import { Deferred, Effect, Fiber, Result } from "effect";
import { withConfigCommit } from "../../adapters/config/config-commit";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { type HostError, HostOperationError, toHostOperationError } from "../../effect/host-errors";
import { createHostEventBus } from "../../events/host-event-bus";
import type { ServerConfig, SettingsConfigPort } from "../../ports/settings-config-port";
import { serverConfigOf } from "../../config/server-settings";
import type { TaskRecord, TaskStorePort } from "../../ports/task-repository-ports";
import { createSettingsConfigTestDouble } from "../../test-support/service-test-doubles";
import { createTaskServiceWithMutationProgressTestDouble } from "../../test-support/task-service-test-double";
import type { AutomaticLaunchInput } from "../agent-sessions/test-support/workflow-launch-harness";
import { createSerialGate } from "../../effect/serial-gate";
import { createEventPublishingTaskService } from "../tasks/event-publishing-task-service";
import { outsideMutationGate } from "../tasks/task-mutation-gates";
import { enrichTask, enrichTasks } from "../tasks/support/task-workflow-helpers";
import { createTaskEventStream } from "../../events/task-event-stream";
import {
  applyHostSharedConfigEdits,
  readHostSharedConfig,
} from "../../adapters/sqlite/sqlite-host-settings-store";
import { type AutopilotService, createAutopilotService } from "./autopilot-service";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { workspaceRecordFixture } from "../../test-support/workspace-record-fixture";

const ALL_RULES: Array<{ eventId: string; actionIds: string[] }> = [
  { eventId: "taskProgressedToSpecReady", actionIds: ["startPlanner"] },
  { eventId: "taskProgressedToReadyForDev", actionIds: ["startBuilder"] },
  { eventId: "taskProgressedToAiReview", actionIds: ["startQa"] },
  { eventId: "taskRejectedByQa", actionIds: ["startReviewQaFeedbacks"] },
  { eventId: "taskProgressedToHumanReview", actionIds: ["startGeneratePullRequest"] },
];

const configFor = (
  rules: typeof ALL_RULES,
  workspaces: Record<string, { closed?: boolean; removal?: boolean }> = {},
): GlobalConfig =>
  globalConfigSchema.parse({
    version: 4,
    autopilot: {
      rules: rules.map((rule) => ({ workflowId: "openducktor-spec-plan-build", ...rule })),
    },
    workspaces: Object.fromEntries(
      ["alpha", "beta"].map((id) => {
        const repo = repoConfigFixture({
          workspaceId: id,
          workspaceName: id === "alpha" ? "Alpha" : "Beta",
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: `/repos/${id}` } }],
        });
        if (workspaces[id]?.closed) repo.closed = true;
        if (workspaces[id]?.removal)
          repo.removal = {
            removeTaskWorktrees: false,
            phase: "worktrees",
          };
        return [id, repo];
      }),
    ),
  });

const session = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "session-1",
  runtimeKind: "codex" as const,
  workingDirectory: "/worktrees/task",
  startedAt: "2026-10-10T00:00:00.000Z",
  status: "idle" as const,
};

const launchResult = (
  request: AutomaticLaunchInput,
  patch: Partial<WorkflowLaunchResult> = {},
): WorkflowLaunchResult => ({
  workspaceId: request.workspaceId,
  taskId: request.taskId,
  role: specPlanBuildWorkflow.automation(request.policy.actionId).roles[0]!,
  status: "completed",
  ...patch,
});

// Effect runs each scheduled fiber step in a setImmediate callback.
const waitUntil = async (condition: () => boolean, label: string): Promise<void> => {
  for (let turn = 0; turn < 500; turn++) {
    if (condition()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for ${label}.`);
};
const settleFibers = async (): Promise<void> => {
  for (let turn = 0; turn < 50; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
};

const harnesses: SqliteTaskStoreTestHarness[] = [];
const contextByStore = new WeakMap<TaskStorePort, SqliteTaskStoreTestHarness>();
afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.cleanup()));
});

const createAutopilotHarness = async ({
  rules = ALL_RULES,
  stores,
  runners,
}: {
  runners?: Parameters<typeof createAutopilotRunner>[0];
  rules?: typeof ALL_RULES;
  stores?: Map<string, TaskStorePort>;
} = {}) => {
  let taskStores = stores;
  if (!taskStores) {
    const created = await createSqliteTaskStoreHarness({
      workspaceId: "alpha",
    });
    harnesses.push(created);
    contextByStore.set(created.store, created);
    taskStores = new Map(["alpha", "beta"].map((id) => [id, created.store]));
  }
  const storeMap = taskStores;
  const store = (workspaceId: string): TaskStorePort => {
    const found = storeMap.get(workspaceId);
    if (!found) throw new Error(`No test task store for ${workspaceId}.`);
    return found;
  };
  let publicationGate: Effect.Effect<void, HostOperationError> = Effect.void;
  // Pauses build completion after its commit, before the mutation returns.
  let afterCommitGate: Effect.Effect<void> = Effect.void;
  let taskIdsGate: Effect.Effect<void> = Effect.void;
  let buildCompletedStatus: string = "ai_review";
  const move = (status: string) => (input: { workspaceId: string; taskId: string }) =>
    store(input.workspaceId)
      .transitionTask({
        ...input,
        decide: () => Result.succeed({ status, workflowId: "openducktor-spec-plan-build" }),
      })
      .pipe(Effect.map((task) => enrichTask(specPlanBuildWorkflow, task)));
  const decided =
    (eventId: string, prepare: (task: TaskRecord) => TaskRecord = (task) => task) =>
    (input: { workspaceId: string; taskId: string }) =>
      store(input.workspaceId)
        .transitionTask({
          ...input,
          decide: (current) => {
            const decision = specPlanBuildWorkflow.decide(eventId, prepare(current));
            return Result.succeed({
              status: decision.kind === "transition" ? decision.to : current.status,
              workflowId: "openducktor-spec-plan-build",
              ...(decision.kind === "transition" && { cause: decision.cause }),
            });
          },
        })
        .pipe(Effect.map((task) => enrichTask(specPlanBuildWorkflow, task)));
  const withApprovedQa = (task: TaskRecord): TaskRecord =>
    buildCompletedStatus === "human_review"
      ? {
          ...task,
          artifactSummary: {
            ...task.artifactSummary,
            qaReport: { present: true, verdict: "approved" },
          },
        }
      : task;
  const base = createTaskServiceWithMutationProgressTestDouble({
    // Publication reads a task snapshot, so the gate pauses an operation after its commit.
    listTasks: (input) =>
      publicationGate.pipe(
        Effect.andThen(store(input.workspaceId).listTasks(input)),
        Effect.map((tasks) => enrichTasks(builtinTaskWorkflows, tasks)),
      ),
    listTaskIds: (input) =>
      taskIdsGate.pipe(Effect.andThen(store(input.workspaceId).listTaskIds(input))),
    workflowArtifactSave: (input) => {
      const eventId = specPlanBuildWorkflow.artifactSubmitEvent(input.code, input.verdict);
      if (eventId === undefined) throw new Error(`No test event for ${input.code}.`);
      return decided(eventId)(input).pipe(
        Effect.as({
          artifact: { markdown: input.markdown },
          changes: { taskIds: [input.taskId], removedTaskIds: [] },
        }),
      );
    },
    applyAgentEvent: (input) =>
      input.eventId === "build-completed"
        ? decided("build-completed", withApprovedQa)(input).pipe(Effect.tap(() => afterCommitGate))
        : decided(input.eventId)(input),
    applyTaskEvent: (input) =>
      (input.eventId === "reset-implementation"
        ? move("ready_for_dev")(input)
        : decided(input.eventId)(input)
      ).pipe(Effect.map((task) => ({ task, artifactChanges: [] }))),
    deleteTask: (input) =>
      store(input.workspaceId)
        .deleteTask(input)
        .pipe(
          Effect.as({
            ok: true,
            changes: { taskIds: [input.taskId], removedTaskIds: [input.taskId] },
          }),
        ),
  });
  const backgroundFailures: HostError[] = [];
  let autopilot: AutopilotService | undefined;
  let saved: ServerConfig = serverConfigOf(configFor(rules));
  const database = contextByStore.get(store("alpha"));
  if (!database) throw new Error("Missing test host database");
  const writeSavedConfig = (next: ServerConfig) =>
    database
      .withHostDatabase("test.settings", (session) =>
        session.transaction("test.settings", (transaction) =>
          Effect.gen(function* () {
            const previous = yield* readHostSharedConfig(transaction);
            yield* applyHostSharedConfigEdits(transaction, previous, next);
          }),
        ),
      )
      .pipe(Effect.mapError((error) => toHostOperationError(error, "test.settings")));
  await Effect.runPromise(writeSavedConfig(saved));
  const sync = createTaskSyncService({
    openPullRequestPass: () => Effect.die("Unexpected pull request sync"),
    syncSessionPullRequests: () => Effect.void,
    taskService: base,
    settingsConfig: {
      readGlobalConfig: () => settingsConfig.readGlobalConfig(),
      readWorkspaceCatalogSnapshot: () => Effect.die("Unexpected task sync loop"),
    },
    mergeDetection: noMergeDetection,
    taskEventStream: createTaskEventStream({ reporter: { report: () => {} } }),
    publicationReporter: { report: () => Effect.void },
    onBackgroundFailure: (failure) =>
      Effect.sync(() => {
        backgroundFailures.push(failure);
      }),
    workspaceSettingsService: {
      getWorkspaceCatalog: () =>
        Effect.succeed({
          catalogRevision: 0,
          openWorkspaces: Object.entries(saved.workspaces)
            .filter(([, workspace]) => !workspace.closed && !workspace.removal)
            .map(([id]) =>
              workspaceRecordFixture({ workspaceId: id, workspaceName: id, isActive: false }),
            ),
          closedWorkspaces: [],
          incompleteRemovals: [],
        }),
    },
    observeStatusChanges: (changes) => autopilot?.observe(changes),
  });
  const tasks = createEventPublishingTaskService({
    taskService: base,
    taskSyncService: sync,
  });

  let readFailure: HostOperationError | null = null;
  const settingsConfig: SettingsConfigPort = withConfigCommit(
    createSettingsConfigTestDouble({
      readConfig: () => (readFailure ? Effect.fail(readFailure) : Effect.succeed(saved)),
      updateConfig: (change) =>
        Effect.suspend(() => {
          const next = change(
            structuredClone(saved),
            Object.values(structuredClone(saved).workspaces),
          );
          return writeSavedConfig(next).pipe(
            Effect.andThen(
              Effect.sync(() => {
                saved = next;
                return saved;
              }),
            ),
          );
        }),
    }),
    (config) => (autopilot ? autopilot.configCommitted(config) : Effect.void),
  );

  const launched: AutomaticLaunchInput[] = [];
  const launchLanes = createSerialGate();
  let launchGate: Effect.Effect<void> = Effect.void;
  let respond = (request: AutomaticLaunchInput): Effect.Effect<WorkflowLaunchResult, HostError> =>
    Effect.succeed(launchResult(request, { session, startMode: "fresh" }));
  const notifications: NotificationActionOccurrence[] = [];
  let notificationFailure: HostOperationError | null = null;
  const eventBus = createHostEventBus({ report: () => {} });
  const runEvents: AutopilotRunEvent[] = [];
  eventBus.subscribe("openducktor://run-event", (envelope) => {
    if (
      envelope.channel === "openducktor://run-event" &&
      envelope.payload.type !== "keyboard_shortcuts_saved"
    )
      runEvents.push(envelope.payload);
  });

  const start = () => {
    autopilot = createAutopilotService({
      runnerFor: runners
        ? createAutopilotRunner(
            runners,
            { findTask: (input) => store(input.workspaceId).findTask(input) },
            {
              readRepoConfig: (id) => Effect.succeed(saved.workspaces[id] ?? null),
            },
          )
        : () => Effect.succeed(TEST_RUNNER_ID),
      taskWorkflows: builtinTaskWorkflows,
      settingsConfig,
      tasks,
      mutations: sync,
      workflowLaunch: {
        // Like the launch lane: launches of one task run in arrival order, and each runs its start
        // check first.
        launch: (request) =>
          launchLanes.run(
            request.taskId,
            Effect.gen(function* () {
              if (request.policy.kind !== "automatic")
                return yield* Effect.die(new Error("Autopilot sent a manual launch."));
              const { startCheck, ...policy } = request.policy;
              const automatic: AutomaticLaunchInput = { ...request, policy };
              yield* launchGate;
              const check = yield* startCheck;
              if (!check.start)
                return launchResult(automatic, { status: "skipped", skipReason: check.reason });
              launched.push(automatic);
              return yield* respond(automatic);
            }),
          ),
      },
      notifications: {
        publishAction: (occurrence) =>
          Effect.suspend(() => {
            if (notificationFailure) return Effect.fail(notificationFailure);
            notifications.push(occurrence);
            return Effect.succeed({
              occurrence,
              settings: createSpecPlanBuildNotificationSettings(),
              preferenceRevision: 0,
            });
          }),
      },
      publish: (event) => eventBus.publish({ channel: "openducktor://run-event", payload: event }),
      onBackgroundFailure: (failure) =>
        Effect.sync(() => {
          backgroundFailures.push(failure);
        }),
    });
    return autopilot;
  };
  const service = (): AutopilotService => {
    if (!autopilot) throw new Error("Start Autopilot first.");
    return autopilot;
  };
  const createTask = async (workspaceId: string, status: string, title = "Task") => {
    const task = await Effect.runPromise(
      store(workspaceId).createTask({
        workspaceId,
        status: "open",
        workflow: BUILTIN_TASK_ASSIGNMENT,
        task: { title, issueType: "task", priority: 2 },
      }),
    );
    if (status !== "open")
      await Effect.runPromise(
        store(workspaceId).transitionTask({
          workspaceId,
          taskId: task.id,
          decide: () => Result.succeed({ status, workflowId: "openducktor-spec-plan-build" }),
        }),
      );
    return task.id;
  };
  const outcomes = (): AutopilotOutcome[] =>
    runEvents.flatMap((event) => (event.type === "autopilot_outcome" ? [event.outcome] : []));

  return {
    tasks,
    sync,
    stores: storeMap,
    eventBus,
    start,
    service,
    createTask,
    launched,
    notifications,
    runEvents,
    outcomes,
    backgroundFailures,
    saveConfig: (config: GlobalConfig) =>
      Effect.runPromise(settingsConfig.updateConfig(() => serverConfigOf(config))),
    saveExternalConfig: async (config: GlobalConfig) => {
      await Effect.runPromise(writeSavedConfig(serverConfigOf(config)));
      saved = serverConfigOf(config);
    },
    setPublicationGate: (gate: Effect.Effect<void, HostOperationError>) => {
      publicationGate = gate;
    },
    setLaunchGate: (gate: Effect.Effect<void>) => {
      launchGate = gate;
    },
    setAfterCommitGate: (gate: Effect.Effect<void>) => {
      afterCommitGate = gate;
    },
    setTaskIdsGate: (gate: Effect.Effect<void>) => {
      taskIdsGate = gate;
    },
    setRespond: (next: typeof respond) => {
      respond = next;
    },
    setBuildCompletedStatus: (status: string) => {
      buildCompletedStatus = status;
    },
    setReadFailure: (failure: HostOperationError) => {
      readFailure = failure;
    },
    setNotificationFailure: (failure: HostOperationError) => {
      notificationFailure = failure;
    },
  };
};

type Harness = Awaited<ReturnType<typeof createAutopilotHarness>>;

const startedHarness = async (options?: Parameters<typeof createAutopilotHarness>[0]) => {
  const h = await createAutopilotHarness(options);
  await Effect.runPromise(h.start().initialize());
  return h;
};

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const actionsOf = (h: Harness) => h.launched.map((request) => request.policy.actionId);

describe("host Autopilot", () => {
  const plan = (workspaceId: string, taskId: string) => ({
    workspaceId,
    taskId,
    code: "plan",
    markdown: "# Plan",
    submit: true,
    sourceTool: "workflow_artifact_save",
    updatedBy: "user",
  });
  test.each<{
    name: string;
    from: string;
    to: string;
    mutate: (h: Harness, taskId: string) => Effect.Effect<unknown, unknown>;
    eventId: string;
    actionId: string;
    role: string;
  }>([
    {
      name: "a spec save from Backlog",
      from: "open",
      to: "spec_ready",
      mutate: (h: Harness, taskId: string) =>
        h.tasks.workflowArtifactSave({
          sourceTool: "workflow_artifact_save",
          updatedBy: "user",
          workspaceId: "alpha",
          taskId,
          code: "spec",
          markdown: "# Spec",
          submit: true,
        }),
      eventId: "taskProgressedToSpecReady",
      actionId: "startPlanner",
      role: "planner",
    },
    {
      name: "a plan save from Backlog",
      from: "open",
      to: "ready_for_dev",
      mutate: (h: Harness, taskId: string) => h.tasks.workflowArtifactSave(plan("alpha", taskId)),
      eventId: "taskProgressedToReadyForDev",
      actionId: "startBuilder",
      role: "build",
    },
    {
      name: "a plan save from Spec Ready",
      from: "spec_ready",
      to: "ready_for_dev",
      mutate: (h: Harness, taskId: string) => h.tasks.workflowArtifactSave(plan("alpha", taskId)),
      eventId: "taskProgressedToReadyForDev",
      actionId: "startBuilder",
      role: "build",
    },
    {
      name: "a build completion to AI Review",
      from: "in_progress",
      to: "ai_review",
      mutate: (h: Harness, taskId: string) =>
        h.tasks.applyAgentEvent({
          workspaceId: "alpha",
          taskId,
          eventId: "build-completed",
        }),
      eventId: "taskProgressedToAiReview",
      actionId: "startQa",
      role: "qa",
    },
    {
      name: "a QA rejection from AI Review",
      from: "ai_review",
      to: "in_progress",
      mutate: (h: Harness, taskId: string) =>
        h.tasks.workflowArtifactSave({
          sourceTool: "workflow_artifact_save",
          updatedBy: "user",
          workspaceId: "alpha",
          taskId,
          markdown: "Rejected",
          code: "qaReport",
          verdict: "rejected",
          submit: true,
        }),
      eventId: "taskRejectedByQa",
      actionId: "startReviewQaFeedbacks",
      role: "build",
    },
    {
      name: "a QA rejection from Blocked",
      from: "blocked",
      to: "in_progress",
      mutate: (h: Harness, taskId: string) =>
        h.tasks.workflowArtifactSave({
          sourceTool: "workflow_artifact_save",
          updatedBy: "user",
          workspaceId: "alpha",
          taskId,
          markdown: "Rejected",
          code: "qaReport",
          verdict: "rejected",
          submit: true,
        }),
      eventId: "taskRejectedByQa",
      actionId: "startReviewQaFeedbacks",
      role: "build",
    },
    {
      name: "a QA approval",
      from: "ai_review",
      to: "human_review",
      mutate: (h: Harness, taskId: string) =>
        h.tasks.workflowArtifactSave({
          sourceTool: "workflow_artifact_save",
          updatedBy: "user",
          workspaceId: "alpha",
          taskId,
          markdown: "Approved",
          code: "qaReport",
          verdict: "approved",
          submit: true,
        }),
      eventId: "taskProgressedToHumanReview",
      actionId: "startGeneratePullRequest",
      role: "build",
    },
    {
      name: "a build completion to Human Review",
      from: "in_progress",
      to: "human_review",
      mutate: (h: Harness, taskId: string) =>
        h.tasks.applyAgentEvent({
          workspaceId: "alpha",
          taskId,
          eventId: "build-completed",
        }),
      eventId: "taskProgressedToHumanReview",
      actionId: "startGeneratePullRequest",
      role: "build",
    },
  ])("$name starts $actionId once", async ({ from, to, mutate, eventId, actionId, role }) => {
    const h = await startedHarness();
    h.setBuildCompletedStatus(to);
    const taskId = await h.createTask("alpha", from, "Ship it");
    await run(mutate(h, taskId));
    await waitUntil(() => h.outcomes().length === 1, "the outcome");

    expect(h.launched).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "alpha",
        taskId,
        policy: { kind: "automatic", actionId },
        instruction: { kind: "kickoff" },
      },
    ]);
    expect(h.outcomes()).toEqual([
      expect.objectContaining({
        kind: "started",
        workspaceId: "alpha",
        task: { id: taskId, title: "Ship it" },
        eventId,
        actionId,
      }),
    ]);
    expect(h.notifications).toEqual([
      expect.objectContaining({
        kind: "agent.session_started",

        repositoryLabel: "Alpha",
        role,
        task: { id: taskId, title: "Ship it" },
      }),
    ]);
  });

  test("ignores task loads, existing states, and changes that are not forward workflow steps", async () => {
    const h = await createAutopilotHarness();
    const eligible = await h.createTask("alpha", "ai_review");
    const rejected = await h.createTask("alpha", "human_review");
    const blocked = await h.createTask("alpha", "blocked");
    const building = await h.createTask("alpha", "in_progress");
    await run(h.start().initialize());
    const workspaceId = "alpha";

    await run(h.tasks.listTasks({ workspaceId }));
    await run(
      h.tasks.applyTaskEvent({
        workspaceId,
        taskId: rejected,
        eventId: "human-request-changes",
      }),
    );
    await run(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId: blocked,
        eventId: "build-resumed",
      }),
    );
    await run(
      h.tasks.applyTaskEvent({
        workspaceId,
        taskId: building,
        eventId: "reset-implementation",
      }),
    );
    await run(
      h.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId,
        taskId: eligible,
        code: "spec",
        markdown: "# Revision",
        submit: true,
      }),
    );
    await settleFibers();

    expect(h.launched).toEqual([]);
    expect(h.runEvents).toEqual([]);
  });

  test("covers every open workspace with zero browsers, and two browsers each see one outcome", async () => {
    const h = await startedHarness();
    const alphaTask = await h.createTask("alpha", "in_progress");
    const betaTask = await h.createTask("beta", "in_progress");

    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId: alphaTask,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.launched.length === 1, "the alpha launch");

    const browsers: HostEventEnvelope[][] = [[], []];
    for (const received of browsers)
      h.eventBus.subscribe("openducktor://run-event", (envelope) => received.push(envelope));
    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "beta",
        taskId: betaTask,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.outcomes().length === 2, "the beta outcome");

    expect(h.launched.map(({ workspaceId, taskId }) => [workspaceId, taskId])).toEqual([
      ["alpha", alphaTask],
      ["beta", betaTask],
    ]);
    for (const received of browsers)
      expect(received).toEqual([
        {
          channel: "openducktor://run-event",
          payload: {
            type: "autopilot_outcome",
            outcome: expect.objectContaining({
              workspaceId: "beta",
              task: expect.objectContaining({ id: betaTask }),
            }),
          },
        },
      ]);
  });

  test("starts after the originating operation and its publication, once, even when publication fails", async () => {
    const h = await startedHarness();
    const taskId = await h.createTask("alpha", "ai_review");
    const entered = await run(Deferred.make<void>());
    const release = await run(Deferred.make<void>());
    // The publication snapshot fails after the commit.
    h.setPublicationGate(
      Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.andThen(
          Effect.fail(new HostOperationError({ operation: "snapshot", message: "Read failed." })),
        ),
      ),
    );
    const mutation = Effect.runFork(
      h.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId: "alpha",
        taskId,
        markdown: "Rejected",
        code: "qaReport",
        verdict: "rejected",
        submit: true,
      }),
    );
    await run(Deferred.await(entered));
    await settleFibers();
    expect(h.launched).toEqual([]);

    await run(Deferred.succeed(release, undefined));
    const exit = await run(Effect.exit(Fiber.join(mutation)));
    expect(exit._tag).toBe("Failure");
    await waitUntil(() => h.outcomes().length === 1, "the outcome");
    await settleFibers();

    expect(actionsOf(h)).toEqual(["startReviewQaFeedbacks"]);
    expect(h.service().readState({ workspaceId: "alpha" }).outcomes).toEqual([]);
  });

  test("a status alone never proves a QA rejection, and each QA cycle stays eligible", async () => {
    const h = await startedHarness();
    const workspaceId = "alpha";
    const taskId = await h.createTask(workspaceId, "in_progress");
    const step = async (effect: Effect.Effect<unknown, unknown>, outcomes: number) => {
      await run(effect);
      await waitUntil(() => h.outcomes().length === outcomes, `outcome ${outcomes}`);
    };

    await step(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId,
        eventId: "build-completed",
      }),
      1,
    );
    await step(
      h.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId,
        taskId,
        markdown: "Rejected",
        code: "qaReport",
        verdict: "rejected",
        submit: true,
      }),
      2,
    );
    await step(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId,
        eventId: "build-completed",
      }),
      3,
    );
    await step(
      h.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId,
        taskId,
        markdown: "Rejected again",
        code: "qaReport",
        verdict: "rejected",
        submit: true,
      }),
      4,
    );
    await run(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId,
        eventId: "build-blocked",
      }),
    );
    await step(
      h.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId,
        taskId,
        markdown: "Rejected from blocked",
        code: "qaReport",
        verdict: "rejected",
        submit: true,
      }),
      5,
    );
    await step(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId,
        eventId: "build-completed",
      }),
      6,
    );
    await step(
      h.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId,
        taskId,
        markdown: "Approved",
        code: "qaReport",
        verdict: "approved",
        submit: true,
      }),
      7,
    );
    // Human Review to In Progress is a QA rejection's status pair, but a human request is not one.
    await run(
      h.tasks.applyTaskEvent({
        workspaceId,
        taskId,
        eventId: "human-request-changes",
      }),
    );
    await settleFibers();

    expect(actionsOf(h)).toEqual([
      "startQa",
      "startReviewQaFeedbacks",
      "startQa",
      "startReviewQaFeedbacks",
      "startReviewQaFeedbacks",
      "startQa",
      "startGeneratePullRequest",
    ]);
    expect(new Set(h.outcomes().map((outcome) => outcome.outcomeId)).size).toBe(7);
  });

  test("evaluates a change with the rules saved at its commit, also if the mutation is interrupted", async () => {
    const h = await startedHarness({ rules: [] });
    const workspaceId = "alpha";
    const disabledAtCommit = await h.createTask(workspaceId, "in_progress");
    const interrupted = await h.createTask(workspaceId, "in_progress");
    const pause = async () => {
      const committed = await run(Deferred.make<void>());
      const release = await run(Deferred.make<void>());
      h.setAfterCommitGate(
        Deferred.succeed(committed, undefined).pipe(Effect.andThen(Deferred.await(release))),
      );
      return { committed, release };
    };

    // The rule is disabled when the change commits. A save before the mutation ends does not count.
    const first = await pause();
    const firstMutation = Effect.runFork(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId: disabledAtCommit,
        eventId: "build-completed",
      }),
    );
    await run(Deferred.await(first.committed));
    await h.saveConfig(configFor(ALL_RULES));
    await run(Deferred.succeed(first.release, undefined));
    await run(Fiber.join(firstMutation));
    await settleFibers();
    expect(h.launched).toEqual([]);

    // The change counts at its commit, although its caller is interrupted before the end.
    const second = await pause();
    const secondMutation = Effect.runFork(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId: interrupted,
        eventId: "build-completed",
      }),
    );
    await run(Deferred.await(second.committed));
    await run(Fiber.interrupt(secondMutation));
    await waitUntil(() => h.launched.length === 1, "the launch after the interrupted mutation");

    expect(h.launched.map((request) => request.taskId)).toEqual([interrupted]);
  });

  test("a waiting attempt skips when its workspace closes or goes away during its task read", async () => {
    const h = await startedHarness();
    const alphaTask = await h.createTask("alpha", "in_progress");
    const betaTask = await h.createTask("beta", "in_progress");
    const entered = await run(Deferred.make<void>());
    const release = await run(Deferred.make<void>());
    let reads = 0;
    h.setTaskIdsGate(
      Effect.suspend(() => {
        reads += 1;
        return reads < 2
          ? Effect.void
          : Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)));
      }),
    );
    h.setLaunchGate(Effect.void);
    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "beta",
        taskId: betaTask,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.outcomes().length === 1, "the first launch");
    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId: alphaTask,
        eventId: "build-completed",
      }),
    );
    await run(Deferred.await(entered));

    // Close and reopen alpha while its start check reads the task list.
    await h.saveConfig(configFor(ALL_RULES, { alpha: { closed: true } }));
    await h.saveConfig(configFor(ALL_RULES));
    await run(Deferred.succeed(release, undefined));
    await waitUntil(() => h.outcomes().length === 2, "the skipped attempt");

    expect(h.outcomes()[1]).toMatchObject({
      workspaceId: "alpha",
      kind: "skipped",
      reason: "The workspace closed before the action started.",
    });
    expect(h.launched.map((request) => request.workspaceId)).toEqual(["beta"]);

    // A removal during the read discards the attempt.
    const removedRelease = await run(Deferred.make<void>());
    const removedEntered = await run(Deferred.make<void>());
    h.setTaskIdsGate(
      Deferred.succeed(removedEntered, undefined).pipe(
        Effect.andThen(Deferred.await(removedRelease)),
      ),
    );
    await run(
      h.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId: "beta",
        taskId: betaTask,
        markdown: "No",
        code: "qaReport",
        verdict: "rejected",
        submit: true,
      }),
    );
    await run(Deferred.await(removedEntered));
    await h.saveConfig(configFor(ALL_RULES, { beta: { removal: true } }));
    await run(Deferred.succeed(removedRelease, undefined));
    await settleFibers();

    expect(h.outcomes()).toHaveLength(2);
    expect(h.launched).toHaveLength(1);
  });

  test("a waiting attempt skips when its task moved on, and each rapid transition keeps its meaning", async () => {
    const h = await startedHarness();
    const workspaceId = "alpha";
    const taskId = await h.createTask(workspaceId, "in_progress");
    const release = await run(Deferred.make<void>());
    h.setLaunchGate(Deferred.await(release));

    await run(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId,
        eventId: "build-completed",
      }),
    );
    await run(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId,
        eventId: "build-blocked",
      }),
    );
    await run(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId,
        eventId: "build-completed",
      }),
    );
    await run(Deferred.succeed(release, undefined));
    await waitUntil(() => h.outcomes().length === 2, "both outcomes");

    expect(h.outcomes().map((outcome) => outcome.kind)).toEqual(["skipped", "started"]);
    expect(h.outcomes()[0]).toMatchObject({
      reason: "The task moved to AI Review before the action started.",
    });
    expect(actionsOf(h)).toEqual(["startQa"]);
  });

  test("an attempt waits for a close of its task that arrived first, then skips", async () => {
    const h = await startedHarness();
    const taskId = await h.createTask("alpha", "in_progress");
    const scope = { workspaceId: "alpha", taskId };
    const earlier = await run(Deferred.make<void>());
    const removing = await run(Deferred.make<void>());
    const removed = await run(Deferred.make<void>());
    // An earlier change keeps the completion and the close in line, so the close arrives before
    // the completion starts its attempt.
    const line = [
      h.sync.runMutation(scope, Deferred.await(earlier)),
      h.tasks.applyAgentEvent({ ...scope, eventId: "build-completed" }),
      h.sync.runStatusMutation(
        scope,
        "close-task",
        outsideMutationGate(
          Deferred.succeed(removing, undefined).pipe(Effect.andThen(Deferred.await(removed))),
        ).pipe(
          Effect.andThen(
            h.stores.get("alpha")!.transitionTask({
              ...scope,
              decide: () =>
                Result.succeed({ status: "closed", workflowId: "openducktor-spec-plan-build" }),
            }),
          ),
        ),
        () => Effect.void,
      ),
    ].map((change) => Effect.runFork(Effect.asVoid(change)));
    await settleFibers();
    await run(Deferred.succeed(earlier, undefined));
    await run(Deferred.await(removing));
    await settleFibers();
    expect(h.launched).toEqual([]);
    expect(h.outcomes()).toEqual([]);

    await run(Deferred.succeed(removed, undefined));
    for (const change of line) await run(Fiber.join(change));
    await waitUntil(() => h.outcomes().length === 1, "the outcome");

    expect(h.outcomes()[0]).toMatchObject({
      kind: "skipped",
      reason: "The task moved to Done before the action started.",
    });
    expect(h.launched).toEqual([]);
  });

  test.each(["this host", "another host"])(
    "rules saved by %s govern later changes and waiting attempts without replay",
    async (source) => {
      const h = await startedHarness({ rules: [] });
      const save = source === "this host" ? h.saveConfig : h.saveExternalConfig;
      const workspaceId = "alpha";
      const first = await h.createTask(workspaceId, "in_progress");
      const second = await h.createTask(workspaceId, "in_progress");
      const third = await h.createTask(workspaceId, "in_progress");

      await run(
        h.tasks.applyAgentEvent({
          workspaceId,
          taskId: first,
          eventId: "build-completed",
        }),
      );
      await save(configFor(ALL_RULES));
      // A save of the same rules sends nothing new.
      await save(configFor(ALL_RULES));
      await settleFibers();
      // Saving rules notifies clients without replaying an earlier task transition.
      expect(h.runEvents).toEqual(
        source === "this host" ? [{ type: "autopilot_settings_saved" }] : [],
      );

      await run(
        h.tasks.applyAgentEvent({
          workspaceId,
          taskId: second,
          eventId: "build-completed",
        }),
      );
      await waitUntil(() => h.outcomes().length === 1, "the enabled rule");

      const entered = await run(Deferred.make<void>());
      const release = await run(Deferred.make<void>());
      if (source === "this host")
        h.setTaskIdsGate(
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
        );
      else h.setLaunchGate(Deferred.await(release));
      await run(
        h.tasks.applyAgentEvent({
          workspaceId,
          taskId: third,
          eventId: "build-completed",
        }),
      );
      if (source === "this host") await run(Deferred.await(entered));
      else await settleFibers();
      await save(configFor([]));
      await run(Deferred.succeed(release, undefined));
      await waitUntil(() => h.outcomes().length === 2, "the skipped attempt");

      expect(h.outcomes().map((outcome) => [outcome.task.id, outcome.kind])).toEqual([
        [second, "started"],
        [third, "skipped"],
      ]);
      expect(h.outcomes()[1]).toMatchObject({
        reason: "The Autopilot rule was disabled before the action started.",
      });
      expect(h.launched.map((request) => request.taskId)).toEqual([second]);
    },
  );

  test("closing a workspace skips its waiting attempts, reopening does not restart them, and removal discards them", async () => {
    const h = await startedHarness();
    const alphaTask = await h.createTask("alpha", "in_progress");
    const betaTask = await h.createTask("beta", "in_progress");
    const release = await run(Deferred.make<void>());
    h.setLaunchGate(Deferred.await(release));

    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId: alphaTask,
        eventId: "build-completed",
      }),
    );
    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "beta",
        taskId: betaTask,
        eventId: "build-completed",
      }),
    );
    await settleFibers();
    await h.saveConfig(configFor(ALL_RULES, { alpha: { closed: true }, beta: { removal: true } }));
    await h.saveConfig(configFor(ALL_RULES, { alpha: {}, beta: { removal: true } }));
    await run(Deferred.succeed(release, undefined));
    await waitUntil(() => h.outcomes().length === 1, "the closed workspace outcome");
    await settleFibers();

    expect(h.outcomes()).toEqual([
      expect.objectContaining({
        workspaceId: "alpha",
        kind: "skipped",
        reason: "The workspace closed before the action started.",
      }),
    ]);
    expect(h.launched).toEqual([]);
    expect(h.service().readState({ workspaceId: "beta" }).outcomes).toEqual([]);

    h.setLaunchGate(Effect.void);
    await run(
      h.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId: "alpha",
        taskId: alphaTask,
        markdown: "No",
        code: "qaReport",
        verdict: "rejected",
        submit: true,
      }),
    );
    await waitUntil(() => h.outcomes().length === 2, "coverage after reopen");
    expect(actionsOf(h)).toEqual(["startReviewQaFeedbacks"]);
  });

  test("a later automatic launch can trigger the next action without waiting on itself", async () => {
    const h = await startedHarness();
    const workspaceId = "alpha";
    const taskId = await h.createTask(workspaceId, "spec_ready");
    // The Builder launch completes the build while it still runs, as a chained agent would.
    h.setRespond((request) =>
      request.policy.actionId === "startBuilder"
        ? h.tasks
            .applyAgentEvent({
              workspaceId,
              taskId,
              eventId: "build-resumed",
            })
            .pipe(
              Effect.andThen(
                h.tasks.applyAgentEvent({
                  workspaceId,
                  taskId,
                  eventId: "build-completed",
                }),
              ),
              Effect.mapError(
                (cause) => new HostOperationError({ operation: "x", message: String(cause) }),
              ),
              Effect.as(launchResult(request, { session, startMode: "fresh" })),
            )
        : Effect.succeed(launchResult(request, { session, startMode: "reuse" })),
    );

    await run(h.tasks.workflowArtifactSave(plan(workspaceId, taskId)));
    await waitUntil(() => h.outcomes().length === 2, "the chained outcome");

    expect(actionsOf(h)).toEqual(["startBuilder", "startQa"]);
    expect(h.outcomes().map((outcome) => outcome.kind)).toEqual(["started", "started"]);
    // A reused session already existed, so only the new Builder session notifies its start.
    expect(h.notifications.map((occurrence) => occurrence.role)).toEqual(["build"]);
  });

  test("a started notification names the role of the session that the launch used", async () => {
    const h = await startedHarness();
    h.setBuildCompletedStatus("human_review");
    const taskId = await h.createTask("alpha", "in_progress", "Ship it");
    h.setRespond((request) =>
      Effect.succeed(launchResult(request, { role: "qa", session, startMode: "fork" })),
    );
    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.outcomes().length === 1, "the outcome");

    expect(actionsOf(h)).toEqual(["startGeneratePullRequest"]);
    expect(h.notifications).toEqual([
      expect.objectContaining({
        kind: "agent.session_started",
        role: "qa",
        copy: expect.objectContaining({ title: "QA" }),
      }),
    ]);
  });

  test("launch failures notify once, stay held for clients, never retry, and allow one recovery", async () => {
    const h = await startedHarness();
    const workspaceId = "alpha";
    const unsent = await h.createTask(workspaceId, "in_progress", "Unsent");
    const failed = await h.createTask(workspaceId, "in_progress", "Failed");
    h.setRespond((request) =>
      request.taskId === unsent
        ? Effect.succeed(
            launchResult(request, {
              status: "failed",
              session,
              unsentInstruction: [{ kind: "text", text: "Kickoff" }],
              failure: { message: "Model unavailable", cleanupErrors: [], noticeId: "notice-1" },
            }),
          )
        : Effect.fail(new HostOperationError({ operation: "launch", message: "Runtime is down." })),
    );

    await run(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId: unsent,
        eventId: "build-completed",
      }),
    );
    await run(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId: failed,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.outcomes().length === 2, "both failures");
    await settleFibers();

    expect(h.launched).toHaveLength(2);
    const held = h.service().readState({ workspaceId: "alpha" });
    expect(held.outcomes).toEqual([
      expect.objectContaining({ kind: "failed", message: "Model unavailable" }),
      expect.objectContaining({ kind: "failed", message: "Runtime is down." }),
    ]);
    // Clients skip the in-app toast of the notification that Autopilot published.
    expect(held.outcomes[0]).not.toHaveProperty("notificationId");
    expect(held.outcomes[1]).toMatchObject({
      notificationId: h.notifications[0]?.occurrenceId,
    });
    // The host already notified the session notice, so Autopilot notifies only the other failure.
    expect(h.notifications).toEqual([
      expect.objectContaining({
        kind: "agent.session_error",
        status: "Runtime is down.",
        navigationTarget: {
          type: "agent_studio_task",
          workspaceId: "alpha",

          taskId: failed,
          preferredRole: "qa",
        },
      }),
    ]);
    const [recoverable, unrecoverable] = held.outcomes;
    const claim = (outcomeId = "") =>
      h.service().claimRecovery({ workspaceId: "alpha", outcomeId });
    expect(claim(recoverable?.outcomeId)).toEqual({ claimed: true });
    expect(claim(recoverable?.outcomeId)).toEqual({ claimed: false });
    expect(claim(unrecoverable?.outcomeId)).toEqual({ claimed: false });

    // The session of the unsent message goes with its runner.
    h.service().forgetRunner(crypto.randomUUID());
    expect(h.service().readState({ workspaceId: "alpha" }).outcomes).toHaveLength(2);
    h.service().forgetRunner(TEST_RUNNER_ID);
    expect(h.service().readState({ workspaceId: "alpha" }).outcomes).toEqual([unrecoverable!]);
  });

  test("a notification failure does not change or restart the attempt", async () => {
    const h = await startedHarness();
    const taskId = await h.createTask("alpha", "in_progress");
    h.setNotificationFailure(new HostOperationError({ operation: "notify", message: "Closed" }));

    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.backgroundFailures.length === 1, "the background failure");
    await settleFibers();

    expect(h.launched).toHaveLength(1);
    expect(h.outcomes().map((outcome) => outcome.kind)).toEqual(["started"]);
  });

  test("a launch policy skip and a deleted task show as skipped outcomes", async () => {
    const h = await startedHarness();
    const workspaceId = "alpha";
    const skipped = await h.createTask(workspaceId, "in_progress");
    const deleted = await h.createTask(workspaceId, "in_progress");
    h.setRespond((request) =>
      Effect.succeed(launchResult(request, { status: "skipped", skipReason: "No worktree." })),
    );
    await run(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId: skipped,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.outcomes().length === 1, "the policy skip");

    const release = await run(Deferred.make<void>());
    h.setLaunchGate(Deferred.await(release));
    await run(
      h.tasks.applyAgentEvent({
        workspaceId,
        taskId: deleted,
        eventId: "build-completed",
      }),
    );
    await run(h.tasks.deleteTask({ workspaceId, taskId: deleted }));
    await run(Deferred.succeed(release, undefined));
    await waitUntil(() => h.outcomes().length === 2, "the deleted task skip");

    expect(
      h
        .service()
        .readState({ workspaceId: "alpha" })
        .outcomes.map((outcome) => (outcome.kind === "skipped" ? outcome.reason : outcome.kind)),
    ).toEqual(["No worktree.", "The task was deleted before the action started."]);
  });

  test.each<{
    name: string;
    respond: (request: AutomaticLaunchInput) => Effect.Effect<WorkflowLaunchResult, HostError>;
    expected: Partial<AutopilotOutcome>;
  }>([
    {
      name: "a launch error",
      respond: () => Effect.fail(new HostOperationError({ operation: "launch", message: "" })),
      expected: { kind: "failed", message: "The launch failed." },
    },
    {
      name: "a launch failure",
      respond: (request) =>
        Effect.succeed(
          launchResult(request, { status: "failed", failure: { message: "", cleanupErrors: [] } }),
        ),
      expected: { kind: "failed", message: "The launch failed." },
    },
    {
      name: "a launch skip",
      respond: (request) =>
        Effect.succeed(launchResult(request, { status: "skipped", skipReason: "" })),
      expected: { kind: "skipped", reason: "The launch was skipped." },
    },
  ])("$name without text gives an outcome that clients can read", async ({ respond, expected }) => {
    const h = await startedHarness();
    const taskId = await h.createTask("alpha", "in_progress");
    h.setRespond(respond);

    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.outcomes().length === 1, "the outcome");

    const state = autopilotStateSchema.parse(h.service().readState({ workspaceId: "alpha" }));
    expect(state.outcomes).toEqual([expect.objectContaining(expected)]);
  });

  test("a host restart starts no work for existing states and keeps no outcomes", async () => {
    const first = await startedHarness();
    const workspaceId = "alpha";
    const taskId = await first.createTask(workspaceId, "in_progress");
    first.setRespond(() =>
      Effect.fail(new HostOperationError({ operation: "launch", message: "x" })),
    );
    await run(
      first.tasks.applyAgentEvent({
        workspaceId,
        taskId,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => first.outcomes().length === 1, "the failure");
    await run(first.service().dispose());

    const restarted = await startedHarness({ stores: first.stores });
    await settleFibers();
    expect(restarted.launched).toEqual([]);
    expect(restarted.service().readState({ workspaceId: "alpha" })).toEqual({
      outcomes: [],
      failure: null,
    });

    await run(
      restarted.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId,
        taskId,
        markdown: "Rejected",
        code: "qaReport",
        verdict: "rejected",
        submit: true,
      }),
    );
    await waitUntil(() => restarted.launched.length === 1, "coverage after restart");
    expect(actionsOf(restarted)).toEqual(["startReviewQaFeedbacks"]);
  });

  test("dispose discards waiting attempts", async () => {
    const h = await startedHarness();
    const taskId = await h.createTask("alpha", "in_progress");
    const release = await run(Deferred.make<void>());
    h.setLaunchGate(Deferred.await(release));
    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId,
        eventId: "build-completed",
      }),
    );
    await settleFibers();

    await run(h.service().dispose());
    await run(Deferred.succeed(release, undefined));
    await run(
      h.tasks.workflowArtifactSave({
        sourceTool: "workflow_artifact_save",
        updatedBy: "user",
        workspaceId: "alpha",
        taskId,
        markdown: "Rejected",
        code: "qaReport",
        verdict: "rejected",
        submit: true,
      }),
    );
    await settleFibers();

    expect(h.launched).toEqual([]);
    expect(h.runEvents).toEqual([]);
  });

  test("an attempt defect reports a background failure and holds no outcome", async () => {
    const h = await startedHarness();
    const taskId = await h.createTask("alpha", "in_progress");
    h.setRespond(() => Effect.die(new Error("Launch crashed.")));

    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.backgroundFailures.length === 1, "the attempt failure");
    await settleFibers();

    expect(h.backgroundFailures).toEqual([
      expect.objectContaining({ operation: "autopilot.attempt", message: "Launch crashed." }),
    ]);
    expect(h.outcomes()).toEqual([]);
  });

  test("a settings read failure stops a waiting action and gives a recovery step without retry", async () => {
    const h = await startedHarness();
    const taskId = await h.createTask("alpha", "in_progress");
    const release = await run(Deferred.make<void>());
    h.setLaunchGate(Deferred.await(release));
    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId,
        eventId: "build-completed",
      }),
    );
    h.setReadFailure(new HostOperationError({ operation: "read", message: "Config is invalid." }));
    await run(Deferred.succeed(release, undefined));
    await waitUntil(() => h.outcomes().length === 1, "the settings failure");
    await settleFibers();

    expect(h.launched).toEqual([]);
    expect(h.outcomes()).toEqual([
      expect.objectContaining({
        kind: "failed",
        message:
          "Autopilot could not read the application settings: Config is invalid. Correct the application settings, then start the action manually.",
      }),
    ]);
    expect(h.backgroundFailures).toEqual([]);
  });

  test("reports why it cannot evaluate changes, with the recovery step", async () => {
    const h = await createAutopilotHarness();
    h.setReadFailure(new HostOperationError({ operation: "read", message: "Config is invalid." }));
    await run(h.start().initialize());
    expect(h.service().readState({ workspaceId: "alpha" }).failure).toBe(
      "Autopilot could not read the application settings: Config is invalid. Correct the application settings, then restart the host.",
    );
  });

  test("starts actions in a workspace that another host reopened, from the committed change", async () => {
    const h = await startedHarness();
    const taskId = await h.createTask("alpha", "in_progress");
    await h.saveConfig(configFor(ALL_RULES, { alpha: { closed: true } }));
    // Another host reopens the workspace. The committed change carries the open state.
    await h.saveExternalConfig(configFor(ALL_RULES));

    await run(
      h.tasks.applyAgentEvent({
        workspaceId: "alpha",
        taskId,
        eventId: "build-completed",
      }),
    );
    await waitUntil(() => h.outcomes().length === 1, "the action of the reopened workspace");

    expect(h.outcomes()[0]).toMatchObject({ workspaceId: "alpha", kind: "started" });
    expect(actionsOf(h)).toEqual(["startQa"]);
    expect(h.service().readState({ workspaceId: "alpha" }).failure).toBeNull();
  });
});

const runnerSelection = () => {
  const listeners = new Set<(list: RunnersListResult) => void>();
  const remote: RunnerSummary = {
    runnerId: TEST_RUNNER_ID,
    status: "offline",
    displayName: "Laptop",
    kind: "remote",
    platform: null,
    appVersion: null,
    instanceId: null,
    capabilities: [],
  };
  const list: RunnersListResult = { hostInstanceId: "test", revision: 0, runners: [remote] };
  const setStatus = (status: RunnerSummary["status"]) => {
    remote.status = status;
    list.revision++;
    for (const listener of listeners) listener(list);
  };
  return {
    listeners,
    list,
    setStatus,
    runners: {
      subscribe: (listener: (value: RunnersListResult) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      registry: {
        list: () => Effect.succeed(list),
        listBindings: () =>
          Effect.succeed(list.runners.map(({ runnerId }) => ({ runnerId, workspaceId: "alpha" }))),
      },
    },
  };
};

describe("Autopilot runner availability", () => {
  test.each(["ready", "disabled", "second checkout"] as const)(
    "rechecks a waiting start when the runner is %s",
    async (state) => {
      const { runners, setStatus, list, listeners } = runnerSelection();
      const h = await startedHarness({ runners });
      const taskId = await h.createTask("alpha", "in_progress");
      await run(
        h.tasks.applyAgentEvent({ workspaceId: "alpha", taskId, eventId: "build-completed" }),
      );
      await waitUntil(() => listeners.size === 1, "waiting for the original runner");
      setStatus("recovering");
      expect(h.launched).toHaveLength(0);
      if (state === "disabled") await h.saveExternalConfig(configFor([]));
      if (state === "second checkout")
        list.runners.push({
          ...list.runners[0]!,
          runnerId: crypto.randomUUID(),
          status: "offline",
        });
      setStatus("online");
      setStatus("online");
      await waitUntil(() => h.outcomes().length === 1, "rechecked start");
      expect(listeners.size).toBe(0);
      expect(h.launched.map((r) => r.runnerId)).toEqual(state === "ready" ? [TEST_RUNNER_ID] : []);
      expect(h.outcomes()[0]?.kind).toBe(state === "ready" ? "started" : "skipped");
    },
  );
  test.each(["unassigned", "assigned"] as const)(
    "excludes revoked checkouts only for %s tasks",
    async (kind) => {
      const { runners, setStatus, list } = runnerSelection();
      const assigned = kind === "assigned";
      list.runners.push({
        ...list.runners[0]!,
        runnerId: crypto.randomUUID(),
        status: assigned ? "online" : "revoked",
      });
      setStatus(assigned ? "revoked" : "online");
      const h = await startedHarness({ runners });
      const taskId = await h.createTask("alpha", "in_progress");
      if (kind === "assigned") {
        const store = h.stores.get("alpha")!;
        const placement = { workspaceId: "alpha", taskId, runnerId: TEST_RUNNER_ID };
        await run(store.reserveTaskRunner(placement));
        await run(store.settleTaskRunner(placement, "prepared"));
      }
      await run(
        h.tasks.applyAgentEvent({ workspaceId: "alpha", taskId, eventId: "build-completed" }),
      );
      await waitUntil(() => h.outcomes().length === 1, "checkout selection");
      expect(h.launched.map((request) => request.runnerId)).toEqual(
        kind === "unassigned" ? [TEST_RUNNER_ID] : [],
      );
      if (kind === "assigned") expect(JSON.stringify(h.outcomes())).toContain("revoked");
    },
  );

  test("keeps the assigned runner even when only another checkout is online", async () => {
    const { runners, setStatus, list, listeners } = runnerSelection();
    list.runners.push({ ...list.runners[0]!, runnerId: crypto.randomUUID(), status: "online" });
    const h = await startedHarness({ runners });
    const taskId = await h.createTask("alpha", "in_progress");
    const store = h.stores.get("alpha")!;
    const target = { workspaceId: "alpha", taskId, runnerId: TEST_RUNNER_ID };
    await run(store.reserveTaskRunner(target));
    await run(store.settleTaskRunner(target, "prepared"));
    await run(
      h.tasks.applyAgentEvent({ workspaceId: "alpha", taskId, eventId: "build-completed" }),
    );
    await waitUntil(() => listeners.size === 1, "assignment");
    expect(h.launched).toHaveLength(0);
    setStatus("online");
    await waitUntil(() => h.outcomes().length === 1, "assigned runner launch");
    expect(h.launched.map((r) => r.runnerId)).toEqual([TEST_RUNNER_ID]);
  });
});
