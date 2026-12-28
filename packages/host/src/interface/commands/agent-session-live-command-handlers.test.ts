import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { unbatchedPublications } from "../../test-support/live-publication-test-double";
import { unexpectedSessionImport } from "../../test-support/session-import-test-doubles";
import { unexpectedTextGeneration } from "../../test-support/text-generation-test-doubles";
import { unexpectedAgentAssets } from "../../test-support/agent-asset-test-doubles";
import { unexpectedRuntimeQueries } from "../../test-support/runtime-query-test-doubles";
import { AgentSessionLiveRegistration } from "../../ports/agent-session-live-adapter-port";
import { describe, expect, test } from "bun:test";
import type {
  AgentMessageQueueManageInput,
  AgentMessageSubmitInput,
  AgentRepositorySessionStartInput,
  AgentSessionControlSendInput,
  AgentSessionControlStartInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveLoadDiffInput,
  AgentSessionLiveSnapshot,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import { createTestRuntimeAdmissionGate } from "../../test-support/runtime-admission-test-gate";
import { createAgentSessionLiveStateService } from "../../application/agent-sessions/agent-session-live-state-service";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import { createEffectHostCommandRouter } from "../router/host-command-router";
import {
  createAgentSessionLiveCommandHandlers,
  createWorkflowLaunchCommandHandlers,
} from "./agent-session-live-command-handlers";
import { requestFor } from "../../application/agent-sessions/test-support/workflow-launch-harness";
import type { WorkflowLaunchResult, WorkspaceSession } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createInMemoryProcessStartAdmission } from "../../test-support/in-memory-process-start-admission";

const startInput: AgentRepositorySessionStartInput = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
  sessionScope: { kind: "repository", workspaceId: "repo" },
  systemPrompt: "Repository chat",
};

const controlSummary = (
  input: Pick<AgentSessionControlStartInput, "runtimeKind" | "workingDirectory" | "sessionScope">,
  externalSessionId: string,
) => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: input.runtimeKind,
  workingDirectory: input.workingDirectory,
  title: "Build session",
  startedAt: "2026-07-16T10:00:00.000Z",
  status: "idle" as const,
});

const emptyQueue = ({
  runnerId,
  workspaceId,
  runtimeKind,
  workingDirectory,
  externalSessionId,
  sessionScope,
}: AgentMessageSubmitInput | AgentMessageQueueManageInput) => ({
  target: { runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId, sessionScope },
  revision: 1,
  entries: [],
  pause: null,
});

const createHarness = async (
  startWorkflowSession: Parameters<
    typeof createAgentSessionLiveCommandHandlers
  >[0]["startWorkflowSession"] = () => Effect.die(new Error("unexpected workflow session start")),
  sideChats?: Parameters<typeof createAgentSessionLiveCommandHandlers>[0]["sideChats"],
) => {
  const envelopes: AgentSessionLiveEnvelope[] = [];
  const snapshots: AgentSessionLiveSnapshot[] = [];
  const forks: unknown[] = [];
  const resumes: unknown[] = [];
  const sends: AgentSessionControlSendInput[] = [];
  const submits: AgentMessageSubmitInput[] = [];
  const queueActions: AgentMessageQueueManageInput[] = [];
  const goalActions: unknown[] = [];
  const userMessages: unknown[] = [];
  const subagentMessages: unknown[] = [];
  const backgroundTaskStops: unknown[] = [];
  const diffLoads: unknown[] = [];
  const starts: AgentSessionControlStartInput[] = [];
  const adapter: AgentSessionRuntimeAdapterPort = {
    queries: unexpectedRuntimeQueries,
    sessionImport: unexpectedSessionImport,
    textGeneration: unexpectedTextGeneration,
    agentAssets: unexpectedAgentAssets(),
    supportsSessionControl: true,
    sideChatFork: () => Effect.die(new Error("Unexpected side chat fork.")),
    beginGeneratedImageBatch: () => Effect.die(new Error("Unexpected beginGeneratedImageBatch")),
    releaseGeneratedImageBatch: () =>
      Effect.die(new Error("Unexpected releaseGeneratedImageBatch")),
    describeGeneratedImages: () => Effect.die(new Error("Unexpected describeGeneratedImages")),
    resolveGeneratedImageSource: () => Effect.die(new Error("Unexpected generated image read")),
    binding: new AgentSessionLiveRegistration(
      { runtimeId: "runtime-1", runtimeKind: "opencode", runtimeProfileId: "opencode" },
      (mutation) => Effect.map(mutation, ({ value }) => value),
    ),
    listSnapshots: () => Effect.succeed(snapshots),
    readSnapshot: (ref) => {
      const session = snapshots.find(
        (snapshot) => snapshot.ref.externalSessionId === ref.externalSessionId,
      );
      return Effect.succeed(
        session ? { type: "live" as const, session } : { type: "missing" as const, ref },
      );
    },
    loadContext: () => Effect.succeed(null),
    loadSessionDiff: (input) =>
      Effect.sync(() => {
        diffLoads.push(input);
        return [
          {
            file: "src/app.ts",
            type: "modified",
            additions: 1,
            deletions: 1,
            diff: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n",
          },
        ];
      }),
    resolvePendingApproval: () => Effect.die(new Error("unexpected pending approval resolution")),
    replyApproval: () => Effect.void,
    replyQuestion: () => Effect.void,
    releaseRuntime: () => Effect.succeed(snapshots.map(({ ref }) => ref)),
    startSession: (input) =>
      Effect.sync(() => {
        starts.push(input);
        const snapshot: AgentSessionLiveSnapshot = {
          ref: {
            runnerId: input.runnerId,
            workspaceId: input.workspaceId,
            runtimeKind: input.runtimeKind,
            workingDirectory: input.workingDirectory,
            externalSessionId: "session-1",
          },
          activity: "idle",
          title: "Build session",
          startedAt: "2026-07-16T10:00:00.000Z",
          pendingApprovals: [],
          pendingQuestions: [],
          contextUsage: null,
        };
        snapshots.push(snapshot);
        return controlSummary(input, "session-1");
      }),
    resumeSession: (input) =>
      Effect.sync(() => {
        resumes.push(input);
        return controlSummary(input, input.externalSessionId);
      }),
    continueInterruptedTurn: (input) =>
      Effect.sync(() => controlSummary(input, input.externalSessionId)),
    forkSession: (input) =>
      Effect.sync(() => {
        forks.push(input);
        return controlSummary(input, "fork-1");
      }),
    sendUserMessage: (input) =>
      Effect.sync(() => {
        sends.push(input);
        return {
          type: "user_message" as const,
          externalSessionId: input.externalSessionId,
          timestamp: "2026-07-16T10:02:00.000Z",
          messageId: "message-1",
          message: "Continue",
          parts: [{ kind: "text" as const, text: "Continue" }],
          state: "queued" as const,
        };
      }),
    updateSessionModel: () => Effect.die(new Error("unexpected model update")),
    controlGoal: () => Effect.die(new Error("unexpected goal action")),
    updateSessionTitle: () => Effect.die(new Error("unexpected title update")),
    stopBackgroundTask: (input) =>
      Effect.sync(() => {
        backgroundTaskStops.push(input);
      }),
    stopSession: () => Effect.die(new Error("unexpected stop")),
    releaseSession: () => Effect.die(new Error("unexpected release")),
  };
  const runtimeAdmission = createTestRuntimeAdmissionGate();
  runtimeAdmission.open("opencode");
  const service = createAgentSessionLiveStateService({
    readModelPreferences: (_, id) => Effect.succeed({ name: id }),
    processStartAdmission: createInMemoryProcessStartAdmission(),
    batchPublications: unbatchedPublications,
    adapterRegistry: createLiveSessionAdapterRegistry(),
    runtimeAdmission,
    faultLog: () => Effect.void,
    publish: (envelope) => envelopes.push(envelope),
  });
  await Effect.runPromise(service.registerRuntimeAdapter(adapter));
  return {
    envelopes,
    diffLoads,
    forks,
    resumes,
    router: createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createAgentSessionLiveCommandHandlers(
        {
          ...service,
          sideChats,
          subagents: {
            list: () => Effect.die(new Error("unexpected subagent list")),
            stop: () => Effect.die(new Error("unexpected subagent stop")),
            resend: () => Effect.die(new Error("unexpected result resend")),
            acceptUserMessage: (ref) => subagentMessages.push(ref),
          },
          forkWorkflowSession: () => Effect.die(new Error("unexpected workflow fork")),
          startWorkflowSession,
          applyGoalAction: (input) =>
            Effect.sync(() => {
              goalActions.push(input);
            }),
        },
        {
          submit: (input) =>
            Effect.sync(() => {
              submits.push(input);
              return { kind: "queued" as const, queue: emptyQueue(input) };
            }),
          manage: (input) =>
            Effect.sync(() => {
              queueActions.push(input);
              return { queue: emptyQueue(input) };
            }),
        },
        { acceptUserMessage: (target) => userMessages.push(target) },
      ),
    }),
    queueActions,
    goalActions,
    userMessages,
    subagentMessages,
    backgroundTaskStops,
    sends,
    starts,
    submits,
  };
};

describe("createAgentSessionLiveCommandHandlers", () => {
  test.each([
    { runtimeId: "native-runtime" },
    { runtimePolicy: { kind: "native" } },
    { model: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" } },
  ])("rejects invalid workflow starts before calling the service: %j", async (invalid) => {
    const inputs: unknown[] = [];
    const { router } = await createHarness((input) => {
      inputs.push(input);
      return Effect.die(new Error("unexpected workflow start"));
    });
    await expect(
      Effect.runPromise(
        invokeHostCommand(router, "agent_session_workflow_start", {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo",
          runtimeKind: "opencode",
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          systemPrompt: "Build the feature",
          model: { providerId: "openai", modelId: "gpt-5" },
          ...invalid,
        }),
      ),
    ).rejects.toThrow();
    expect(inputs).toEqual([]);
  });

  test("routes one strict host-owned workflow start command", async () => {
    const inputs: unknown[] = [];
    const { router } = await createHarness((input) =>
      Effect.sync(() => {
        inputs.push(input);
        return controlSummary(
          {
            runtimeKind: input.runtimeKind,
            workingDirectory: "/repo/worktree",
            sessionScope: input.sessionScope,
          },
          "workflow-1",
        );
      }),
    );

    await expect(
      Effect.runPromise(
        invokeHostCommand(router, "agent_session_workflow_start", {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo",
          runtimeKind: "opencode",
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          systemPrompt: "Build the feature",
          model: { providerId: "openai", modelId: "gpt-5" },
        }),
      ),
    ).resolves.toMatchObject({ externalSessionId: "workflow-1" });
    expect(inputs).toHaveLength(1);
  });

  test("routes live session diff reads to the owning adapter", async () => {
    const { diffLoads, router } = await createHarness();
    await Effect.runPromise(
      invokeHostCommand(router, "agent_session_control_start", { ...startInput }),
    );
    const input: AgentSessionLiveLoadDiffInput = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      runtimeHistoryAnchor: "turn-1",
    };

    await expect(
      Effect.runPromise(invokeHostCommand(router, "agent_session_live_load_diff", input)),
    ).resolves.toEqual([
      expect.objectContaining({ file: "src/app.ts", additions: 1, deletions: 1 }),
    ]);
    expect(diffLoads).toEqual([input]);
  });

  test("parses and routes a normalized session-control command", async () => {
    const { forks, resumes, router, starts } = await createHarness();

    await expect(
      Effect.runPromise(
        invokeHostCommand(router, "agent_session_control_start", { ...startInput }),
      ),
    ).resolves.toMatchObject({ externalSessionId: "session-1", runtimeKind: "opencode" });
    expect(starts).toEqual([startInput]);

    const sessionScope = { kind: "repository", workspaceId: "repo" } as const;
    const resumeInput = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      sessionScope,
      resumeMode: "reattach" as const,
    };
    const forkInput = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
      parentExternalSessionId: "session-1",
      sessionScope,
      systemPrompt: "Fork it",
    };
    await expect(
      Effect.runPromise(invokeHostCommand(router, "agent_session_control_resume", resumeInput)),
    ).resolves.toMatchObject({ externalSessionId: "session-1" });
    await expect(
      Effect.runPromise(invokeHostCommand(router, "agent_session_control_fork", forkInput)),
    ).resolves.toMatchObject({ externalSessionId: "fork-1" });
    expect(resumes).toEqual([resumeInput]);
    expect(forks).toEqual([forkInput]);
  });

  test("rejects workflow scope from the generic start command", async () => {
    const { router, starts } = await createHarness();

    await expect(
      Effect.runPromise(
        router.dispatch("agent_session_control_start", {
          ...startInput,
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        }),
      ),
    ).rejects.toThrow();
    expect(starts).toEqual([]);
  });

  test("routes a goal row action and rejects an unknown action", async () => {
    const { router, goalActions } = await createHarness();
    const target = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "session-1",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
    } as const;

    await Effect.runPromise(
      invokeHostCommand(router, "agent_session_goal_control", { ...target, action: "pause" }),
    );
    await expect(
      Effect.runPromise(
        router.dispatch("agent_session_goal_control", { ...target, action: "set" }),
      ),
    ).rejects.toThrow();

    expect(goalActions).toEqual([{ ...target, action: "pause" }]);
  });

  test("routes a background task stop to the adapter and rejects a missing task", async () => {
    const { router, backgroundTaskStops } = await createHarness();
    const target = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
      externalSessionId: "session-1",
    } as const;

    await Effect.runPromise(
      invokeHostCommand(router, "agent_session_background_task_stop", {
        ...target,
        taskId: "shell-1",
      }),
    );
    await expect(
      Effect.runPromise(router.dispatch("agent_session_background_task_stop", target)),
    ).rejects.toThrow();

    expect(backgroundTaskStops).toEqual([{ ...target, taskId: "shell-1" }]);
  });

  test("rejects native routing fields before invoking an adapter", async () => {
    const { router, starts } = await createHarness();

    await expect(
      Effect.runPromise(
        router.dispatch("agent_session_control_start", {
          ...startInput,
          runtimeId: "native-runtime",
        }),
      ),
    ).rejects.toThrow();
    expect(starts).toEqual([]);
  });

  test("rejects runtime-specific policy before invoking an adapter", async () => {
    const { router, starts } = await createHarness();

    await expect(
      Effect.runPromise(
        router.dispatch("agent_session_control_start", {
          ...startInput,
          runtimePolicy: { kind: "opencode" },
        }),
      ),
    ).rejects.toThrow();
    expect(starts).toEqual([]);
  });

  test("passes attachment intent to the host delivery owner", async () => {
    const { router, submits, userMessages, subagentMessages } = await createHarness();
    const input = {
      submissionId: "submission-1",
      mode: "default" as const,
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      sessionScope: {
        kind: "workflow" as const,
        workspaceId: "repo",
        taskId: "task-1",
        role: "build" as const,
      },
      parts: [
        {
          kind: "attachment" as const,
          attachment: {
            id: "attachment-1",
            path: "brief.pdf",
            name: "brief.pdf",
            kind: "pdf" as const,
            mime: "application/pdf",
          },
        },
      ],
    } satisfies AgentMessageSubmitInput;

    await Effect.runPromise(invokeHostCommand(router, "agent_session_message_submit", input));

    expect(submits).toEqual([input]);
    // A message that the user sends ends the snooze of its conversation.
    expect(userMessages).toEqual([{ session: input }]);
    // A subagent that the user writes to keeps its process.
    expect(subagentMessages).toEqual([input]);
  });

  test("passes edited attachment intent and edit identity to the queue owner", async () => {
    const { router, queueActions } = await createHarness();
    const target = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      sessionScope: { kind: "repository" as const, workspaceId: "repo" },
    };
    const attachment = {
      id: "attachment-1",
      name: "brief.pdf",
      kind: "pdf" as const,
      mime: "application/pdf",
    };

    await Effect.runPromise(
      invokeHostCommand(router, "agent_session_message_queue_manage", {
        ...target,
        action: {
          kind: "save_edit",
          submissionId: "submission-1",
          editId: "edit-1",
          parts: [{ kind: "attachment", attachment: { ...attachment, path: "brief.pdf" } }],
        },
      }),
    );
    await Effect.runPromise(
      invokeHostCommand(router, "agent_session_message_queue_manage", {
        ...target,
        action: { kind: "remove", submissionId: "submission-1" },
      }),
    );

    expect(queueActions).toEqual([
      {
        ...target,
        action: {
          kind: "save_edit",
          submissionId: "submission-1",
          editId: "edit-1",
          parts: [{ kind: "attachment", attachment: { ...attachment, path: "brief.pdf" } }],
        },
      },
      { ...target, action: { kind: "remove", submissionId: "submission-1" } },
    ]);
  });
});

describe("workflow launch snoozes", () => {
  const launched = (startMode: "fresh" | "reuse"): WorkflowLaunchResult => ({
    workspaceId: "workspace",
    status: "completed",
    taskId: "task",
    role: "build",
    startMode,
    session: {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "build-1",
      runtimeKind: "codex",
      workingDirectory: "/repo/worktree",
      startedAt: "2026-06-10T10:00:00.000Z",
      status: "running",
    },
    acceptedMessage: {
      type: "user_message",
      externalSessionId: "build-1",
      timestamp: "2026-06-10T10:01:00.000Z",
      messageId: "message-1",
      message: "Fix the test",
      parts: [{ kind: "text", text: "Fix the test" }],
      state: "queued",
    },
  });

  test.each([
    ["a reused session gets the message, so its snooze ends", "reuse", true],
    ["a new session has no snooze", "fresh", false],
  ] as const)("%s", async (_name, startMode, wakes) => {
    const userMessages: unknown[] = [];
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createWorkflowLaunchCommandHandlers(
        { launch: () => Effect.succeed(launched(startMode)) },
        { acceptUserMessage: (target) => userMessages.push(target) },
      ),
    });
    await Effect.runPromise(
      invokeHostCommand(router, "agent_session_workflow_launch", requestFor("codex")),
    );
    expect(userMessages).toEqual(
      wakes
        ? [
            {
              session: {
                runnerId: TEST_RUNNER_ID,
                workspaceId: "workspace",
                runtimeKind: "codex",
                workingDirectory: "/repo/worktree",
                externalSessionId: "build-1",
              },
            },
          ]
        : [],
    );
  });
});

describe("side chat snoozes", () => {
  const parent = { workspaceId: "repo", kind: "workspace_session" as const, sessionId: "chat-1" };
  const record: WorkspaceSession = {
    id: "side-1",
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    externalSessionId: "side-native",
    roleSnapshot: null,
    executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
    selectedModel: null,
    targetBranch: null,
    manualTitle: null,
    generatedTitle: "Side question",
    archivedAt: null,
    createdAt: 1,
    updatedAt: 1,
  };
  const unexpected = () => Effect.die(new Error("unexpected side chat command"));

  test.each([
    ["a first question ends the snooze of the conversation", true],
    ["an empty side chat leaves the snooze", false],
  ] as const)("%s", async (_name, asks) => {
    const { router, userMessages } = await createHarness(undefined, {
      start: () =>
        Effect.succeed({
          sideChat: {
            id: "side",
            kind: "workspace_session",
            used: asks,
            readOnly: false,
            parent,
            record,
          },
          delivery: null,
        }),
      list: unexpected,
      discard: unexpected,
      updateTitle: unexpected,
    });
    await Effect.runPromise(
      invokeHostCommand(router, "side_chat_start", {
        parent,
        expectedActive: {
          runtimeKind: "codex",
          workingDirectory: "/repo",
          externalSessionId: "native",
        },
        ...(asks && {
          question: { submissionId: "question-1", parts: [{ kind: "text", text: "Why?" }] },
        }),
      }),
    );
    expect(userMessages).toEqual(asks ? [{ chat: parent }] : []);
  });
});
