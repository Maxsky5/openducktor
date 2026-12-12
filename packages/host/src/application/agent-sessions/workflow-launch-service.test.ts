import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import {
  agentSessionLiveEnvelopeSchema,
  startupOperationSnapshotSchema,
  type StartupOperationSnapshot,
} from "@openducktor/contracts";
import { createStartupProgressRecorder, withStartupProgress } from "./session-startup-progress";
import type {
  AgentSessionControlSendInput,
  AgentSessionLiveRef,
  RuntimeKind,
  WorkflowLaunchRequest,
} from "@openducktor/contracts";
import {
  createLaunchHarness,
  requestFor,
  modelFor,
  timestamp,
  failure,
} from "./test-support/workflow-launch-harness";
import { createNodeSessionLaunchControls } from "../../composition/node/server/node-session-launch-controls";
import { agentSessionRefKey } from "@openducktor/core";
import { createNodeSessionStartupTracker } from "../../composition/node/server/node-session-startup-progress";
import { builtinTaskWorkflows, reviewTaskWorkflows } from "../../test-support/task-workflows";

const runtimeKinds: RuntimeKind[] = ["opencode", "codex", "claude"];
const createdRef: AgentSessionLiveRef = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace",
  runtimeKind: "codex",
  workingDirectory: "/worktrees/task",
  externalSessionId: "session-1",
};
const builderScope = {
  kind: "workflow" as const,
  workspaceId: "workspace",
  taskId: "task",
  role: "build" as const,
};

type StartupTrackerDependencies = Parameters<typeof createNodeSessionStartupTracker>[0];

const launchTracked = (
  h: Awaited<ReturnType<typeof createLaunchHarness>>,
  request: WorkflowLaunchRequest,
  overrides: {
    taskWorkflows?: StartupTrackerDependencies["taskWorkflows"];
    finalize?: StartupTrackerDependencies["finalize"];
    probeSessionStatus?: StartupTrackerDependencies["runtime"]["probeSessionStatus"];
  } = {},
) => {
  const tracker = createNodeSessionStartupTracker({
    hostInstanceId: "host",
    eventBus: undefined,
    taskWorkflows: overrides.taskWorkflows ?? builtinTaskWorkflows,
    taskReader: h.taskReader,
    settings: {
      getLocalRepoConfig: () => Effect.succeed(h.config),
      getLocalRepoConfigByRepoPath: () => Effect.succeed(h.config),
    },
    finalize: overrides.finalize ?? h.runtime.finalizeStartupPreparation,
    runtime: {
      probeSessionStatus:
        overrides.probeSessionStatus ??
        (() => Effect.succeed({ supported: true, hasLiveSession: false })),
    },
  });
  return tracker("agent_session_workflow_launch", request, h.service.launch(request));
};

test("startup reports saved ownership, native preparation and accepted instruction from the host worker", async () => {
  const h = await createLaunchHarness("codex");
  const snapshots: StartupOperationSnapshot[] = [];
  const progress = createStartupProgressRecorder(
    {
      context: { startupAttemptId: "attempt", operationId: "operation" },
      hostInstanceId: "host",
      workspaceId: "workspace",
      scope: { kind: "task", taskId: "task", role: "build" },
    },
    (snapshot) => snapshots.push(startupOperationSnapshotSchema.parse(snapshot)),
    h.runtime.finalizeStartupPreparation,
    () => Effect.void,
  );
  const result = await Effect.runPromise(
    h.service.launch(requestFor("codex")).pipe(withStartupProgress(progress)),
  );
  expect(result.status).toBe("completed");
  expect(result.startupProgress).toMatchObject({
    phase: "completed",
    ownership: {
      state: "saved",
      target: { kind: "task", record: { externalSessionId: "session-1" } },
    },
    prepared: { ref: createdRef },
    instruction: { state: "accepted" },
  });
  expect(
    result.startupProgress?.steps
      .filter((step) => step.state === "completed")
      .map((step) => step.id),
  ).toEqual([
    "request",
    "checks",
    "checkout",
    "prepare",
    "save",
    "workflow",
    "publish",
    "handoff",
    "instruction",
  ]);
  expect(
    snapshots.some(
      (snapshot) =>
        snapshot.steps.some((step) => step.id === "instruction" && step.state === "running") &&
        snapshot.ownership.state === "saved" &&
        snapshot.prepared !== undefined,
    ),
  ).toBe(true);
  expect(snapshots.map((snapshot) => snapshot.revision)).toEqual(
    snapshots.map((_, index) => index + 1),
  );
});

test("startup publishes every setup step of a new task worktree in one snapshot", async () => {
  const h = await createLaunchHarness("codex");
  h.setWorktreeExists(false);
  const snapshots: StartupOperationSnapshot[] = [];
  const progress = createStartupProgressRecorder(
    {
      context: { startupAttemptId: "attempt", operationId: "operation" },
      hostInstanceId: "host",
      workspaceId: "workspace",
      scope: { kind: "task", taskId: "task", role: "build" },
    },
    (snapshot) => snapshots.push(startupOperationSnapshotSchema.parse(snapshot)),
    h.runtime.finalizeStartupPreparation,
    () => Effect.void,
  );
  await Effect.runPromise(
    h.service.launch(requestFor("codex")).pipe(withStartupProgress(progress)),
  );

  const planned = snapshots.find((snapshot) =>
    snapshot.steps.some((step) => step.id === "checkout"),
  );
  expect(planned?.steps.filter((step) => step.state === "pending").map((step) => step.id)).toEqual([
    "checkout",
    "upstream",
    "prepare",
    "instruction",
  ]);
});

test.each<[boolean, "completed" | "failed"]>([
  [true, "completed"],
  [false, "failed"],
])(
  "a launch with an existing worktree %p needs the worktree setup settings: %p",
  async (worktreeExists, status) => {
    const h = await createLaunchHarness("codex");
    h.setWorktreeExists(worktreeExists);
    h.breakSharedSettings(["worktreeCopyPaths"]);
    const result = await Effect.runPromise(h.service.launch(requestFor("codex")));
    expect(result.status).toBe(status);
  },
);

test("a fresh launch of a new task worktree reads the shared settings file once", async () => {
  const h = await createLaunchHarness("codex");
  h.setWorktreeExists(false);
  const result = await Effect.runPromise(h.service.launch(requestFor("codex")));
  expect(result.status).toBe("completed");
  expect(h.starts).toHaveLength(1);
  expect(h.settingsFileReads()).toBe(1);
});

test("a manual launch with its model and first message needs only the prompt entries of its role", async () => {
  const h = await createLaunchHarness("codex");
  h.breakSharedSettings([
    "defaultTargetBranch",
    "branchPrefix",
    "defaultModel",
    "namingModel",
    "agentDefaults",
    "actions",
    "beforeWorktreeRemoval",
    "worktreeCopyPaths",
  ]);
  const result = await Effect.runPromise(h.service.launch(requestFor("codex")));
  expect(result.status).toBe("completed");
});

test("a fresh launch checks the settings of a new worktree before it saves the target", async () => {
  const h = await createLaunchHarness("codex");
  h.setWorktreeExists(false);
  h.breakSharedSettings(["worktreeCopyPaths"]);
  const before = h.getTask().targetBranch;
  const result = await Effect.runPromise(
    h.service.launch({
      ...requestFor("codex"),
      targetBranch: { remote: "origin", branch: "next" },
    }),
  );
  expect(result).toMatchObject({
    status: "failed",
    failure: { message: expect.stringContaining(".openducktor.json is not valid JSON.") },
  });
  expect(h.getTask().targetBranch).toEqual(before);
  expect(h.starts).toHaveLength(0);
});

test("an automatic launch with a role default does not need the repository default", async () => {
  const h = await createLaunchHarness("codex");
  h.setRoleDefault("build", modelFor("codex"));
  h.setModelDefault(undefined);
  h.breakSharedSettings(["defaultModel"]);
  const result = await Effect.runPromise(
    h.launchAutomatic({
      ...requestFor("codex"),
      policy: { kind: "automatic", actionId: "startBuilder" },
    }),
  );
  expect(result.status).toBe("completed");
});

test("startup keeps a new task checkout when native Stop is acknowledged but remains unconfirmed", async () => {
  const h = await createLaunchHarness("codex");
  h.setWorktreeExists(false);
  h.setSaveFailure();
  const request = {
    ...requestFor("codex"),
    startup: { startupAttemptId: "attempt", operationId: "operation" },
  };
  const result = await Effect.runPromise(
    launchTracked(h, request, {
      probeSessionStatus: () => Effect.succeed({ supported: true, hasLiveSession: true }),
    }),
  );
  expect(result.status).toBe("failed");
  expect(result.failure?.message).toContain("did not confirm that session session-1 stopped");
  expect(result.startupProgress?.steps).toContainEqual(
    expect.objectContaining({
      id: "stop-session",
      state: "failed",
      resources: [
        {
          kind: "worktree",
          value: "/worktrees/task",
          state: "retained",
          nextAction: "Stop native session session-1 before removing its checkout.",
        },
      ],
    }),
  );
  expect(h.stops).toContain("session-1");
  expect(h.removedWorktrees).toHaveLength(0);
  expect(h.deletedBranches).toHaveLength(0);
});

test("startup retains confirmed resource removal after task rollback settles", async () => {
  const h = await createLaunchHarness("codex");
  h.setWorktreeExists(false);
  h.setSaveFailure();
  const request = {
    ...requestFor("codex"),
    startup: { startupAttemptId: "attempt", operationId: "operation" },
  };
  const result = await Effect.runPromise(launchTracked(h, request));
  expect(result).toMatchObject({
    status: "failed",
    startupProgress: {
      phase: "failed",
      steps: expect.arrayContaining([
        expect.objectContaining({
          id: "cleanup",
          state: "completed",
          resources: [
            { kind: "worktree", value: "/worktrees/task", state: "removed" },
            { kind: "branch", value: "odt/task-task", state: "removed" },
          ],
        }),
      ]),
    },
  });
  expect(h.removedWorktrees).toEqual(["/worktrees/task"]);
  expect(h.deletedBranches).toEqual(["odt/task-task"]);
});

test.each(["write_start", "unknown_action"])(
  "tracked startup uses task workflow validation for %s",
  async (actionId) => {
    const h = await createLaunchHarness("codex", {
      taskWorkflows: reviewTaskWorkflows,
      task: { issueType: "feature", status: "open" },
    });
    const request: WorkflowLaunchRequest = {
      ...requestFor("codex"),
      policy: {
        kind: "manual",
        actionId,
        decision: { startMode: "fresh", selectedModel: modelFor("codex") },
      },
      startup: { startupAttemptId: "attempt", operationId: "operation" },
    };
    const launch = launchTracked(h, request, {
      taskWorkflows: reviewTaskWorkflows,
    });
    if (actionId === "unknown_action") {
      const result = await Effect.runPromise(Effect.result(launch));
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "HostValidationError",
          field: "workflowLaunch",
          message: expect.stringContaining(actionId),
        },
      });
      return;
    }
    const result = await Effect.runPromise(launch);
    expect(result).toMatchObject({
      status: "completed",
      role: "writer",
      startupProgress: {
        scope: { kind: "task", taskId: "task", role: "writer" },
        phase: "completed",
        ownership: {
          state: "saved",
          target: { kind: "task", record: { role: "writer", externalSessionId: "session-1" } },
        },
        prepared: { ref: createdRef },
        instruction: { state: "accepted" },
      },
    });
  },
);

test("tracked no-message repair finishes the same saved Builder under the task startup policy", async () => {
  const h = await createLaunchHarness("codex");
  const sourceSession = h.addTaskSession("saved-builder");
  const result = await Effect.runPromise(
    h.service.launch({
      ...requestFor("codex"),
      startup: { startupAttemptId: "repair-attempt", operationId: "repair" },
      policy: {
        kind: "manual",
        actionId: "build_implementation_start",
        decision: { startMode: "reuse", sourceSession },
      },
      instruction: { kind: "none" },
    }),
  );
  expect(result).toMatchObject({
    status: "completed",
    session: { externalSessionId: "saved-builder" },
  });
  expect(h.getTask().status).toBe("in_progress");
  expect(h.records.map((record) => record.externalSessionId)).toEqual(["saved-builder"]);
  expect(h.resumes).toHaveLength(1);
  expect(h.starts).toHaveLength(0);
  expect(h.forks).toHaveLength(0);
  expect(h.sends).toHaveLength(0);
});

test.each(["untracked", "instruction", "wrong-role", "wrong-target", "closed-task"] as const)(
  "saved Builder repair keeps the existing policy for %s",
  async (rejected) => {
    const h = await createLaunchHarness("codex");
    const sourceSession = h.addTaskSession("saved-builder", {
      role: rejected === "wrong-role" ? "spec" : "build",
    });
    if (rejected === "wrong-target") sourceSession.externalSessionId = "missing-session";
    if (rejected === "closed-task") h.setTaskStatus("closed");
    const request: WorkflowLaunchRequest = {
      ...requestFor("codex"),
      policy: {
        kind: "manual",
        actionId: "build_implementation_start",
        decision: { startMode: "reuse", sourceSession },
      },
      instruction:
        rejected === "instruction"
          ? { kind: "message", parts: [{ kind: "text", text: "Start again" }] }
          : { kind: "none" },
    };
    if (rejected !== "untracked")
      request.startup = { startupAttemptId: "repair-attempt", operationId: "repair" };
    const result = await Effect.runPromise(h.service.launch(request));
    expect(result.status).toBe("failed");
    expect(h.resumes).toHaveLength(0);
    expect(h.sends).toHaveLength(0);
    expect(h.records).toHaveLength(1);
  },
);

/** Lets forked launches reach their next wait point. */
const yieldToFibers = Effect.gen(function* () {
  for (let index = 0; index < 20; index += 1) yield* Effect.yieldNow;
});

const pausePoint = async () => {
  const entered = await Effect.runPromise(Deferred.make<void>());
  const release = await Effect.runPromise(Deferred.make<void>());
  return {
    entered,
    release,
    pause: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
    open: Deferred.succeed(release, undefined),
  };
};

const reuseRequest = (
  sourceSession: Omit<AgentSessionLiveRef, "runnerId" | "workspaceId">,
  parts: AgentSessionControlSendInput["parts"] = [{ kind: "text", text: "Resolve the conflict." }],
): WorkflowLaunchRequest => ({
  ...requestFor("codex"),
  policy: {
    kind: "manual",
    actionId: "build_rebase_conflict_resolution",
    decision: { startMode: "reuse", sourceSession },
  },
  instruction: { kind: "message", parts },
});

const completeTurn = async (
  h: Awaited<ReturnType<typeof createLaunchHarness>>,
  source: Omit<AgentSessionLiveRef, "runnerId" | "workspaceId">,
): Promise<void> => {
  const ref = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace", ...source };
  h.live.get(agentSessionRefKey(ref))!.activity = "idle";
  Effect.runSync(
    h.messageDelivery.observeChanges([
      {
        type: "transcript_event",
        event: {
          type: "session_idle",
          sessionRef: ref,
          externalSessionId: source.externalSessionId,
          timestamp,
          turnOutcome: "completed",
        },
      },
    ]),
  );
  await h.runBackground();
};

test.each(["pull_request", "build_rebase_conflict_resolution"] as const)(
  "manual reuse queues %s while the Builder works and delivers it after the turn",
  async (actionId) => {
    const h = await createLaunchHarness("opencode");
    h.enablePullRequests();
    h.setTaskStatus(actionId === "pull_request" ? "human_review" : "in_progress");
    const source = h.addTaskSession("builder", { live: true, working: true });
    const text =
      actionId === "pull_request" ? "Generate the pull request." : "Resolve the conflict.";
    const parts = [{ kind: "text" as const, text }];
    const request = reuseRequest(source, parts);
    if (actionId === "pull_request") request.instruction = { kind: "kickoff", text };
    const result = await Effect.runPromise(
      launchTracked(h, {
        ...request,
        startup: { startupAttemptId: "attempt", operationId: "operation" },
        policy: {
          kind: "manual",
          actionId,
          role: "build",
          decision: { startMode: "reuse", sourceSession: source },
        },
      }),
    );
    expect(result).toMatchObject({
      status: "completed",
      session: source,
      startupProgress: { phase: "completed", instruction: { state: "queued" } },
    });
    expect(result.acceptedMessage).toBeUndefined();
    expect(result.unsentInstruction).toBeUndefined();
    const queued = h.messageDelivery.listQueues({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace",
    })[0]?.entries;
    expect(queued).toEqual([
      expect.objectContaining({
        state: "queued",
        parts,
      }),
    ]);

    await h.runBackground();
    const sendsBeforeCompletion = h.sends.length;
    await completeTurn(h, source);
    expect(h.sends.slice(sendsBeforeCompletion)).toEqual([
      expect.objectContaining({
        externalSessionId: "builder",
        parts,
        delivery: "new_turn",
      }),
    ]);
    expect(
      h.messageDelivery.listQueues({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace" }),
    ).toEqual([]);
  },
);

test.each([
  { admission: "admitted", custom: false },
  { admission: "admitted", custom: true },
  { admission: "blocked", custom: false },
  { admission: "canceled", custom: false },
  { admission: "publication fails", custom: false },
] as const)(
  "a working feedback session keeps review state until admission ($admission, custom workflow: $custom)",
  async ({ admission, custom }) => {
    const wait = await pausePoint();
    const reviewStatus = custom ? "approval" : "human_review";
    const activeStatus = custom ? "writing" : "in_progress";
    const eventId = custom ? "request-rewrite" : "human-request-changes";
    const setup: NonNullable<Parameters<typeof createLaunchHarness>[1]> = {
      beforeMessagePreparation: wait.pause,
    };
    if (custom) {
      setup.taskWorkflows = reviewTaskWorkflows;
      setup.task = { issueType: "feature", status: reviewStatus };
    }
    const h = await createLaunchHarness("opencode", setup);
    h.setTaskStatus(reviewStatus);
    if (admission === "publication fails") h.setPublishFailure();
    const sourceSession = h.addTaskSession("builder", {
      live: true,
      working: true,
      role: custom ? "writer" : "build",
    });
    const ref = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace", ...sourceSession };
    const kickoff = "Apply review feedback.";
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const launch = yield* Effect.forkChild(
          h.service.launch({
            ...reuseRequest(sourceSession),
            policy: {
              kind: "manual",
              actionId: custom ? "write_feedback" : "build_after_human_request_changes",
              decision: { startMode: "reuse", sourceSession },
            },
            instruction: { kind: "kickoff", text: kickoff, feedback: "Rename the helper." },
            beforeStartAction: { eventId },
          }),
        );
        yield* Effect.raceFirst(
          Deferred.await(wait.entered),
          Fiber.join(launch).pipe(
            Effect.flatMap((result) =>
              Effect.die(
                new Error(`Launch settled before queue admission: ${result.failure?.message}`),
              ),
            ),
          ),
        );
        expect(h.getTask().status).toBe(reviewStatus);
        if (admission === "blocked") {
          h.live.get(agentSessionRefKey(ref))!.pendingQuestions = [
            { requestId: "late-blocker", questions: [], blocking: true },
          ];
        }
        if (admission === "canceled") h.service.cancelSessionLaunches(ref);
        yield* wait.open;
        return yield* Fiber.join(launch);
      }).pipe(Effect.ensuring(wait.open)),
    );
    expect(h.sends).toEqual([]);
    expect(result.unsentInstruction).toBeUndefined();
    if (admission === "admitted" || admission === "publication fails") {
      expect(result.status).toBe(admission === "admitted" ? "completed" : "failed");
      if (admission === "publication fails")
        expect(result.failure?.message).toBe("Ownership publication failed");
      expect(h.getTask().status).toBe(activeStatus);
      expect(h.appliedEvents).toEqual([eventId]);
      expect(
        h.messageDelivery.listQueues({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace" })[0]
          ?.entries,
      ).toEqual([
        expect.objectContaining({ state: "queued", parts: [{ kind: "text", text: kickoff }] }),
      ]);
      if (admission === "admitted") {
        await completeTurn(h, sourceSession);
        expect(h.sends).toEqual([
          expect.objectContaining({
            externalSessionId: "builder",
            parts: [{ kind: "text", text: kickoff }],
          }),
        ]);
        expect(
          h.messageDelivery.listQueues({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace" }),
        ).toEqual([]);
      }
    } else {
      expect(result.status).toBe(admission === "blocked" ? "failed" : "canceled");
      if (admission === "blocked") expect(result.failure?.message).toContain("pending request");
      expect(h.getTask().status).toBe(reviewStatus);
      expect(h.appliedEvents).toEqual([]);
      expect(
        h.messageDelivery.listQueues({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace" }),
      ).toEqual([]);
    }
  },
);

test.each(runtimeKinds)("Autopilot queues a message for a working %s session", async (kind) => {
  const h = await createLaunchHarness(kind);
  h.setTaskStatus("in_progress");
  h.setQuestionAfterSend(false);
  const source = h.addTaskSession("builder", {
    live: true,
    working: true,
    pendingQuestion: { blocking: false },
  });
  const parts = [{ kind: "text" as const, text: "Review the QA feedback." }];
  const result = await Effect.runPromise(
    h.launchAutomatic({
      ...requestFor(kind),
      policy: { kind: "automatic", actionId: "startReviewQaFeedbacks" },
      instruction: { kind: "message", parts },
    }),
  );
  expect(result).toMatchObject({ status: "completed", startMode: "reuse" });
  expect(result.acceptedMessage).toBeUndefined();
  expect(result.failure).toBeUndefined();
  expect(result.unsentInstruction).toBeUndefined();
  expect(h.envelopes).not.toContainEqual(
    expect.objectContaining({
      type: "session_operation_updated",
      observation: expect.objectContaining({ failure: expect.anything() }),
    }),
  );
  expect(
    h.messageDelivery.listQueues({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace" })[0]
      ?.entries,
  ).toEqual([expect.objectContaining({ parts, state: "queued" })]);
  expect(h.starts).toEqual([]);
  expect(h.resumes).toEqual([]);
  await h.runBackground();
  expect(h.sends).toHaveLength(1);

  const ref = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace", ...source };
  const live = h.live.get(agentSessionRefKey(ref))!;
  live.pendingQuestions = [{ requestId: "late-question", questions: [], blocking: false }];
  h.setTaskStatus("blocked");
  await completeTurn(h, source);
  expect(h.sends).toHaveLength(2);
  expect(h.sends[1]).toMatchObject({
    ...ref,
    sessionScope: builderScope,
    parts,
    delivery: "new_turn",
  });
  expect(h.sends[1]?.systemPrompt).toContain("Task context");
  expect(h.sends[1]?.systemPrompt).toContain("- currentStatus: blocked");
  expect(h.sends[1]?.resolvedQuestionRequestIds).toEqual(["late-question"]);
  expect(
    h.messageDelivery.listQueues({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace" }),
  ).toEqual([]);
});

test.each(["codex", "claude", "opencode"] as const)(
  "%s publishes saved task ownership before the first native send",
  async (runtimeKind) => {
    const h = await createLaunchHarness(runtimeKind);
    const send = await pausePoint();
    h.setSendGate(Deferred.await(send.release));
    await Effect.runPromise(
      Effect.gen(function* () {
        const launch = yield* Effect.forkChild(h.service.launch(requestFor(runtimeKind)));
        yield* Deferred.await(h.sendEntered);
        expect(
          h.envelopes.map((event) => agentSessionLiveEnvelopeSchema.parse(event)),
        ).toContainEqual({
          type: "task_session_records_updated",
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace",
          taskId: "task",
          agentSessions: h.records,
          liveSession: expect.objectContaining({
            activity: "running",
            ref: expect.objectContaining({ runtimeKind }),
          }),
          sequence: expect.any(Number),
        });
        yield* send.open;
        expect((yield* Fiber.join(launch)).status).toBe("completed");
      }).pipe(Effect.ensuring(send.open)),
    );
  },
);

test.each(runtimeKinds)(
  "fresh %s launch saves ownership and sends the first instruction with no browser",
  async (kind) => {
    const h = await createLaunchHarness(kind);
    const result = await Effect.runPromise(h.service.launch(requestFor(kind)));
    expect(result).toEqual({
      workspaceId: "workspace",
      taskId: "task",
      role: "build",
      startMode: "fresh",
      status: "completed",
      model: modelFor(kind),
      session: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "session-1",
        runtimeKind: kind,
        workingDirectory: "/worktrees/task",
        startedAt: timestamp,
        status: "idle",
      },
      acceptedMessage: expect.objectContaining({
        externalSessionId: "session-1",
        messageId: "message-1",
      }),
    });
    expect(h.records).toHaveLength(1);
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]).toMatchObject({
      externalSessionId: "session-1",
      parts: [{ kind: "text", text: "\n  first instruction\n" }],
      sessionScope: builderScope,
    });
    expect(h.sends[0]?.systemPrompt).toContain("Task context");
    expect(h.getTask().status).toBe("in_progress");
    const state = await Effect.runPromise(
      h.runtime.read({ workspaceId: "workspace", ...result.session! }),
    );
    expect(state.type === "live" && state.session.activity).toBe("waiting_for_question");
  },
);

test("Resolve conflicts with Reuse existing sends the message to the live Builder session", async () => {
  const h = await createLaunchHarness();
  h.setTaskStatus("in_progress");
  const sourceSession = h.addTaskSession("builder", { live: true });
  const parts: AgentSessionControlSendInput["parts"] = [
    { kind: "text", text: "Resolve the rebase conflict in " },
    {
      kind: "file_reference",
      file: { id: "file", path: "src/main.ts", name: "main.ts", kind: "code" },
    },
  ];
  const result = await Effect.runPromise(h.service.launch(reuseRequest(sourceSession, parts)));
  expect(result).toMatchObject({
    status: "completed",
    role: "build",
    startMode: "reuse",
    model: modelFor("codex"),
    session: { externalSessionId: "builder", workingDirectory: "/worktrees/task" },
    acceptedMessage: { externalSessionId: "builder" },
  });
  expect(result.failure).toBeUndefined();
  expect(h.starts).toEqual([]);
  expect(h.forks).toEqual([]);
  expect(h.resumes).toEqual([]);
  expect(h.sends).toHaveLength(1);
  expect(h.sends[0]).toMatchObject({
    externalSessionId: "builder",
    workingDirectory: "/worktrees/task",
    parts,
    sessionScope: builderScope,
  });
  expect(h.records.map((record) => record.externalSessionId)).toEqual(["builder"]);
});

test.each(runtimeKinds)(
  "reuse %s resumes the saved source without creating a session",
  async (kind) => {
    const h = await createLaunchHarness(kind);
    h.setTaskStatus("in_progress");
    const sourceSession = h.addTaskSession("source");
    const result = await Effect.runPromise(
      h.service.launch({
        ...requestFor(kind),
        policy: {
          kind: "manual",
          actionId: "build_after_qa_rejected",
          decision: { startMode: "reuse", sourceSession },
        },
      }),
    );
    expect(result).toMatchObject({
      status: "completed",
      startMode: "reuse",
      session: { externalSessionId: "source" },
      acceptedMessage: { externalSessionId: "source" },
    });
    expect(h.starts).toHaveLength(0);
    expect(h.resumes).toEqual(["source"]);
    expect(h.sends[0]).not.toHaveProperty("model");
  },
);

test.each([
  { speed: "fast", saved: { ...modelFor("claude"), speed: "fast" } },
  { speed: null, saved: modelFor("claude") },
])("reuse saves speed $speed before its kickoff turn", async ({ speed, saved }) => {
  const h = await createLaunchHarness("claude");
  h.setTaskStatus("in_progress");
  const sourceSession = h.addTaskSession("source", {
    selectedModel: speed ? modelFor("claude") : { ...modelFor("claude"), speed: "fast" },
  });
  const result = await Effect.runPromise(
    h.service.launch({
      ...requestFor("claude"),
      policy: {
        kind: "manual",
        actionId: "build_after_qa_rejected",
        decision: { startMode: "reuse", sourceSession, speed },
      },
    }),
  );
  expect(result).toMatchObject({ status: "completed" });
  expect(result.failure).toBeUndefined();
  expect(h.records[0]?.selectedModel).toEqual({ ...saved, runtimeProfileId: "claude" });
  expect(h.sends[0]).not.toHaveProperty("model");
});

test.each(runtimeKinds)(
  "fork %s uses the task-owned parent and saves the child before the first send",
  async (kind) => {
    const h = await createLaunchHarness(kind);
    h.enablePullRequests();
    h.setTaskStatus("human_review");
    const sourceSession = h.addTaskSession("parent");
    const result = await Effect.runPromise(
      h.service.launch({
        ...requestFor(kind),
        policy: {
          kind: "manual",
          actionId: "pull_request",
          role: "build",
          decision: { startMode: "fork", sourceSession, selectedModel: modelFor(kind) },
        },
      }),
    );
    expect(result).toMatchObject({
      status: "completed",
      startMode: "fork",
      session: { externalSessionId: "fork-1", workingDirectory: "/worktrees/task" },
      acceptedMessage: { externalSessionId: "fork-1" },
    });
    expect(h.forks).toEqual(["parent"]);
    expect(h.starts).toHaveLength(0);
    expect(h.records.map((record) => record.externalSessionId)).toEqual(["parent", "fork-1"]);
    expect(h.sends.map((input) => input.externalSessionId)).toEqual(["fork-1"]);
  },
);

test("manual reuse loads no runtime catalog and keeps a stored model that the catalog does not list", async () => {
  const h = await createLaunchHarness();
  h.setTaskStatus("in_progress");
  const retired = { ...modelFor("codex"), modelId: "retired-model", variant: "retired" };
  const sourceSession = h.addTaskSession("builder", { live: true, selectedModel: retired });
  const result = await Effect.runPromise(h.service.launch(reuseRequest(sourceSession)));
  expect(result).toMatchObject({ status: "completed", model: retired });
  expect(h.catalogLoads()).toBe(0);
  expect(h.sends[0]).not.toHaveProperty("model");
});

test("a reuse launch refuses a source session that waits for blocking input", async () => {
  const h = await createLaunchHarness();
  h.setTaskStatus("human_review");
  const sourceSession = h.addTaskSession("builder", {
    live: true,
    pendingQuestion: { blocking: true },
  });
  const result = await Effect.runPromise(
    h.service.launch({
      ...reuseRequest(sourceSession),
      policy: {
        kind: "manual",
        actionId: "build_after_human_request_changes",
        decision: { startMode: "reuse", sourceSession },
      },
      instruction: { kind: "kickoff", feedback: "Rename the helper." },
      beforeStartAction: { eventId: "human-request-changes" },
    }),
  );
  expect(result).toMatchObject({
    status: "failed",
    failure: { message: expect.stringContaining("waiting for an approval or question") },
  });
  expect(result.session).toBeUndefined();
  expect(h.getTask().status).toBe("human_review");
  expect(h.sends).toEqual([]);
});

test.each(["manual", "automatic"] as const)(
  "a %s reuse launch answers open background questions with its first message",
  async (policy) => {
    const h = await createLaunchHarness();
    h.setTaskStatus("in_progress");
    const sourceSession = h.addTaskSession("builder", {
      live: true,
      pendingQuestion: { blocking: false },
    });
    const result = await Effect.runPromise(
      policy === "manual"
        ? h.service.launch(reuseRequest(sourceSession))
        : h.launchAutomatic({
            ...requestFor("codex"),
            policy: { kind: "automatic", actionId: "startReviewQaFeedbacks" },
          }),
    );
    expect(result.status).toBe("completed");
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]?.resolvedQuestionRequestIds).toEqual(["open-question"]);
  },
);

test("a second manual launch for the same task waits for the first and both complete", async () => {
  const h = await createLaunchHarness();
  h.setQuestionAfterSend(false);
  const send = await pausePoint();
  h.setSendGate(Deferred.await(send.release));
  const conflictParts: AgentSessionControlSendInput["parts"] = [
    { kind: "text", text: "Resolve the conflict." },
  ];
  await Effect.runPromise(
    Effect.gen(function* () {
      const first = yield* Effect.forkChild(h.service.launch(requestFor("codex")));
      yield* Deferred.await(h.sendEntered);
      const second = yield* Effect.forkChild(
        h.service.launch(
          reuseRequest(
            {
              externalSessionId: "session-1",
              runtimeKind: "codex",
              workingDirectory: "/worktrees/task",
            },
            conflictParts,
          ),
        ),
      );
      yield* yieldToFibers;
      expect(second.pollUnsafe()).toBeUndefined();
      expect(h.sends).toHaveLength(1);
      yield* send.open;
      expect(yield* Fiber.join(first)).toMatchObject({ status: "completed", startMode: "fresh" });
      expect(yield* Fiber.join(second)).toMatchObject({
        status: "completed",
        startMode: "reuse",
        session: { externalSessionId: "session-1" },
      });
    }).pipe(Effect.ensuring(send.open)),
  );
  expect(h.starts).toEqual(["session-1"]);
  expect(h.sends.map((input) => [input.externalSessionId, input.parts])).toEqual([
    ["session-1", [{ kind: "text", text: "\n  first instruction\n" }]],
    ["session-1", conflictParts],
  ]);
});

test("automatic actions for one task wait for the prior launch to finish", async () => {
  const h = await createLaunchHarness();
  const send = await pausePoint();
  h.setSendGate(Deferred.await(send.release));
  await Effect.runPromise(
    Effect.gen(function* () {
      const planner = yield* Effect.forkChild(
        h.launchAutomatic({
          ...requestFor("codex"),
          policy: { kind: "automatic", actionId: "startPlanner" },
        }),
      );
      yield* Deferred.await(h.sendEntered);
      const builder = yield* Effect.forkChild(
        h.launchAutomatic({
          ...requestFor("codex"),
          policy: { kind: "automatic", actionId: "startBuilder" },
        }),
      );
      yield* yieldToFibers;
      expect(h.starts).toEqual(["session-1"]);
      yield* send.open;
      expect(yield* Fiber.join(planner)).toMatchObject({ status: "completed", role: "planner" });
      expect(yield* Fiber.join(builder)).toMatchObject({ status: "completed", role: "build" });
    }).pipe(Effect.ensuring(send.open)),
  );
  expect(h.records.map((record) => record.role)).toEqual(["planner", "build"]);
  expect(h.sends.map((input) => input.externalSessionId)).toEqual(["session-1", "session-2"]);
  expect(h.getTask().status).toBe("in_progress");
});

test("an automatic launch runs its start check at its turn, before any launch work", async () => {
  const h = await createLaunchHarness();
  const send = await pausePoint();
  h.setSendGate(Deferred.await(send.release));
  const startsAtCheck: number[] = [];
  await Effect.runPromise(
    Effect.gen(function* () {
      const manual = yield* Effect.forkChild(h.service.launch(requestFor("codex")));
      yield* Deferred.await(h.sendEntered);
      const automatic = yield* Effect.forkChild(
        h.service.launch({
          ...requestFor("codex"),
          policy: {
            kind: "automatic",
            actionId: "startBuilder",
            startCheck: Effect.sync(() => {
              startsAtCheck.push(h.starts.length);
              return { start: false as const, reason: "The task moved on." };
            }),
          },
        }),
      );
      yield* yieldToFibers;
      expect(startsAtCheck).toEqual([]);
      yield* send.open;
      expect((yield* Fiber.join(manual)).status).toBe("completed");
      expect(yield* Fiber.join(automatic)).toMatchObject({
        status: "skipped",
        skipReason: "The task moved on.",
        role: "build",
      });
    }).pipe(Effect.ensuring(send.open)),
  );
  expect(startsAtCheck).toEqual([1]);
  expect(h.starts).toEqual(["session-1"]);
  expect(h.catalogLoads()).toBe(0);
});

test("a failed start check fails the automatic launch before any launch work", async () => {
  const h = await createLaunchHarness();
  const result = await Effect.runPromise(
    h.service.launch({
      ...requestFor("codex"),
      policy: {
        kind: "automatic",
        actionId: "startBuilder",
        startCheck: Effect.fail(failure("Task read failed")),
      },
    }),
  );
  expect(result).toMatchObject({ status: "failed", failure: { message: "Task read failed" } });
  expect(h.starts).toHaveLength(0);
  expect(h.catalogLoads()).toBe(0);
});

test.each(["before its first native send", "after native acceptance"] as const)(
  "task lifecycle work for the same task is not rejected while a launch waits %s",
  async (point) => {
    const wait = await pausePoint();
    const h = await createLaunchHarness(
      "codex",
      point === "after native acceptance" ? { holdRelease: wait.pause } : {},
    );
    if (point === "before its first native send") h.setPublicationGate(wait.pause);
    const other = h.addTaskSession("other", { live: true });
    await Effect.runPromise(
      Effect.gen(function* () {
        const launch = yield* Effect.forkChild(h.service.launch(requestFor("codex")));
        yield* Deferred.await(wait.entered);
        expect(h.sends).toHaveLength(point === "after native acceptance" ? 1 : 0);
        yield* Effect.scoped(
          h.lifecycle.acquireLifecycle("workspace", ["task"], "run a task lifecycle operation"),
        );
        const accepted = yield* h.commands.sendUserMessage({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace",
          ...other,
          sessionScope: builderScope,
          parts: [{ kind: "text", text: "Message for another Builder session" }],
          delivery: "new_turn",
        });
        expect(accepted).toMatchObject({ type: "user_message", externalSessionId: "other" });
        yield* wait.open;
        expect((yield* Fiber.join(launch)).status).toBe("completed");
      }).pipe(Effect.ensuring(wait.open)),
    );
    expect(h.sends.map((input) => input.externalSessionId).sort()).toEqual(["other", "session-1"]);
  },
);

test.each([
  ["manual", "kickoff"],
  ["manual", "message"],
  ["automatic", "kickoff"],
  ["automatic", "message"],
] as const)(
  "a rejected %s first send returns the saved session and the unsent %s instruction",
  async (policy, instruction) => {
    const h = await createLaunchHarness();
    h.setSendFailure("rejected");
    const parts: AgentSessionControlSendInput["parts"] = [
      { kind: "text", text: "Review " },
      {
        kind: "file_reference",
        file: { id: "file", path: "src/main.ts", name: "main.ts", kind: "code" },
      },
    ];
    const request: WorkflowLaunchRequest =
      instruction === "kickoff"
        ? requestFor("codex")
        : { ...requestFor("codex"), instruction: { kind: "message", parts } };
    const result = await Effect.runPromise(
      policy === "automatic"
        ? h.launchAutomatic({
            ...request,
            policy: { kind: "automatic", actionId: "startBuilder" },
          })
        : h.service.launch(request),
    );
    expect(result).toMatchObject({
      status: "failed",
      session: { externalSessionId: "session-1" },
      failure: { message: "The model is not available.", cleanupErrors: [] },
    });
    expect(result.unsentInstruction).toEqual(
      instruction === "kickoff" ? [{ kind: "text", text: "\n  first instruction\n" }] : parts,
    );
    expect(result.acceptedMessage).toBeUndefined();
    expect(h.records).toHaveLength(1);
    expect(h.sends).toHaveLength(1);
    expect(h.stops).toEqual([]);
    expect(
      h.messageDelivery.listQueues({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace" }),
    ).toEqual([]);
    h.setSendFailure(null);
    const next = await Effect.runPromise(
      h.messageDelivery.submit({
        ...createdRef,
        sessionScope: builderScope,
        submissionId: "next-message",
        mode: "default",
        parts: [{ kind: "text", text: "Use another model." }],
      }),
    );
    expect(next.kind).toBe("accepted");
    expect(h.sends).toHaveLength(2);
  },
);

test("a first send without an answer returns no instruction and asks the user to inspect the session", async () => {
  const h = await createLaunchHarness();
  h.setSendFailure("uncertain");
  const result = await Effect.runPromise(h.service.launch(requestFor("codex")));
  expect(result).toMatchObject({
    status: "failed",
    session: { externalSessionId: "session-1" },
    failure: {
      message:
        "Native connection lost. The runtime can have received the first instruction. Inspect the session before you send it again.",
      cleanupErrors: [],
    },
  });
  expect(result.unsentInstruction).toBeUndefined();
  expect(result.acceptedMessage).toBeUndefined();
  expect(h.sends).toHaveLength(1);
});

test("a reused session with unknown delivery keeps a locked queue entry and offers no resend", async () => {
  const h = await createLaunchHarness();
  h.setTaskStatus("in_progress");
  h.setSendFailure("uncertain");
  const source = h.addTaskSession("builder", { live: true });
  const result = await Effect.runPromise(
    launchTracked(h, {
      ...reuseRequest(source),
      startup: { startupAttemptId: "attempt", operationId: "operation" },
    }),
  );
  expect(result).toMatchObject({
    status: "failed",
    failure: { message: expect.stringContaining("Inspect the session before you send it again.") },
    startupProgress: { instruction: { state: "unknown" } },
  });
  expect(result.unsentInstruction).toBeUndefined();
  expect(
    h.messageDelivery.listQueues({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace" })[0]
      ?.entries,
  ).toEqual([expect.objectContaining({ state: "acceptance_unknown" })]);
});

test("the first send reaches the runtime adapter with its native admission options", async () => {
  const h = await createLaunchHarness();
  const result = await Effect.runPromise(h.service.launch(requestFor("codex")));
  expect(result.status).toBe("completed");
  expect(h.sendOptions).toMatchObject([
    {
      assertCurrent: expect.any(Function),
      onSent: expect.any(Function),
    },
  ]);
});

test("a browser that attaches after the caller left sees the launch failure in the session", async () => {
  const h = await createLaunchHarness();
  const send = await pausePoint();
  h.setSendGate(Deferred.await(send.release));
  h.setSendFailure("uncertain");
  const failures = () =>
    h.envelopes
      .map((event) => agentSessionLiveEnvelopeSchema.parse(event))
      .flatMap((envelope) =>
        envelope.type === "session_upsert" && envelope.session.launchFailure
          ? [{ ref: envelope.session.ref, launchFailure: envelope.session.launchFailure }]
          : [],
      );
  await Effect.runPromise(
    Effect.gen(function* () {
      const caller = yield* Effect.forkChild(h.service.launch(requestFor("codex")));
      yield* Deferred.await(h.sendEntered);
      // The browser closes. The host worker still settles the launch.
      yield* Fiber.interrupt(caller);
      yield* Deferred.succeed(send.release, undefined);
      for (let attempt = 0; attempt < 100 && failures().length === 0; attempt += 1)
        yield* Effect.sleep(1);
    }),
  );
  const [failure] = failures();
  if (!failure) throw new Error("Expected the launch failure in the session.");
  expect(failure.launchFailure.message).toBe(
    "The session launch failed: Native connection lost. The runtime can have received the first instruction. Inspect the session before you send it again.",
  );
  // The failure is host state. It must not end the runtime turn in the transcript.
  expect(
    h.envelopes
      .map((event) => agentSessionLiveEnvelopeSchema.parse(event))
      .filter(
        (envelope) =>
          envelope.type === "transcript_event" &&
          (envelope.event.type === "turn_error" || envelope.event.type === "session_error"),
      ),
  ).toEqual([]);
  const published = h.envelopes.length;

  await Effect.runPromise(
    h.runtime.refresh({
      runnerId: failure.ref.runnerId,
      workspaceId: failure.ref.workspaceId,
    }),
  );
  const attached = h.envelopes
    .slice(published)
    .map((event) => agentSessionLiveEnvelopeSchema.parse(event))
    .find((envelope) => envelope.type === "snapshot");
  if (attached?.type !== "snapshot") throw new Error("Expected a fresh snapshot.");
  expect(attached.sessions).toContainEqual(
    expect.objectContaining({ ref: failure.ref, launchFailure: failure.launchFailure }),
  );
});

test("an accepted first send that fails afterwards returns the accepted message and no unsent instruction", async () => {
  const h = await createLaunchHarness();
  h.setSendFailure("accepted");
  const result = await Effect.runPromise(h.service.launch(requestFor("codex")));
  expect(result).toMatchObject({
    status: "failed",
    session: { externalSessionId: "session-1" },
    acceptedMessage: { externalSessionId: "session-1", messageId: "message-1" },
    failure: { message: expect.stringContaining("Exact publication failure") },
  });
  expect(result.unsentInstruction).toBeUndefined();
  expect(h.sends).toHaveLength(1);
  expect(h.stops).toEqual([]);
});

test("canceling a reuse target cancels its queued launch without a send or a stop", async () => {
  const h = await createLaunchHarness();
  const sourceSession = h.addTaskSession("builder", { live: true });
  const send = await pausePoint();
  h.setSendGate(Deferred.await(send.release));
  await Effect.runPromise(
    Effect.gen(function* () {
      const first = yield* Effect.forkChild(h.service.launch(requestFor("codex")));
      yield* Deferred.await(h.sendEntered);
      const queued = yield* Effect.forkChild(h.service.launch(reuseRequest(sourceSession)));
      yield* yieldToFibers;
      h.service.cancelSessionLaunches({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace",
        ...sourceSession,
      });
      yield* send.open;
      expect((yield* Fiber.join(first)).status).toBe("completed");
      const canceled = yield* Fiber.join(queued);
      expect(canceled).toMatchObject({
        status: "canceled",
        failure: { message: "Session launch was canceled.", cleanupErrors: [] },
      });
      expect(canceled.session).toBeUndefined();
      expect(canceled.unsentInstruction).toBeUndefined();
    }).pipe(Effect.ensuring(send.open)),
  );
  expect(h.sends.map((input) => input.externalSessionId)).toEqual(["session-1"]);
  expect(h.stops).toEqual([]);
  expect(h.resumes).toEqual([]);
});

test("a canceled reuse launch does not stop the reused session", async () => {
  const h = await createLaunchHarness();
  h.setTaskStatus("in_progress");
  const sourceSession = h.addTaskSession("builder", { live: true });
  const send = await pausePoint();
  h.setSendGate(Deferred.await(send.release));
  await Effect.runPromise(
    Effect.gen(function* () {
      const launch = yield* Effect.forkChild(h.service.launch(reuseRequest(sourceSession)));
      yield* Deferred.await(h.sendEntered);
      // Shutdown interrupts the pending send. It must not wait for the runtime to answer.
      yield* h.service.shutdown();
      const result = yield* Fiber.join(launch);
      expect(result).toMatchObject({
        status: "canceled",
        session: { externalSessionId: "builder" },
      });
      expect(result.acceptedMessage).toBeUndefined();
    }).pipe(Effect.ensuring(send.open)),
  );
  expect(h.stops).toEqual([]);
  const state = await Effect.runPromise(
    h.runtime.read({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace", ...sourceSession }),
  );
  expect(state.type).toBe("live");
});

test("shutdown cancels a reused session's pending speed change", async () => {
  const model = await pausePoint();
  const h = await createLaunchHarness("claude", { beforeModelUpdate: model.pause });
  h.setTaskStatus("in_progress");
  const sourceSession = h.addTaskSession("builder", { live: true });
  const ref = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace", ...sourceSession };
  const before = await Effect.runPromise(h.runtime.read(ref));
  await Effect.runPromise(
    Effect.gen(function* () {
      const launch = yield* Effect.forkChild(
        h.service.launch({
          ...requestFor("claude"),
          policy: {
            kind: "manual",
            actionId: "build_after_qa_rejected",
            decision: { startMode: "reuse", sourceSession, speed: "fast" },
          },
        }),
      );
      yield* Deferred.await(model.entered);
      const shutdown = yield* Effect.forkChild(
        h.service.shutdown().pipe(Effect.andThen(h.commands.shutdownOperations())),
      );
      yield* yieldToFibers;
      yield* model.open;
      yield* Fiber.join(shutdown);
      expect((yield* Fiber.join(launch)).status).toBe("canceled");
    }).pipe(Effect.ensuring(model.open)),
  );
  expect(h.records[0]?.selectedModel).toEqual(modelFor("claude"));
  expect(await Effect.runPromise(h.runtime.read(ref))).toEqual(before);
  expect(h.sends).toEqual([]);
  expect(h.stops).toEqual([]);
});

test.each(["before", "during"] as const)(
  "Stop %s the first send cancels a fresh launch and stops its session",
  async (point) => {
    const h = await createLaunchHarness();
    const wait = await pausePoint();
    if (point === "before") h.setPublicationGate(wait.pause);
    else h.setSendGate(wait.pause);
    const { commands } = createNodeSessionLaunchControls(
      {
        ...h.runtime,
        stopSession: (ref, options) =>
          (options ? options.onValidated(ref) : Effect.void).pipe(
            Effect.andThen(h.runtime.stopSession(ref)),
          ),
      },
      [h.service],
      () => Effect.void,
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const launch = yield* Effect.forkChild(h.service.launch(requestFor("codex")));
        yield* Deferred.await(wait.entered);
        yield* commands.stopSession(createdRef);
        yield* wait.open;
        const result = yield* Fiber.join(launch);
        expect(result).toMatchObject({
          status: "canceled",
          session: { externalSessionId: "session-1" },
        });
        if (point === "before") {
          expect(result.failure?.message).toBe("Session launch was canceled.");
          expect(result.acceptedMessage).toBeUndefined();
        } else
          expect(result.acceptedMessage).toMatchObject({
            type: "user_message",
            externalSessionId: "session-1",
          });
        expect(result.unsentInstruction).toBeUndefined();
      }).pipe(Effect.ensuring(wait.open)),
    );
    expect(h.sends).toHaveLength(point === "before" ? 0 : 1);
    // After an accepted send, settlement stops again: the Stop can come before the turn starts.
    expect(h.stops).toEqual(point === "before" ? ["session-1"] : ["session-1", "session-1"]);
    expect(h.records).toHaveLength(1);
  },
);

test("shutdown interrupts a pending first send, stops its session, and rejects new launches", async () => {
  const h = await createLaunchHarness();
  const send = await pausePoint();
  h.setSendGate(Deferred.await(send.release));
  await Effect.runPromise(
    Effect.gen(function* () {
      const launch = yield* Effect.forkChild(h.service.launch(requestFor("codex")));
      yield* Deferred.await(h.sendEntered);
      // Shutdown returns only after the worker settled and stopped the session it created.
      yield* h.service.shutdown();
      expect(h.stops).toEqual(["session-1"]);
      const rejected = yield* Effect.result(h.service.launch(requestFor("codex")));
      expect(rejected._tag).toBe("Failure");
      if (rejected._tag === "Failure")
        expect(rejected.failure.message).toContain("does not accept new session launches");
      const result = yield* Fiber.join(launch);
      expect(result).toMatchObject({
        status: "canceled",
        session: { externalSessionId: "session-1" },
      });
      expect(result.acceptedMessage).toBeUndefined();
      expect(result.unsentInstruction).toBeUndefined();
    }).pipe(Effect.ensuring(send.open)),
  );
  expect(h.starts).toEqual(["session-1"]);
  expect(h.stops).toEqual(["session-1"]);
});

test("a task start completion failure after save publishes the saved record and stops the session", async () => {
  const h = await createLaunchHarness("codex", {
    completion: Effect.fail(failure("Task transition failed")),
  });
  const result = await Effect.runPromise(h.service.launch(requestFor("codex")));
  expect(result).toMatchObject({
    status: "failed",
    session: { externalSessionId: "session-1" },
    failure: { message: "Task transition failed" },
  });
  expect(result.unsentInstruction).toEqual([{ kind: "text", text: "\n  first instruction\n" }]);
  expect(h.publications).toEqual(["agent-session-create"]);
  expect(h.records.map((record) => record.externalSessionId)).toEqual(["session-1"]);
  expect(h.stops).toEqual(["session-1"]);
  expect(h.sends).toEqual([]);
  expect(h.getTask().status).toBe("ready_for_dev");
});

test.each(runtimeKinds)(
  "sends the complete typed task draft after its caller leaves: %s",
  async (runtimeKind) => {
    const h = await createLaunchHarness(runtimeKind);
    const store = await pausePoint();
    h.setStoreGate(Deferred.await(store.release));
    const parts: AgentSessionControlSendInput["parts"] = [
      { kind: "text", text: "Review this " },
      {
        kind: "file_reference",
        file: { id: "file", path: "src/main.ts", name: "main.ts", kind: "code" },
      },
      {
        kind: "attachment",
        attachment: {
          id: "image",
          name: "screen.png",
          path: "/staged/screen.png",
          kind: "image",
          mime: "image/png",
        },
      },
    ];
    const ref = { ...createdRef, runtimeKind };
    await Effect.runPromise(
      Effect.gen(function* () {
        const caller = yield* Effect.forkChild(
          h.service.launch({ ...requestFor(runtimeKind), instruction: { kind: "message", parts } }),
        );
        while (h.starts.length === 0) yield* Effect.yieldNow;
        yield* Fiber.interrupt(caller);
        yield* store.open;
        // The hold ends when the detached launch settles.
        while ((yield* h.runtime.read(ref)).type !== "live") yield* Effect.yieldNow;
        while (true) {
          const state = yield* h.runtime.read(ref);
          if (state.type === "live" && state.session.activity === "waiting_for_question") break;
          yield* Effect.yieldNow;
        }
      }).pipe(Effect.ensuring(store.open)),
    );
    expect(h.starts).toHaveLength(1);
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]?.parts).toEqual(parts);
    expect(h.records.map((record) => record.externalSessionId)).toEqual(["session-1"]);
  },
);

test("a publication failure after ownership save returns the saved session and typed draft without a send", async () => {
  const h = await createLaunchHarness();
  h.setPublishFailure();
  const parts: AgentSessionControlSendInput["parts"] = [
    { kind: "text", text: "  Review this " },
    {
      kind: "file_reference",
      file: { id: "file", path: "src/main.ts", name: "main.ts", kind: "code" },
    },
    {
      kind: "attachment",
      attachment: {
        id: "image",
        name: "screen.png",
        path: "/staged/screen.png",
        kind: "image",
        mime: "image/png",
      },
    },
  ];
  const result = await Effect.runPromise(
    launchTracked(
      h,
      {
        ...requestFor("codex"),
        startup: { startupAttemptId: "attempt", operationId: "operation" },
        instruction: { kind: "message", parts },
      },
      { finalize: () => Effect.die(new Error("A failed launch must not prepare again")) },
    ),
  );
  expect(result).toMatchObject({
    status: "failed",
    session: { externalSessionId: "session-1" },
    failure: { message: "Ownership publication failed" },
    startupProgress: {
      phase: "failed",
      ownership: {
        state: "saved",
        target: { kind: "task", record: { externalSessionId: "session-1" } },
      },
    },
  });
  expect(result.startupProgress?.prepared).toBeUndefined();
  expect(result.unsentInstruction).toEqual(parts);
  expect(h.records).toHaveLength(1);
  expect(h.stops).toHaveLength(0);
  expect(h.sends).toHaveLength(0);
  expect(h.removedWorktrees).toEqual([]);
});

test("the launch hold shows a running session until the launch settles", async () => {
  const h = await createLaunchHarness();
  const send = await pausePoint();
  h.setSendGate(Deferred.await(send.release));
  await Effect.runPromise(
    Effect.gen(function* () {
      const launch = yield* Effect.forkChild(h.service.launch(requestFor("codex")));
      yield* Deferred.await(h.sendEntered);
      const held = yield* h.runtime.read(createdRef);
      expect(held.type === "live" && held.session.activity).toBe("running");
      yield* send.open;
      expect((yield* Fiber.join(launch)).status).toBe("completed");
      const settled = yield* h.runtime.read(createdRef);
      expect(settled.type === "live" && settled.session.activity).toBe("waiting_for_question");
    }).pipe(Effect.ensuring(send.open)),
  );
});

test("an ownership save failure stops the native session before the first send", async () => {
  const h = await createLaunchHarness();
  h.setSaveFailure();
  const result = await Effect.runPromise(h.service.launch(requestFor("codex")));
  expect(result).toMatchObject({
    status: "failed",
    failure: { message: "Ownership save failed" },
  });
  expect(result.session).toBeUndefined();
  expect(result.unsentInstruction).toBeUndefined();
  expect(h.records).toHaveLength(0);
  expect(h.sends).toHaveLength(0);
  expect(h.stops).toEqual(["session-1"]);
});

test("shutdown during a failed ownership save stops the native session once", async () => {
  const h = await createLaunchHarness();
  h.setSaveFailure();
  const store = await pausePoint();
  h.setStoreGate(store.pause);
  await Effect.runPromise(
    Effect.gen(function* () {
      const launch = yield* Effect.forkChild(h.service.launch(requestFor("codex")));
      yield* Deferred.await(store.entered);
      // The ownership save cannot be interrupted, so shutdown waits for it.
      const shutdown = yield* Effect.forkChild(h.service.shutdown());
      yield* yieldToFibers;
      expect(shutdown.pollUnsafe()).toBeUndefined();
      yield* store.open;
      yield* Fiber.join(shutdown);
      const result = yield* Fiber.join(launch);
      expect(result.status).toBe("canceled");
      expect(result.session).toBeUndefined();
    }).pipe(Effect.ensuring(store.open)),
  );
  expect(h.stops).toEqual(["session-1"]);
  expect(h.sends).toHaveLength(0);
  expect(h.records).toHaveLength(0);
});

test("Goal mode sends the goal instead of the kickoff", async () => {
  const h = await createLaunchHarness("codex");
  const result = await Effect.runPromise(
    h.service.launch({
      ...requestFor("codex"),
      instruction: { kind: "kickoff" },
      goal: { objective: "Implement task task." },
    }),
  );
  expect(result).toMatchObject({
    status: "completed",
    acceptedMessage: { type: "command_accepted", commandName: "goal" },
  });
  expect(h.sends).toEqual([]);
  expect(h.goalCommands).toMatchObject([
    { externalSessionId: "session-1", command: { kind: "set", objective: "Implement task task." } },
  ]);
});

const goalReuseRequest = (
  sourceSession: Omit<AgentSessionLiveRef, "runnerId" | "workspaceId">,
): WorkflowLaunchRequest => ({
  ...requestFor("codex"),
  policy: {
    kind: "manual",
    actionId: "build_after_qa_rejected",
    decision: { startMode: "reuse", sourceSession },
  },
  instruction: { kind: "kickoff" },
  goal: { objective: "Fix the QA findings." },
});

test("Goal mode refuses to reuse a session during a turn that no goal drives", async () => {
  const h = await createLaunchHarness("codex");
  h.setTaskStatus("in_progress");
  const source = h.addTaskSession("source", { live: true, working: true });
  const result = await Effect.runPromise(h.service.launch(goalReuseRequest(source)));
  expect(result.status).toBe("failed");
  expect(JSON.stringify(result)).toContain(
    "The selected session is working. Wait until the turn ends, or start a new session.",
  );
  expect(h.goalCommands).toEqual([]);
});

test("Goal mode reuses a session whose goal drives the running turn", async () => {
  const h = await createLaunchHarness("codex");
  h.setTaskStatus("in_progress");
  const source = h.addTaskSession("source", { live: true, working: true });
  h.live.get(
    agentSessionRefKey({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace", ...source }),
  )!.goal = {
    objective: "Ship the release.",
    status: "active",
  };
  const result = await Effect.runPromise(h.service.launch(goalReuseRequest(source)));
  expect(result).toMatchObject({ status: "completed", startMode: "reuse" });
  expect(h.goalCommands).toMatchObject([
    { command: { kind: "set", objective: "Fix the QA findings." } },
  ]);
});

test.each([
  {
    name: "a launch action without Goal mode",
    runtimeVersion: "9.9.9",
    request: (): WorkflowLaunchRequest => ({
      ...requestFor("codex"),
      policy: {
        kind: "manual",
        actionId: "build_rebase_conflict_resolution",
        decision: { startMode: "fresh", selectedModel: modelFor("codex") },
      },
      instruction: { kind: "message", parts: [{ kind: "text", text: "Resolve it." }] },
      goal: { objective: "Resolve it." },
    }),
    message: "does not offer Goal mode",
  },
  {
    name: "a runtime version without goals",
    runtimeVersion: "0.150.0",
    request: (): WorkflowLaunchRequest => ({
      ...requestFor("codex"),
      instruction: { kind: "kickoff" },
      goal: { objective: "Implement it." },
    }),
    message: "Goals need Codex 0.166.0 or later.",
  },
  {
    name: "a custom first message",
    runtimeVersion: "9.9.9",
    request: (): WorkflowLaunchRequest => ({
      ...requestFor("codex"),
      goal: { objective: "Implement it." },
    }),
    message: "Goal mode replaces the first message.",
  },
])(
  "Goal mode refuses $name before the session starts",
  async ({ runtimeVersion, request, message }) => {
    const h = await createLaunchHarness("codex", { runtimeVersion });
    const result = await Effect.runPromise(h.service.launch(request()));
    expect(result.status).toBe("failed");
    expect(JSON.stringify(result)).toContain(message);
    expect(h.starts).toEqual([]);
    expect(h.sends).toEqual([]);
  },
);
