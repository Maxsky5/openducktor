import {
  type AgentSessionLiveRef,
  type AgentSessionRecord,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createTaskSessionStopService } from "./task-session-stop-service";

type StopServiceDependencies = Parameters<typeof createTaskSessionStopService>[0];

const createRuntimeDefinitionsService = () => ({
  listRuntimeDefinitions(): RuntimeDescriptor[] {
    return Object.values(RUNTIME_DESCRIPTORS_BY_KIND);
  },
});

const createTaskStore = (
  sessionOverrides: Partial<AgentSessionRecord> = {},
  extraAgentSessions: AgentSessionRecord[] = [],
): StopServiceDependencies["taskReader"] => ({
  listAgentSessionsForTasks: () =>
    Effect.succeed([
      {
        taskId: "task-1",
        agentSessions: [
          {
            externalSessionId: "external-session-1",
            role: "build" as const,
            startedAt: "2026-05-10T10:00:00.000Z",
            runtimeKind: "opencode" as const,
            workingDirectory: "/canonical/repo/worktree",
            selectedModel: null,
            runnerId: TEST_RUNNER_ID,
            ...sessionOverrides,
          },
          ...extraAgentSessions,
        ],
      },
    ]),
});

const request = {
  workspaceId: "repo",
  runnerId: TEST_RUNNER_ID,
  taskId: "task-1",
  externalSessionId: "external-session-1",
  runtimeKind: "opencode",
  workingDirectory: "/canonical/repo/worktree",
} as const;

const unexpectedStop = () => Effect.die("Unexpected stop path");
const recordingStopper = (
  calls: AgentSessionLiveRef[],
): StopServiceDependencies["sessionControls"] => ({
  read: (ref) =>
    Effect.succeed({
      type: "live",
      session: {
        ref,
        title: "Build",
        startedAt: "2026-05-10T10:00:00.000Z",
        activity: "running",
        pendingApprovals: [],
        pendingQuestions: [],
        contextUsage: null,
      },
    }),
  stopSession: (ref) =>
    Effect.sync(() => {
      calls.push(ref);
    }),
  withDescendants: unexpectedStop,
  pauseForStop: unexpectedStop,
  stopDetached: unexpectedStop,
});

describe("createTaskSessionStopService agentSessionStop", () => {
  test("uses live controls for an attached session", async () => {
    const calls: AgentSessionLiveRef[] = [];
    const service = createTaskSessionStopService({
      runtimeDefinitionsService: createRuntimeDefinitionsService(),
      sessionControls: recordingStopper(calls),
      taskReader: createTaskStore(),
    });
    await expect(Effect.runPromise(service.agentSessionStop(request))).resolves.toEqual({
      ok: true,
    });
    expect(calls).toEqual([
      {
        workspaceId: "repo",
        runnerId: TEST_RUNNER_ID,
        runtimeKind: "opencode",
        runtimeProfileId: "opencode",
        externalSessionId: "external-session-1",
        workingDirectory: "/canonical/repo/worktree",
      },
    ]);
  });

  test("stops the exact persisted session when external ids collide", async () => {
    const calls: AgentSessionLiveRef[] = [];
    const service = createTaskSessionStopService({
      runtimeDefinitionsService: createRuntimeDefinitionsService(),
      sessionControls: recordingStopper(calls),
      taskReader: createTaskStore(
        {
          externalSessionId: "shared-session",
          runtimeKind: "opencode",
          workingDirectory: "/canonical/repo/old-worktree",
        },
        [
          {
            externalSessionId: "shared-session",
            role: "build",
            startedAt: "2026-05-10T11:00:00.000Z",
            runtimeKind: "opencode",
            workingDirectory: "/canonical/repo/target-worktree",
            selectedModel: null,
            runnerId: TEST_RUNNER_ID,
          },
        ],
      ),
    });

    await expect(
      Effect.runPromise(
        service.agentSessionStop({
          ...request,
          externalSessionId: "shared-session",
          workingDirectory: "/canonical/repo/target-worktree",
        }),
      ),
    ).resolves.toEqual({ ok: true });

    expect(calls).toEqual([
      {
        workspaceId: "repo",
        runnerId: TEST_RUNNER_ID,
        runtimeKind: "opencode",
        runtimeProfileId: "opencode",
        externalSessionId: "shared-session",
        workingDirectory: "/canonical/repo/target-worktree",
      },
    ]);
  });

  test("rejects agent session stop when persisted session identity mismatches the request", async () => {
    const calls: AgentSessionLiveRef[] = [];
    const service = createTaskSessionStopService({
      runtimeDefinitionsService: createRuntimeDefinitionsService(),
      sessionControls: recordingStopper(calls),
      taskReader: createTaskStore(),
    });
    await expect(
      Effect.runPromise(service.agentSessionStop({ ...request, runtimeKind: "codex" })),
    ).rejects.toThrow("Agent session external-session-1 (codex, /canonical/repo/worktree)");
    expect(calls).toEqual([]);
  });

  test.each(["success", "failure"])(
    "stops descendants and pauses delivery before a detached runtime stop (%s)",
    async (result) => {
      const calls: string[] = [];
      const service = createTaskSessionStopService({
        runtimeDefinitionsService: createRuntimeDefinitionsService(),
        taskReader: createTaskStore({ runtimeProfileId: "team" }),
        sessionControls: {
          read: (ref) => Effect.succeed({ type: "missing", ref }),
          stopSession: unexpectedStop,
          withDescendants: (ref, stop) =>
            stop((target) =>
              Effect.sync(() => {
                expect(target).toEqual(ref);
                calls.push("descendants");
              }),
            ),
          pauseForStop: () =>
            Effect.sync(() => {
              calls.push("pause");
            }),
          stopDetached: (target) =>
            Effect.gen(function* () {
              calls.push("runtime");
              expect(target).toEqual({
                runtimeKind: request.runtimeKind,
                runtimeProfileId: "team",
                externalSessionId: request.externalSessionId,
                workingDirectory: request.workingDirectory,
              });
              if (result === "failure")
                return yield* new HostOperationError({
                  operation: "registry.stopSession",
                  message: "runtime stop failed",
                });
            }),
        },
      });
      const stopped = Effect.runPromise(service.agentSessionStop(request));
      if (result === "failure") await expect(stopped).rejects.toThrow("runtime stop failed");
      else await expect(stopped).resolves.toEqual({ ok: true });
      expect(calls).toEqual(["descendants", "pause", "runtime"]);
    },
  );
});
