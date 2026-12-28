import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { describe, expect, test } from "bun:test";
import { passthroughSessionMcpService } from "../../test-support/agent-asset-test-doubles";
import {
  type AgentSessionLiveSnapshot,
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  type RuntimeSessionScope,
} from "@openducktor/contracts";
import { Deferred, Effect, Fiber } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { allowAllGoalCommands } from "../../test-support/service-test-doubles";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { prepareNoRolePolicy } from "../../test-support/workflow-role-policy";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { createAgentSessionCommandService } from "./agent-session-command-service";
import { commandPreparationFixture } from "./test-support/command-preparation-fixture";

const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "fairnest",
  runtimeKind: "codex" as const,
  workingDirectory: "/repo/tree",
  externalSessionId: "designer",
};
const designerScope = {
  kind: "repository" as const,
  workspaceId: "fairnest",
  builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
};
/** The scope that the chat sends. It never has the built-in role of the session. */
const clientScope = { kind: "repository" as const, workspaceId: "fairnest", title: "Designer" };

const setup = (
  rootScope: RuntimeSessionScope = designerScope,
  options: {
    contextRead?: Effect.Effect<void>;
    pauseForStop?: () => Effect.Effect<void, HostOperationError>;
    nativeStop?: () => void;
  } = {},
) => {
  const unexpected = () => Effect.die(new Error("Unexpected runtime or store call"));
  const received: Array<{ operation: string; sessionScope: RuntimeSessionScope | undefined }> = [];
  const snapshot: AgentSessionLiveSnapshot = {
    ref,
    title: "Designer",
    startedAt: "2026-12-01T10:00:00Z",
    activity: "idle",
    pendingApprovals: [],
    pendingQuestions: [],
    contextUsage: null,
  };
  const commands = createAgentSessionCommandService({
    sessionMcp: passthroughSessionMcpService(),
    prepareRolePolicy: prepareNoRolePolicy,
    taskWorkflows: builtinTaskWorkflows,
    taskReader: { getTask: unexpected },
    taskLifecycle: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
    taskSessionStart: { prepare: unexpected, complete: unexpected },
    persistTaskModel: unexpected,
    pauseForStop: options.pauseForStop ?? (() => Effect.void),
    readSessionRootRefs: () => Effect.succeed([{ ...ref, sessionScope: rootScope }]),
    turnPreparation: commandPreparationFixture,
    goalRules: allowAllGoalCommands,
    runtime: {
      controlGoal: (input) =>
        Effect.sync(() => {
          received.push({ operation: "goal", sessionScope: input.sessionScope });
          return { type: "command_accepted" as const, commandName: "goal" };
        }),
      list: () => Effect.succeed([snapshot]),
      read: () => Effect.succeed({ type: "live" as const, session: snapshot }),
      publishOperation: () => Effect.void,
      retainOperation: () => Effect.void,
      startSession: (input) =>
        Effect.sync(() => {
          received.push({ operation: "start", sessionScope: input.sessionScope });
          return { ...ref, startedAt: "2026-12-01T10:00:00Z", status: "idle" as const };
        }),
      forkSession: (input) =>
        Effect.sync(() => {
          received.push({ operation: "fork", sessionScope: input.sessionScope });
          return {
            ...ref,
            externalSessionId: "fork",
            startedAt: "2026-12-01T10:00:00Z",
            status: "idle" as const,
          };
        }),
      resumeSession: (input) =>
        Effect.sync(() => {
          received.push({ operation: "resume", sessionScope: input.sessionScope });
          return { ...ref, startedAt: snapshot.startedAt, status: "idle" as const };
        }),
      continueInterruptedTurn: unexpected,
      releaseSession: () =>
        Effect.sync(() => {
          received.push({ operation: "release", sessionScope: undefined });
        }),
      stopBackgroundTask: unexpected,
      stopSession: () => (options.nativeStop ? Effect.sync(options.nativeStop) : unexpected()),
      sendUserMessage: unexpected,
      loadContext: (input) =>
        Effect.gen(function* () {
          yield* options.contextRead ?? Effect.void;
          received.push({ operation: "context", sessionScope: input.sessionScope });
          return null;
        }),
      loadSessionDiff: unexpected,
      replyQuestion: (input) =>
        Effect.sync(() => {
          received.push({ operation: "question", sessionScope: input.sessionScope });
        }),
      allowDeniedAction: unexpected,
      updateSessionModel: unexpected,
    },
    tasks: {
      agentSessionsList: unexpected,
      agentSessionUpsert: unexpected,
      agentSessionUpdateModel: unexpected,
      applyStartEvent: unexpected,
    },
    repositoryPolicy: {
      run: (_ref, _op, work) => work,
      runSend: (_ref, work) => work,
      prepareForkSource: () =>
        Effect.succeed({
          model: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
          systemPrompt: "Current designer prompt.",
        }),
      prepareDelivery: unexpected,
      prepareSend: Effect.succeed,
      prepareResume: (input) => Effect.succeed({ input, save: () => Effect.void }),
      prepareModelUpdate: unexpected,
      recordAcceptedMessage: unexpected,
      recordAcceptedGoal: unexpected,
      validateRef: () => Effect.void,
    },
  });
  return { commands, received };
};

const run = async <A, E>(
  h: ReturnType<typeof setup>,
  work: (commands: ReturnType<typeof setup>["commands"]) => Effect.Effect<A, E>,
) => {
  try {
    await Effect.runPromise(work(h.commands));
  } finally {
    await Effect.runPromise(h.commands.shutdownOperations());
  }
};

describe("agent session commands take the session scope from the saved root", () => {
  test("Stop reaches the runtime when the durable queue pause fails", async () => {
    let stopped = false;
    const h = setup(designerScope, {
      pauseForStop: () =>
        Effect.fail(
          new HostOperationError({
            operation: "sessionMessageQueue",
            message: "The queue pause could not be saved.",
          }),
        ),
      nativeStop: () => {
        stopped = true;
      },
    });
    await expect(run(h, (commands) => commands.stopSession(ref))).rejects.toThrow(
      "The queue pause could not be saved.",
    );
    expect(stopped).toBe(true);
  });

  test("a background question reply keeps the designer role that the chat does not send", async () => {
    const h = setup();
    await run(h, (commands) =>
      commands.replyQuestion({
        ...ref,
        requestId: "question-1",
        answers: [["Yes"]],
        blocking: false,
        sessionScope: clientScope,
      }),
    );
    expect(h.received).toEqual([
      { operation: "question", sessionScope: { ...designerScope, title: "Designer" } },
    ]);
  });

  test("a question reply cannot claim the designer role for another chat", async () => {
    const h = setup({ kind: "repository", workspaceId: "fairnest" });
    await run(h, (commands) =>
      commands.replyQuestion({
        ...ref,
        requestId: "question-1",
        answers: [["Yes"]],
        blocking: false,
        sessionScope: {
          kind: "repository",
          workspaceId: "fairnest",
          builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
        },
      }),
    );
    expect(h.received).toEqual([
      { operation: "question", sessionScope: { kind: "repository", workspaceId: "fairnest" } },
    ]);
  });

  test("opening a stopped Codex session waits for the context read to finish attaching the thread", async () => {
    const entered = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const h = setup(clientScope, {
      contextRead: Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      ),
    });
    const target = { ...ref, sessionScope: clientScope };
    await run(h, (commands) =>
      Effect.gen(function* () {
        const read = yield* Effect.forkChild(commands.loadContext(target));
        yield* Deferred.await(entered);
        const resume = yield* Effect.forkChild(
          commands.resumeSession({ ...target, resumeMode: "reattach" }),
          { startImmediately: true },
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(read);
        yield* Fiber.join(resume);
      }),
    );
    expect(h.received.map(({ operation }) => operation)).toEqual(["context", "resume"]);
  });

  test("a message waits for the release of its session and can reattach it", async () => {
    const entered = Deferred.makeUnsafe<void>();
    const idle = Deferred.makeUnsafe<void>();
    const h = setup(clientScope);
    const target = { ...ref, sessionScope: clientScope };
    await run(h, (commands) =>
      Effect.gen(function* () {
        const release = yield* Effect.forkChild(
          commands.runForkSourceOperation(
            target,
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(idle)),
              Effect.andThen(commands.releaseSession(ref)),
            ),
          ),
        );
        yield* Deferred.await(entered);
        const message = yield* Effect.forkChild(
          commands.runMessageOperation(
            target,
            commands.resumeSession({ ...target, resumeMode: "reattach" }).pipe(
              Effect.andThen(
                commands.prepareUserMessage({
                  ...target,
                  parts: [{ kind: "text", text: "One more thing" }],
                }),
              ),
            ),
          ),
          { startImmediately: true },
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(idle, undefined);
        yield* Fiber.join(release);
        yield* Fiber.join(message);
      }),
    );
    expect(h.received.map(({ operation }) => operation)).toEqual(["release", "resume"]);
  });

  test("context usage and goal actions send the designer scope", async () => {
    const h = setup();
    await run(h, (commands) =>
      Effect.all([
        commands.loadContext({ ...ref, sessionScope: clientScope }),
        commands.applyGoalAction({ ...ref, sessionScope: clientScope, action: "pause" }),
      ]),
    );
    expect(h.received).toEqual([
      { operation: "context", sessionScope: { ...designerScope, title: "Designer" } },
      { operation: "goal", sessionScope: { ...designerScope, title: "Designer" } },
    ]);
  });

  test("a fork keeps the designer role of its parent", async () => {
    const h = setup();
    await run(h, (commands) =>
      commands.prepareSessionCreation.forkSession({
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        runtimeKind: "codex",
        workingDirectory: ref.workingDirectory,
        parentExternalSessionId: ref.externalSessionId,
        sessionScope: clientScope,
        forkPoint: { messageId: "message-1" },
        model: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
        systemPrompt: "",
      }),
    );
    expect(h.received).toEqual([
      { operation: "fork", sessionScope: { ...designerScope, title: "Designer" } },
    ]);
  });
});
