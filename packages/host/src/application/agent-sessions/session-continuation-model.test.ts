import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import { passthroughSessionMcpService } from "../../test-support/agent-asset-test-doubles";
import { prepareNoRolePolicy } from "../../test-support/workflow-role-policy";
import { allowAllGoalCommands } from "../../test-support/service-test-doubles";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  agentModelCatalogSchema,
  agentSessionResumeIntentSchema,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type AgentSessionLiveSnapshot,
  type AgentSessionModelSelection,
} from "@openducktor/contracts";
import type { AgentSessionControlContinueInterruptedTurnInput } from "../../ports/agent-session-live-adapter-port";
import { task } from "../tasks/test-support/task-workflow-harness";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { createAgentSessionCommandService } from "./agent-session-command-service";
import { createSessionTurnPreparation } from "./session-turn-preparation";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";

const root = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex" as const,
  workingDirectory: "/repo/tree",
  externalSessionId: "root",
  sessionScope: {
    kind: "workflow" as const,
    workspaceId: "repo",
    taskId: "task-1",
    role: "build" as const,
  },
};
const selection = (modelId: string): AgentSessionModelSelection => ({
  runtimeKind: "codex",
  providerId: "openai",
  modelId,
});
const setup = (
  evidence:
    | "available"
    | "missing snapshot"
    | "missing model"
    | "removed model"
    | "delegated" = "available",
) => {
  const unexpected = () => Effect.die(new Error("Unexpected native or stored change"));
  const continuations: AgentSessionControlContinueInterruptedTurnInput[] = [];
  const snapshots = ["root", "child"].map((id): AgentSessionLiveSnapshot => {
    const snapshot: AgentSessionLiveSnapshot = {
      ref: { ...root, externalSessionId: id },
      title: id,
      startedAt: "2026-10-14T10:00:00Z",
      activity: "idle",
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    };
    if (id === "child") snapshot.parentExternalSessionId = "root";
    if (id !== "child" || evidence !== "missing model")
      snapshot.model = { providerId: "openai", modelId: `${id}-model` };
    return snapshot;
  });
  const taskReader = { getTask: () => Effect.succeed(task({ status: "in_progress" })) };
  const profiles: Array<string | undefined> = [];
  const commands = createAgentSessionCommandService({
    sessionMcp: passthroughSessionMcpService(),
    prepareRolePolicy: prepareNoRolePolicy,
    taskWorkflows: builtinTaskWorkflows,
    taskReader,
    taskLifecycle: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
    taskSessionStart: { prepare: unexpected, complete: unexpected },
    persistTaskModel: unexpected,
    pauseForStop: () => Effect.void,
    readSessionRootRefs: () =>
      Effect.succeed([
        {
          ...root,
          runtimeProfileId: "work",
          sessionScope: {
            ...root.sessionScope,
            ...(evidence === "delegated" && {
              subagent: {
                subagentId: "review",
                binding: {
                  native: [{ kind: "claude" as const, policy: {} }],
                  rolePolicy: { readOnly: true, tools: [] },
                  mcpTools: [],
                },
              },
            }),
          },
        },
      ]),
    turnPreparation: createSessionTurnPreparation({
      supportsSubagents: Effect.succeed(true),
      taskWorkflows: builtinTaskWorkflows,
      taskReader,
      settingsConfig: { readGlobalConfig: () => Effect.succeed(createDefaultGlobalConfig()) },
      settings: savedRepoSettingsReads(repoConfigFixture({ workspaceName: "Workspace" })),
      queries: {
        loadRuntimeCatalog: (input) => {
          profiles.push(input.runtimeProfileId);
          return Effect.succeed({
            models: {
              status: "available" as const,
              catalog: agentModelCatalogSchema.parse({
                runtime: RUNTIME_DESCRIPTORS_BY_KIND.codex,
                models: [
                  "root-model",
                  ...(evidence === "removed model" ? [] : ["child-model"]),
                ].map((modelId) => ({
                  id: `openai/${modelId}`,
                  providerId: "openai",
                  providerName: "OpenAI",
                  modelId,
                  modelName: modelId,
                  variants: [],
                })),
                defaultModelsByProvider: { openai: "root-model" },
                profiles: [],
              }),
            },
          });
        },
      },
    }),
    goalRules: allowAllGoalCommands,
    runtime: {
      controlGoal: () => Effect.die(new Error("unexpected goal action")),
      list: () => Effect.succeed(snapshots),
      read: (ref) =>
        Effect.succeed(
          ref.externalSessionId === "child" && evidence === "missing snapshot"
            ? { type: "missing" as const, ref }
            : {
                type: "live" as const,
                session: snapshots.find((s) => s.ref.externalSessionId === ref.externalSessionId)!,
              },
        ),
      publishOperation: () => Effect.void,
      retainOperation: () => Effect.void,
      startSession: unexpected,
      forkSession: unexpected,
      resumeSession: unexpected,
      continueInterruptedTurn: (input) =>
        Effect.sync(() => {
          continuations.push(input);
          return {
            ...root,
            externalSessionId: input.externalSessionId,
            startedAt: "2026-10-14T10:00:00Z",
            status: "running" as const,
          };
        }),
      releaseSession: unexpected,
      stopBackgroundTask: unexpected,
      stopSession: unexpected,
      sendUserMessage: unexpected,
      loadContext: unexpected,
      loadSessionDiff: unexpected,
      replyQuestion: unexpected,
      allowDeniedAction: unexpected,
      updateSessionModel: unexpected,
    },
    tasks: {
      agentSessionsList: () =>
        Effect.succeed([
          {
            runnerId: TEST_RUNNER_ID,
            externalSessionId: "root",
            runtimeKind: "codex",
            workingDirectory: "/repo/tree",
            role: "build",
            runtimeProfileId: "work",
            selectedModel: selection("root-model"),
            startedAt: "2026-10-14T10:00:00Z",
          },
        ]),
      agentSessionUpsert: unexpected,
      agentSessionUpdateModel: unexpected,
      applyStartEvent: unexpected,
    },
    repositoryPolicy: {
      run: (_ref, _op, work) => work,
      runSend: (_ref, work) => work,
      prepareForkSource: () => Effect.die(new Error("unexpected fork source read")),
      prepareDelivery: unexpected,
      prepareSend: unexpected,
      prepareResume: unexpected,
      prepareModelUpdate: unexpected,
      recordAcceptedMessage: unexpected,
      recordAcceptedGoal: unexpected,
      validateRef: unexpected,
    },
  });
  return { commands, continuations, profiles };
};

describe("host continuation model ownership", () => {
  test.each(["root", "child"])(
    "continues %s with its authoritative model without changing a saved choice",
    async (externalSessionId) => {
      const h = setup();
      try {
        const result = await Effect.runPromise(
          h.commands.resumeSession(
            agentSessionResumeIntentSchema.parse({
              ...root,
              externalSessionId,
              resumeMode: "continue_interrupted_turn",
            }),
          ),
        );
        expect(result.externalSessionId).toBe(externalSessionId);
        expect(h.continuations).toHaveLength(1);
        expect(h.profiles).toEqual(["work"]);
        expect(h.continuations[0]?.runtimeProfileId).toBe("work");
        expect(h.continuations[0]).toMatchObject({
          externalSessionId,
          model: selection(`${externalSessionId}-model`),
        });
      } finally {
        await Effect.runPromise(h.commands.shutdownOperations());
      }
    },
  );

  test("a change with no profile ID still reads the saved profile's catalog", async () => {
    const h = setup();
    try {
      await expect(
        Effect.runPromise(
          h.commands.updateSessionModel({
            ...root,
            model: { providerId: "openai", modelId: "absent" },
          }),
        ),
      ).rejects.toThrow();
      expect(h.profiles).toEqual(["work"]);
    } finally {
      await Effect.runPromise(h.commands.shutdownOperations());
    }
  });

  test("a delegated model change cannot select a native agent preset", async () => {
    const h = setup("delegated");
    try {
      await expect(
        Effect.runPromise(
          h.commands.updateSessionModel({
            ...root,
            model: { providerId: "openai", modelId: "root-model", profileId: "edit" },
          }),
        ),
      ).rejects.toThrow("native agent preset");
      expect(h.profiles).toEqual([]);
    } finally {
      await Effect.runPromise(h.commands.shutdownOperations());
    }
  });

  test.each(["missing snapshot", "missing model", "removed model"] as const)(
    "rejects child continuation with %s before native work",
    async (evidence) => {
      const h = setup(evidence);
      try {
        const result = await Effect.runPromise(
          Effect.result(
            h.commands.resumeSession(
              agentSessionResumeIntentSchema.parse({
                ...root,
                externalSessionId: "child",
                resumeMode: "continue_interrupted_turn",
              }),
            ),
          ),
        );
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { message: expect.stringMatching(/model/i) },
        });
        expect(h.continuations).toEqual([]);
      } finally {
        await Effect.runPromise(h.commands.shutdownOperations());
      }
    },
  );
});
