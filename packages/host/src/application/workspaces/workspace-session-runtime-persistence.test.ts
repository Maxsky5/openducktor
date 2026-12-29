import { createMachinePathsTestDouble } from "../../test-support/worktree-bases";
import {
  mergeActionSettingsConfig,
  unconfiguredGitProviderResolver,
} from "../../test-support/pull-request-sync-test-doubles";
import { workspaceLaunchModels } from "./test-support/workspace-launch-models";
import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import { createTestRunnerPorts } from "../../test-support/test-runner-ports";
import { passthroughSessionMcpService } from "../../test-support/agent-asset-test-doubles";
import { createTaskStoreTestDouble } from "../../test-support/task-store-test-double";
import { createDefaultGlobalConfig } from "../../config/global-config";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  WorkspaceSession,
} from "@openducktor/contracts";
import { formatModelMention, workspaceSessionStartResultSchema } from "@openducktor/contracts";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, hostInvokeFailureSchema } from "@openducktor/contracts";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE } from "@openducktor/workflows";
import { OpenCodeOperationError } from "@openducktor/adapters-opencode-sdk";
import { Deferred, Effect } from "effect";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import {
  createClaudeSessionMetadataTestDouble,
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createWorktreeFilePortTestDouble,
} from "../../test-support/service-test-doubles";
import {
  createPersistenceHarness,
  waitFor,
} from "./test-support/workspace-session-runtime-persistence-harness";
import { createWorkspaceSessionService } from "./workspace-session-service";
import { HostOperationError, toHostOperationError } from "../../effect/host-errors";
import { hostInvokeFailureFromError } from "../../interface/router/host-invoke-failure";
import { createNodeSessionStartupTracker } from "../../composition/node/server/node-session-startup-progress";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { createWorkspaceSessionCommandHandlers } from "../../interface/commands/workspace-session-command-handlers";
import {
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../../interface/router/host-command-router";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

describe("Workspace Session persistence through the shared command module", () => {
  let database: SqliteTaskStoreTestHarness;
  beforeEach(async () => {
    database = await createSqliteTaskStoreHarness();
  });
  afterEach(async () => {
    await database.cleanup();
  });

  const setup = () => createPersistenceHarness(database);

  test.each(["publication", "preparation"] as const)(
    "repairs the bound workspace session after startup %s fails",
    async (failureStage) => {
      const h = await createPersistenceHarness(database, "opencode", true);
      let fail = true;
      const config = repoConfigFixture({
        workspaceId: "fairnest",
        workspaceName: "Fairnest",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: database.repoPath } }],
      });
      const failure = () =>
        new HostOperationError({
          operation: `test.${failureStage}`,
          message: `Startup ${failureStage} failed`,
        });
      const router = toPromiseHostCommandRouter(
        createEffectHostCommandRouter({
          runnerId: TEST_RUNNER_ID,
          handlers: createWorkspaceSessionCommandHandlers(h.workspaceService(), () =>
            fail && failureStage === "publication" ? Effect.fail(failure()) : Effect.void,
          ),
          trackCommand: createNodeSessionStartupTracker({
            hostInstanceId: "host",
            eventBus: undefined,
            taskWorkflows: builtinTaskWorkflows,
            taskReader: createTaskStoreTestDouble({}),
            settings: {
              getLocalRepoConfig: () => Effect.succeed(config),
              getLocalRepoConfigByRepoPath: () => Effect.succeed(config),
            },
            finalize: (ref, expectedRuntimeId) =>
              fail && failureStage === "preparation"
                ? Effect.fail(failure())
                : h.live.finalizeStartupPreparation(ref, expectedRuntimeId),
            runtime: {
              probeSessionStatus: () => Effect.succeed({ supported: true, hasLiveSession: false }),
            },
          }),
        }),
      );
      try {
        await expect(
          invokeHostCommand(router, "workspace_session_start", {
            workspaceId: h.storeRef.workspaceId,
            sessionId: h.storeRef.sessionId,
            startup: { startupAttemptId: "attempt", operationId: "initial" },
          }),
        ).rejects.toThrow(`Startup ${failureStage} failed`);
        expect((await h.get()).externalSessionId).toBe(h.ref.externalSessionId);
        fail = false;
        const repaired = workspaceSessionStartResultSchema.parse(
          await invokeHostCommand(router, "workspace_session_start", {
            workspaceId: h.storeRef.workspaceId,
            sessionId: h.storeRef.sessionId,
            startup: { startupAttemptId: "attempt", operationId: "repair" },
          }),
        );
        expect(repaired.runtimeSession).toMatchObject({
          externalSessionId: h.ref.externalSessionId,
          runtimeKind: h.ref.runtimeKind,
          workingDirectory: h.ref.workingDirectory,
        });
        expect(repaired.startupProgress).toMatchObject({
          phase: "completed",
          prepared: { ref: h.ref, runtimeId: "runtime" },
          ownership: {
            state: "saved",
            target: {
              kind: "workspace",
              record: { id: h.storeRef.sessionId, externalSessionId: h.ref.externalSessionId },
            },
          },
        });
        expect(h.starts).toHaveLength(1);
        expect(h.inputs).toEqual([
          expect.objectContaining({
            resumeMode: "reattach",
            externalSessionId: h.ref.externalSessionId,
          }),
        ]);
        expect(
          await Effect.runPromise(h.store.listActive({ workspaceId: "fairnest" })),
        ).toHaveLength(1);
      } finally {
        await Effect.runPromise(h.live.shutdownOperations());
        await Effect.runPromise(h.persistence.shutdown());
      }
    },
  );

  test("saves the native model choice when reopening a saved workspace chat", async () => {
    const nativeModel = {
      runtimeKind: "codex" as const,
      runtimeProfileId: "codex",
      providerId: "codex",
      modelId: "gpt-6",
      variant: "low",
      speed: "priority",
    };
    const h = await createPersistenceHarness(database, "codex", false, (ref) => ({
      resumeSession: () =>
        Effect.succeed({
          ...ref,
          startedAt: "2026-09-07T10:00:00Z",
          status: "idle" as const,
          model: nativeModel,
        }),
    }));
    try {
      const opened = await Effect.runPromise(h.workspaceService().start(h.storeRef));
      expect((await h.get()).selectedModel).toEqual(nativeModel);
      expect(opened.session.selectedModel).toEqual(nativeModel);
      expect(h.updates.at(-1)?.session.selectedModel).toEqual(nativeModel);
      expect(h.models).toEqual([]);
    } finally {
      await Effect.runPromise(h.live.shutdownOperations());
      await Effect.runPromise(h.persistence.shutdown());
    }
  });

  test("preserves a named runtime profile when resuming and updating model without model.runtimeProfileId", async () => {
    const h = await createPersistenceHarness(
      database,
      "opencode",
      false,
      (ref) => ({
        resumeSession: () =>
          Effect.succeed({
            ...ref,
            startedAt: "2026-09-07T10:00:00Z",
            status: "idle" as const,
            model: {
              runtimeKind: "opencode",
              providerId: "opencode-go",
              modelId: "deepseek-v4.1-flash",
              variant: "high",
              profileId: "build",
            },
          }),
      }),
      undefined,
      "opencode:fast",
    );
    try {
      const opened = await Effect.runPromise(h.workspaceService().start(h.storeRef));
      expect(opened.session.runtimeProfileId).toBe("opencode:fast");
      expect(opened.session.selectedModel).toMatchObject({
        runtimeKind: "opencode",
        runtimeProfileId: "opencode:fast",
        modelId: "deepseek-v4.1-flash",
        variant: "high",
      });

      await Effect.runPromise(
        h.live.updateSessionModel({
          ...h.ref,
          sessionScope: { kind: "repository", workspaceId: "fairnest" },
          model: { providerId: "opencode-go", modelId: "glm-5", variant: "medium" },
        }),
      );
      const updated = await h.get();
      expect(updated.runtimeProfileId).toBe("opencode:fast");
      expect(updated.selectedModel).toMatchObject({
        runtimeKind: "opencode",
        runtimeProfileId: "opencode:fast",
        modelId: "glm-5",
        variant: "medium",
        profileId: "build",
      });
    } finally {
      await Effect.runPromise(h.live.shutdownOperations());
      await Effect.runPromise(h.persistence.shutdown());
    }
  });

  test.each(["opencode", "claude", "codex"] as const)(
    "opens a saved %s workspace chat through the shared command policy",
    async (runtimeKind) => {
      const h = await createPersistenceHarness(database, runtimeKind);
      try {
        const opened = await Effect.runPromise(
          h.workspaceService().start(h.storeRef).pipe(Effect.timeout("1 second")),
        );
        expect(opened.runtimeSession).toMatchObject({
          runtimeKind,
          externalSessionId: h.ref.externalSessionId,
          workingDirectory: h.ref.workingDirectory,
        });
        expect(h.inputs).toHaveLength(1);
        expect(h.inputs[0]).toMatchObject({
          externalSessionId: h.ref.externalSessionId,
          model: h.record.selectedModel,
          systemPrompt: "Original instructions.",
        });
      } finally {
        await Effect.runPromise(h.live.shutdownOperations());
        await Effect.runPromise(h.persistence.shutdown());
      }
    },
  );

  test("uses the stored Role and Model on resume without adding settings to Send", async () => {
    const h = await setup();
    const scope = { kind: "repository", workspaceId: "fairnest" } as const;
    await Effect.runPromise(
      h.live.resumeSession({
        resumeMode: "reattach",
        ...h.ref,
        sessionScope: scope,
      }),
    );
    // Send keeps the role context, but leaves settings in the prepared session.
    await Effect.runPromise(
      h.live
        .prepareUserMessage({
          ...h.ref,
          sessionScope: scope,
          systemPrompt: "Client override",
          parts: [{ kind: "text", text: "Prompt" }],
        })
        .pipe(
          Effect.flatMap((content) => h.live.sendUserMessage({ ...content, delivery: "new_turn" })),
        ),
    );
    expect(h.inputs).toHaveLength(2);
    // Resume and every send carry the role prompt.
    expect(h.inputs[0]).toMatchObject({
      systemPrompt: "Original instructions.",
      model: h.record.selectedModel,
    });
    expect(h.inputs[1]).toMatchObject({ systemPrompt: "Original instructions." });
    expect(h.inputs[1]).not.toHaveProperty("model");
    const saved = await h.get();
    expect(saved.generatedTitle).toBe("First accepted prompt");
    expect(saved.updatedAt).toBe(Date.parse("2026-09-07T10:00:00Z"));
    expect(h.updates.at(-1)).toEqual({ workspaceId: "fairnest", session: saved });
  });

  test("a workspace turn routes exact model mentions without editing the message or switching the parent", async () => {
    const h = await setup();
    const luna = {
      modelId: "gpt-6-luna",
      runtimeKind: "codex",
      runtimeProfileId: "codex",
      providerId: "codex",
    } as const;
    const openCode = {
      ...luna,
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      providerId: "openai",
    } as const;
    const text = `Please ask ${formatModelMention(luna)} and ${formatModelMention(openCode)} for one poem each`;
    await h.send(text);
    expect(h.inputs[0]).toMatchObject({
      systemPrompt: expect.stringMatching(/^Original instructions\.[\s\S]*odt_start_subagent/),
      parts: [{ kind: "text", text }],
    });
    expect(h.inputs[0]).not.toHaveProperty("model");
    await h.send("Tell me more about model:{invalid}.");
    expect(h.inputs[1]).toMatchObject({ systemPrompt: "Original instructions." });
  });

  test("applies the stored Workspace Session title on resume and send", async () => {
    const h = await setup();
    await Effect.runPromise(h.store.rename({ ...h.storeRef, manualTitle: "Renamed session" }));
    await Effect.runPromise(
      h.live.resumeSession({
        resumeMode: "reattach",
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
      }),
    );
    await h.send("Continue");
    expect(h.inputs).toHaveLength(2);
    for (const input of h.inputs) {
      expect(input.sessionScope).toEqual({
        kind: "repository",
        workspaceId: "fairnest",
        title: "Renamed session",
      });
    }
  });

  test("leaves the runtime session title unchanged when the Workspace Session has no title", async () => {
    const h = await setup();
    await Effect.runPromise(
      h.live.resumeSession({
        resumeMode: "reattach",
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
      }),
    );
    expect(h.inputs[0]?.sessionScope).toEqual({ kind: "repository", workspaceId: "fairnest" });
  });

  test("runs a Workflow designer session with the current built-in prompt and its scope", async () => {
    const savedRole = {
      id: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      name: "Workflow designer",
      systemPrompt: "Older built-in instructions.",
    };
    const h = await createPersistenceHarness(database, "opencode", false, undefined, savedRole);
    const sessionScope = { kind: "repository", workspaceId: "fairnest" } as const;
    await Effect.runPromise(
      h.live.resumeSession({ resumeMode: "reattach", ...h.ref, sessionScope }),
    );
    await h.send("Add a state");
    const designerScope = { ...sessionScope, builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID };
    expect(h.inputs).toHaveLength(2);
    for (const input of h.inputs)
      expect(input).toMatchObject({
        sessionScope: designerScope,
        systemPrompt: BUILTIN_WORKFLOW_DESIGNER_ROLE.systemPrompt,
      });
    expect(
      await Effect.runPromise(h.persistence.prepareForkSource({ ...h.ref, sessionScope })),
    ).toMatchObject({
      systemPrompt: BUILTIN_WORKFLOW_DESIGNER_ROLE.systemPrompt,
    });
    expect((await h.get()).roleSnapshot).toEqual(savedRole);
  });

  test("gives a model update the saved designer scope and the current built-in prompt", async () => {
    const h = await createPersistenceHarness(database, "claude", false, undefined, {
      id: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      name: "Workflow designer",
      systemPrompt: "Older built-in instructions.",
    });
    const prepared = await Effect.runPromise(
      h.persistence.prepareModelUpdate({
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
        model: { providerId: "claude", modelId: "claude-opus-4-6" },
      }),
    );
    expect(prepared.input).toMatchObject({
      sessionScope: {
        kind: "repository",
        workspaceId: "fairnest",
        builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      },
      systemPrompt: BUILTIN_WORKFLOW_DESIGNER_ROLE.systemPrompt,
    });
  });

  test("renames the runtime session when the first accepted message sets the generated title", async () => {
    const h = await setup();
    await h.send("Name this chat");
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
    expect((await h.get()).generatedTitle).toBe("First accepted prompt");
  });

  test("preserves the accepted receipt when the first native title update fails", async () => {
    const h = await setup();
    h.state.beforeTitle = Effect.fail(
      toHostOperationError(
        new OpenCodeOperationError({
          ...h.ref,
          operation: "rename the conversation",
          code: "request_failed",
          summary: "OpenCode could not rename the conversation.",
          nativeReason: "Native title update transport failed.",
          nextAction: "Check the native connection and retry the title update.",
        }),
        "opencode-live-session.update-session-title",
      ),
    );
    let failure: unknown;
    try {
      await h.send("Name this chat");
    } catch (cause) {
      failure = cause;
    }
    expect(hostInvokeFailureSchema.parse(hostInvokeFailureFromError(failure))).toMatchObject({
      kind: "session_operation",
      observation: {
        ref: h.ref,
        nativeOutcome: "accepted",
        acceptedInput: { messageId: "user-1", message: "First accepted prompt" },
        failure: { stage: "submission" },
      },
    });
    expect(h.inputs).toHaveLength(1);
    expect((await h.get()).generatedTitle).toBeNull();
    expect((await h.get()).updatedAt).toBe(Date.parse(h.accepted().timestamp));
    expect(h.state.nativeTitle).toBeNull();
  });

  test("records an accepted message that the runtime publishes during the send", async () => {
    const h = await setup();
    h.state.publishAcceptedMessageDuringSend = true;
    await h.send("Name this chat");
    expect((await h.get()).generatedTitle).toBe("First accepted prompt");
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
  });

  test("names no session and adds no activity for a pending message", async () => {
    const h = await setup();
    const before = await h.get();

    await h.emit({ ...h.accepted(), state: "pending", sessionRef: h.ref });

    expect(h.titleAttempts).toEqual([]);
    expect(await h.get()).toEqual(before);
  });

  test("renames the runtime session when another client sends the first message", async () => {
    const h = await setup();
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    await waitFor(() => h.titleAttempts.length === 1);
    await h.emit({
      ...h.accepted("Later prompt", "2026-09-07T10:05:00Z"),
      sessionRef: h.ref,
    });
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
    expect((await h.get()).generatedTitle).toBe("First accepted prompt");
  });

  // The server applies the session facts of the runner one at a time, and the runtime rename is a
  // runner operation, so the apply of an accepted message must not wait for it.
  test("observes an accepted message without waiting for the runtime title update", async () => {
    const h = await setup();
    const renameStarted = Deferred.makeUnsafe<void>();
    const releaseRename = Deferred.makeUnsafe<void>();
    h.state.beforeTitle = Deferred.succeed(renameStarted, undefined).pipe(
      Effect.andThen(Deferred.await(releaseRename)),
    );

    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    await Effect.runPromise(Deferred.await(renameStarted));
    expect(h.titleAttempts).toEqual([]);

    await Effect.runPromise(Deferred.succeed(releaseRename, undefined));
    await waitFor(() => h.titleAttempts.length === 1);
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
  });

  test("shutdown waits for the title save after a background runtime rename", async () => {
    const h = await setup();
    const saveStarted = Deferred.makeUnsafe<void>();
    const releaseSave = Deferred.makeUnsafe<void>();
    h.state.beforeTitleSave = Deferred.succeed(saveStarted, undefined).pipe(
      Effect.andThen(Deferred.await(releaseSave)),
    );
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    await Effect.runPromise(Deferred.await(saveStarted));
    expect(h.state.nativeTitle).toBe("First accepted prompt");

    let shutdownDone = false;
    const shutdown = Effect.runPromise(h.persistence.shutdown()).then(() => {
      shutdownDone = true;
    });
    await Bun.sleep(10);
    expect(shutdownDone).toBe(false);
    await Effect.runPromise(Deferred.succeed(releaseSave, undefined));
    await shutdown;

    expect((await h.get()).generatedTitle).toBe("First accepted prompt");
    expect(h.renameFailures).toEqual([]);
  });

  test("keeps the manual runtime title when the generated title arrives", async () => {
    const h = await setup();
    await Effect.runPromise(h.store.rename({ ...h.storeRef, manualTitle: "Manual title" }));
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    await waitFor(async () => (await h.get()).generatedTitle === "First accepted prompt");
    expect(h.titleAttempts).toEqual([]);
  });

  test("keeps both titles unchanged when the runtime title update fails", async () => {
    const h = await setup();
    h.state.failTitle = true;
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    await waitFor(() => h.renameFailures.length === 1);
    expect(h.renameFailures[0]).toContain("runtime title update failed");
    const saved = await h.get();
    expect(saved.generatedTitle).toBeNull();
    expect(saved.updatedAt).toBe(Date.parse(h.accepted().timestamp));
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
  });

  test("keeps both titles unchanged when the runtime does not hold the session", async () => {
    const h = await setup();
    h.state.titleNotAttached = true;
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    await waitFor(() => h.renameFailures.length === 1);
    expect(h.renameFailures[0]).toContain("runtime session is not attached");
    const saved = await h.get();
    expect(saved.generatedTitle).toBeNull();
    expect(saved.updatedAt).toBe(Date.parse(h.accepted().timestamp));
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
  });

  test("reports the durable title failure after the runtime rename in a send", async () => {
    const h = await setup();
    h.state.failTitleWrite = true;
    h.state.publishAcceptedMessageDuringSend = true;
    await expect(h.send("Name this chat")).rejects.toThrow(
      /title write failed[\s\S]*keeps the generated title/,
    );
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
    const saved = await h.get();
    expect(saved.generatedTitle).toBeNull();
    expect(saved.updatedAt).toBe(Date.parse(h.accepted().timestamp));
  });

  test("keeps later message text out of the journal after the first native rename fails", async () => {
    const h = await setup();
    h.state.failTitle = true;
    h.state.publishAcceptedMessageDuringSend = true;
    await expect(h.send("First accepted prompt")).rejects.toThrow("runtime title update failed");
    h.state.failTitle = false;
    await h.emit({ ...h.accepted("Second prompt"), sessionRef: h.ref });
    expect((await h.get()).generatedTitle).toBeNull();
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
    await h.send("First accepted prompt");
    expect((await h.get()).generatedTitle).toBe("First accepted prompt");
  });

  test("serializes an observed first message with a manual rename", async () => {
    const h = await setup();
    const workspace = h.workspaceService();
    const observedTitleReached = await Effect.runPromise(Deferred.make<void>());
    const releaseObservedTitle = await Effect.runPromise(Deferred.make<void>());
    let titleCalls = 0;
    h.state.beforeTitle = Effect.gen(function* () {
      if (++titleCalls === 1) {
        yield* Deferred.succeed(observedTitleReached, undefined);
        yield* Deferred.await(releaseObservedTitle);
      }
    });
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    await Effect.runPromise(Deferred.await(observedTitleReached));
    const renameQueued = Promise.withResolvers<void>();
    h.state.onGateRequest = () => renameQueued.resolve();
    const renamed = Effect.runPromise(
      workspace.rename({ workspaceId: "fairnest", sessionId: "session-1", manualTitle: "Renamed" }),
    );
    await renameQueued.promise;
    // The deferred transition holds the title gate, so the rename has not written yet.
    expect((await h.get()).manualTitle).toBeNull();
    await Effect.runPromise(Deferred.succeed(releaseObservedTitle, undefined));
    await renamed;
    expect(h.titleAttempts).toEqual(["First accepted prompt", "Renamed"]);
    const saved = await h.get();
    expect(saved.manualTitle).toBe("Renamed");
    expect(saved.generatedTitle).toBe("First accepted prompt");
  });

  test("defers an observed first message while a manual rename holds the title gate", async () => {
    const h = await setup();
    const workspace = h.workspaceService();
    const renameTitleReached = await Effect.runPromise(Deferred.make<void>());
    const releaseRenameTitle = await Effect.runPromise(Deferred.make<void>());
    let titleCalls = 0;
    h.state.beforeTitle = Effect.gen(function* () {
      h.state.failTitle = ++titleCalls === 1;
      if (titleCalls === 1) {
        yield* Deferred.succeed(renameTitleReached, undefined);
        yield* Deferred.await(releaseRenameTitle);
      }
    });
    const renamed = Effect.runPromise(
      workspace.rename({ workspaceId: "fairnest", sessionId: "session-1", manualTitle: "Renamed" }),
    );
    await Effect.runPromise(Deferred.await(renameTitleReached));
    // The rename saved the temporary manual title and holds the title gate.
    expect((await h.get()).manualTitle).toBe("Renamed");
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    expect((await h.get()).generatedTitle).toBeNull();
    await Effect.runPromise(Deferred.succeed(releaseRenameTitle, undefined));
    await expect(renamed).rejects.toThrow("runtime title update failed");
    await waitFor(() => h.titleAttempts.length === 2);
    expect(h.titleAttempts).toEqual(["Renamed", "First accepted prompt"]);
    await waitFor(async () => (await h.get()).generatedTitle === "First accepted prompt");
    const saved = await h.get();
    expect(saved.manualTitle).toBeNull();
    expect(saved.generatedTitle).toBe("First accepted prompt");
  });

  test("defers the first-message rename when the publication fails", async () => {
    const h = await setup();
    h.state.failPublish = true;
    h.state.beforeTitle = Effect.sync(() => {
      h.state.failPublish = false;
    });
    // The live publication does not wait for the save, so the failure is a fault of the session.
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    expect(h.events).toContainEqual(
      expect.objectContaining({ type: "fault", message: "publication failed" }),
    );
    await waitFor(() => h.titleAttempts.length === 1);
    await waitFor(async () => (await h.get()).generatedTitle === "First accepted prompt");
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
    expect((await h.get()).generatedTitle).toBe("First accepted prompt");
  });

  test("does not persist rejected sends or model changes and saves an accepted model", async () => {
    const h = await setup();
    h.state.failSend = true;
    await expect(h.send("Rejected")).rejects.toThrow("runtime rejected message");
    expect(await h.get()).toEqual(h.record);
    h.state.failModel = true;
    const model = { providerId: "provider", modelId: "new-model", variant: "low" };
    const update = {
      ...h.ref,
      sessionScope: { kind: "repository" as const, workspaceId: "fairnest" },
      model,
    };
    await expect(Effect.runPromise(h.live.updateSessionModel(update))).rejects.toThrow(
      "runtime rejected model",
    );
    expect(await h.get()).toEqual(h.record);
    h.state.failModel = false;
    await Effect.runPromise(h.live.updateSessionModel(update));
    expect((await h.get()).selectedModel).toEqual({
      ...model,
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
    });
    expect((await h.get()).updatedAt).toBe(0);
  });

  test.each([false, true])(
    "restores the native model after a failed durable save, restore failure=%s",
    async (failRestore) => {
      const h = await setup();
      h.state.failModelSave = true;
      h.state.failRestore = failRestore;
      const model = { providerId: "provider", modelId: "new-model" };
      await expect(
        Effect.runPromise(
          h.live.updateSessionModel({
            ...h.ref,
            sessionScope: { kind: "repository", workspaceId: "fairnest" },
            model,
          }),
        ),
      ).rejects.toThrow(failRestore ? "Runtime model restore failed" : "model save failed");
      expect(h.models).toEqual([model, h.record.selectedModel]);
      expect((await h.get()).selectedModel).toEqual(h.record.selectedModel);
      expect(h.updates).toEqual([]);
    },
  );

  test("blocks a workspace fork when accepted source settings remain uncertain", async () => {
    const h = await setup();
    h.state.failModelSave = true;
    h.state.failRestore = true;
    const changed = await Effect.runPromise(
      Effect.result(
        h.live.updateSessionModel({
          ...h.ref,
          sessionScope: { kind: "repository", workspaceId: "fairnest" },
          model: { providerId: "provider", modelId: "new-model" },
        }),
      ),
    );
    expect(changed).toMatchObject({
      _tag: "Failure",
      failure: { message: expect.stringContaining("Runtime model restore failed") },
    });
    const forked = await Effect.runPromise(
      Effect.result(
        h.workspaceService().fork({
          workspaceId: "fairnest",
          sessionId: h.record.id,
          forkPoint: { messageId: "completed-reply" },
          destination: { kind: "same_folder" },
        }),
      ),
    );
    expect(forked).toMatchObject({
      _tag: "Failure",
      failure: { message: expect.stringContaining("earlier operation with uncertain acceptance") },
    });
    expect(await Effect.runPromise(h.store.listActive({ workspaceId: "fairnest" }))).toHaveLength(
      1,
    );
  });

  test("does not roll back a saved model when publication fails", async () => {
    const h = await setup();
    h.state.failPublish = true;
    const model = { providerId: "provider", modelId: "new-model" };
    await expect(
      Effect.runPromise(
        h.live.updateSessionModel({
          ...h.ref,
          sessionScope: { kind: "repository", workspaceId: "fairnest" },
          model,
        }),
      ),
    ).rejects.toThrow("publication failed");
    expect(h.models).toEqual([model]);
    expect((await h.get()).selectedModel).toEqual({
      ...model,
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
    });
  });

  test("persists an explicit profile repair and uses it for the next send", async () => {
    const h = await setup();
    await Effect.runPromise(
      h.store.setSelectedModel({
        ...h.storeRef,
        selectedModel: {
          runtimeKind: "opencode",
          providerId: "provider",
          modelId: "stored-model",
          profileId: "removed",
        },
      }),
    );
    const model = {
      providerId: "provider",
      modelId: "new-model",
      profileId: "plan",
      variant: "high",
    };
    await Effect.runPromise(
      h.live.updateSessionModel({
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
        model,
      }),
    );
    expect((await h.get()).selectedModel).toEqual({
      ...model,
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
    });
    expect(h.models).toEqual([model]);
    expect(h.updates.at(-1)?.session.selectedModel).toEqual({
      ...model,
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
    });
    await h.send("Continue after profile repair");
    expect(h.inputs.at(-1)).not.toHaveProperty("model");
  });

  test.each([
    { providerId: "provider", modelId: "stored-model", variant: "low" },
    { providerId: "other", modelId: "new-model" },
  ])("keeps the stored profile when model settings change to %j", async (model) => {
    const h = await setup();
    await Effect.runPromise(
      h.store.setSelectedModel({
        ...h.storeRef,
        selectedModel: {
          runtimeKind: "opencode",
          providerId: "provider",
          modelId: "stored-model",
          variant: "high",
          profileId: "review-only",
        },
      }),
    );
    await Effect.runPromise(
      h.live.updateSessionModel({
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
        model,
      }),
    );
    const expectedModel: WorkspaceSession["selectedModel"] = {
      ...model,
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      profileId: "review-only",
    };
    expect((await h.get()).selectedModel).toEqual(expectedModel);
    await Effect.runPromise(
      h.live.resumeSession({
        resumeMode: "reattach",
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
      }),
    );
    await h.send("Continue");
    expect(h.inputs[0]).toHaveProperty("model", expectedModel);
    expect(h.inputs[1]).not.toHaveProperty("model");
  });

  test("accepted message metadata cannot change the saved session model", async () => {
    const h = await setup();
    await Effect.runPromise(
      h.persistence.recordAcceptedMessage(h.ref, {
        ...h.accepted(),
        model: { runtimeKind: "codex", providerId: "provider", modelId: "wrong-runtime" },
      }),
    );
    expect((await h.get()).selectedModel).toEqual(h.record.selectedModel);
    expect((await h.get()).generatedTitle).toBe("First accepted prompt");
  });

  test("keeps the saved profile during model compensation", async () => {
    const h = await setup();
    const previousModel = {
      runtimeKind: "opencode" as const,
      runtimeProfileId: "opencode",
      providerId: "provider",
      modelId: "stored-model",
      profileId: "review-only",
    };
    await Effect.runPromise(
      h.store.setSelectedModel({ ...h.storeRef, selectedModel: previousModel }),
    );
    h.state.failModelSave = true;
    const model = { providerId: "provider", modelId: "new-model" };
    await expect(
      Effect.runPromise(
        h.live.updateSessionModel({
          ...h.ref,
          sessionScope: { kind: "repository", workspaceId: "fairnest" },
          model,
        }),
      ),
    ).rejects.toThrow("model save failed");
    expect(h.models).toEqual([model, previousModel]);
    expect((await h.get()).selectedModel).toEqual(previousModel);
    expect(h.updates).toEqual([]);
  });

  test("queued content cannot overwrite a later explicit settings change", async () => {
    const h = await setup();
    const captured = await Effect.runPromise(
      h.live.prepareUserMessage({
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
        parts: [{ kind: "text", text: "Queued prompt" }],
      }),
    );
    const newerModel = { ...h.record.selectedModel!, modelId: "newer" };
    await Effect.runPromise(h.store.setSelectedModel({ ...h.storeRef, selectedModel: newerModel }));

    await Effect.runPromise(h.live.sendUserMessage({ ...captured, delivery: "new_turn" }));

    expect(h.inputs.at(-1)).not.toHaveProperty("model");
    expect((await h.get()).selectedModel).toEqual(newerModel);
    expect((await h.get()).generatedTitle).toBe("First accepted prompt");
    await h.send("Next prompt");
    expect(h.inputs.at(-1)).not.toHaveProperty("model");
    expect((await h.get()).selectedModel).toEqual(newerModel);
  });

  test("keeps the complete accepted-message update after publication fails", async () => {
    const h = await setup();
    h.state.failPublish = true;
    const model = { runtimeKind: "opencode" as const, providerId: "provider", modelId: "chosen" };
    await expect(
      Effect.runPromise(h.persistence.recordAcceptedMessage(h.ref, { ...h.accepted(), model })),
    ).rejects.toThrow("publication failed");
    expect(await h.get()).toEqual({
      ...h.record,
      generatedTitle: "First accepted prompt",
      updatedAt: Date.parse(h.accepted().timestamp),
      lastActivityAt: Date.parse(h.accepted().timestamp),
      selectedModel: h.record.selectedModel,
    });
    expect(h.updates).toEqual([]);
  });

  test("finishes model compensation before a queued model change enters the runtime", async () => {
    const h = await setup();
    const saving = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    h.state.failModelSave = true;
    h.state.beforeModelSave = Effect.promise(async () => {
      saving.resolve();
      await finish.promise;
    });
    const firstModel = { providerId: "provider", modelId: "first" };
    const secondModel = { providerId: "provider", modelId: "second" };
    const first = Effect.runPromiseExit(
      h.live.updateSessionModel({
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
        model: firstModel,
      }),
    );
    await saving.promise;
    const second = Effect.runPromiseExit(
      h.live.updateSessionModel({
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
        model: secondModel,
      }),
    );
    await Effect.runPromise(Effect.yieldNow);
    expect(h.models).toEqual([firstModel]);
    finish.resolve();
    expect((await first)._tag).toBe("Failure");
    expect((await second)._tag).toBe("Failure");
    expect(h.models).toEqual([
      firstModel,
      h.record.selectedModel,
      secondModel,
      h.record.selectedModel,
    ]);
    expect((await h.get()).selectedModel).toEqual(h.record.selectedModel);
  });

  test("does not replace the selected model when an older user message is replayed", async () => {
    const h = await setup();
    const model = { providerId: "provider", modelId: "new-model" };
    await Effect.runPromise(
      h.live.updateSessionModel({
        ...h.ref,
        sessionScope: { kind: "repository", workspaceId: "fairnest" },
        model,
      }),
    );
    await h.emit({
      ...h.accepted(),
      model: { providerId: "provider", modelId: "old-model" },
      sessionRef: h.ref,
    });
    await waitFor(() => h.titleAttempts.length === 1);
    expect((await h.get()).selectedModel).toEqual({
      ...model,
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
    });
  });

  test.each([
    ["send", "command"],
    ["send", "archive"],
    ["resume", "command"],
    ["resume", "archive"],
    ["open", "command"],
    ["open", "archive"],
  ] as const)("serializes archive with %s when %s starts first", async (operation, first) => {
    const h = await setup();
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const queued = Promise.withResolvers<void>();
    let gateRequests = 0;
    let archiveReads = 0;
    let removals = 0;
    h.state.onGateRequest = () => {
      if (++gateRequests === 2) queued.resolve();
    };
    const pause = Effect.promise(async () => {
      entered.resolve();
      await finish.promise;
    });
    if (first === "command")
      h.state.beforeControl = pause.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            h.state.active = true;
          }),
        ),
      );
    const config = repoConfigFixture({
      workspaceId: "fairnest",
      workspaceName: "Fairnest",
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: database.repoPath } }],
    });
    const machine = {
      git: createGitPortTestDouble({
        canonicalizePath: (value) => Effect.succeed(value),
        isGitRepository: () => Effect.succeed(true),
        readCheckout: (path: string) =>
          Effect.succeed({ root: path, commonDirectory: "/shared/.git" }),
        isRegisteredWorktree: () => Effect.succeed(h.state.registered),
        getCurrentBranch: (directory) =>
          Effect.succeed({
            name: directory === database.repoPath ? "main" : "feature/session",
            detached: false,
          }),
        getStatus: () => Effect.succeed([]),
        referenceExists: () => Effect.succeed(false),
        removeWorktree: () =>
          Effect.sync(() => {
            removals++;
            h.state.registered = false;
          }),
      }),
      filesystem: createFilesystemPortTestDouble({ exists: () => Effect.succeed(true) }),
      worktreeFiles: createWorktreeFilePortTestDouble({
        resolveWorktreeRemovalPath: (value) => Effect.succeed(value),
        resolveWorktreePath: (_repo, value) => value,
        pathIsWithinRoot: () => Effect.succeed(false),
        resolvePathWithinRoot: (_root, value) =>
          Effect.succeed({
            canonicalPath: value,
            cleanupPath: value,
            isSymlink: false,
            kind: "descendant",
          }),
        removePathIfPresent: () => Effect.void,
      }),
    };
    const runner = createTestRunnerPorts({
      ...machine,
      paths: createMachinePathsTestDouble({ defaultWorktreeBasePath: () => "/worktrees" }),
    });
    const workspace = createWorkspaceSessionService({
      ...workspaceLaunchModels(),
      gitProviderResolver: unconfiguredGitProviderResolver,
      settingsConfig: mergeActionSettingsConfig(),
      hasQueuedMessages: () => false,
      sessionMcp: passthroughSessionMcpService(),
      taskOwnership: database.taskOwnership,
      claudeSessionMetadata: createClaudeSessionMetadataTestDouble(),
      runtimeAdmission: { admit: (_kind, work) => work },
      runForkSourceOperation: h.live.runForkSourceOperation,
      browserTabs: { closeOwnerTabs: () => Effect.succeed(false) },
      terminalService: {
        acquireWorkspaceSessionCleanup: () => Effect.succeed({ closedTerminalIds: [] }),
      },
      lifecycle: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
      operationGate: h.operationGate,
      hasUnresolvedHandoff: () => false,
      sessionTitleGate: h.sessionTitleGate,
      isTitleSyncPending: h.persistence.isTitleSyncPending,
      markTitleSyncPending: h.persistence.markTitleSyncPending,
      store: h.store,
      settings: {
        ...savedRepoSettingsReads(config),
        getWorkspaceCatalog: () => Effect.succeed(h.catalog),
        listCustomAgentRoles: () => Effect.succeed([]),
      },
      runtime: {
        requireReady: () => Effect.die(new Error("unexpected runtime readiness check")),
      },
      live: {
        ...h.workspaceLive,
        read: () =>
          (first === "archive" ? pause : Effect.void).pipe(
            Effect.map(() => {
              archiveReads++;
              return {
                type: "live" as const,
                session: {
                  ref: h.ref,
                  activity: h.state.active ? ("running" as const) : ("idle" as const),
                  title: "Session",
                  startedAt: "2026-09-07T10:00:00Z",
                  pendingApprovals: [],
                  pendingQuestions: [],
                  contextUsage: null,
                },
              };
            }),
          ),
      },
      ...machine,
      checkoutReads: runner.checkoutReads,
      worktreeStart: runner.worktreeStart,
      sessionWorktrees: runner.sessionWorktrees,
      ownerPaths: runner.taskCleanup,
      checkoutSettings: { readConfig: () => Effect.succeed(createDefaultGlobalConfig()) },
    });
    const command = () => {
      if (operation === "open") return workspace.start(h.storeRef).pipe(Effect.asVoid);
      if (operation === "send")
        return h.live
          .sendUserMessage({
            delivery: "new_turn",
            ...h.ref,
            sessionScope: { kind: "repository", workspaceId: "fairnest" },
            parts: [{ kind: "text", text: "Continue" }],
          })
          .pipe(Effect.asVoid);
      return h.live
        .resumeSession({
          resumeMode: "reattach",
          ...h.ref,
          sessionScope: { kind: "repository", workspaceId: "fairnest" },
        })
        .pipe(Effect.asVoid);
    };
    const archive = () =>
      workspace
        .archive({
          workspaceId: "fairnest",
          sessionId: "session-1",
          removeWorktree: true,
          worktreeConfirmation: {
            workingDirectory: h.ref.workingDirectory,
            branchName: "feature/session",
          },
          confirmStop: false,
        })
        .pipe(Effect.asVoid);
    const firstRun = Effect.runPromiseExit(first === "command" ? command() : archive());
    await entered.promise;
    const secondRun = Effect.runPromiseExit(first === "command" ? archive() : command());
    await Effect.runPromise(Effect.yieldNow);
    expect(h.inputs).toEqual([]);
    expect(archiveReads).toBe(0);
    finish.resolve();
    const [a, b] = await Promise.all([firstRun, secondRun]);
    expect(a._tag).toBe("Success");
    expect(b._tag).toBe("Failure");
    expect(removals).toBe(first === "archive" ? 1 : 0);
    expect(h.inputs).toHaveLength(first === "command" ? 1 : 0);
  });

  test("generates the title once and does not move activity back for older user messages", async () => {
    const h = await setup();
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    await waitFor(() => h.titleAttempts.length === 1);
    await h.emit({ ...h.accepted("Duplicate with other text"), sessionRef: h.ref });
    await h.emit({ ...h.accepted("Older prompt", "2026-09-06T10:00:00Z"), sessionRef: h.ref });
    expect(h.titleAttempts).toEqual(["First accepted prompt"]);
    expect((await h.get()).generatedTitle).toBe("First accepted prompt");
    expect((await h.get()).updatedAt).toBe(Date.parse("2026-09-07T10:00:00Z"));
  });

  test("records the final assistant time only on idle, ignoring deltas and duplicate idle events", async () => {
    const h = await setup();
    const base = {
      externalSessionId: "native",
      sessionRef: h.ref,
      timestamp: "2026-09-07T10:01:00Z",
    };
    await h.emit({ ...base, type: "assistant_delta", channel: "text", delta: "Partial" });
    await h.emit({
      ...base,
      type: "assistant_message",
      messageId: "assistant-1",
      message: "Final answer",
    });
    expect(h.activityTimes).toEqual([]);
    const idle = { ...base, timestamp: "2026-09-07T10:02:00Z", type: "session_idle" } as const;
    await h.emit(idle);
    await h.emit(idle);
    expect(h.activityTimes).toEqual([Date.parse(base.timestamp)]);
    expect((await h.get()).updatedAt).toBe(Date.parse(base.timestamp));
  });

  test("does not count retracted or older final messages as new activity", async () => {
    const h = await setup();
    await h.emit({ ...h.accepted(), sessionRef: h.ref });
    const base = {
      externalSessionId: "native",
      sessionRef: h.ref,
      timestamp: "2026-09-06T10:01:00Z",
    };
    await h.emit({ ...base, type: "assistant_message", messageId: "old", message: "Old answer" });
    await h.emit({ ...base, type: "session_idle" });
    await h.emit({
      ...base,
      timestamp: "2026-09-08T10:00:00Z",
      type: "assistant_message",
      messageId: "retracted",
      message: "Retracted answer",
    });
    await h.emit({ ...base, type: "transcript_retracted", messageIds: ["retracted"] });
    await h.emit({ ...base, type: "session_idle" });
    expect(h.activityTimes).toEqual([]);
    expect((await h.get()).updatedAt).toBe(Date.parse("2026-09-07T10:00:00Z"));
  });

  test("rejects target mismatch, missing worktrees, and archived sessions before calling the runtime", async () => {
    const h = await setup();
    const resume = {
      ...h.ref,
      sessionScope: { kind: "repository", workspaceId: "fairnest" } as const,
      resumeMode: "reattach" as const,
    };
    await expect(
      Effect.runPromise(h.live.resumeSession({ ...resume, workingDirectory: "/wrong" })),
    ).rejects.toThrow("no verified saved owner");
    h.state.registered = false;
    await expect(Effect.runPromise(h.live.resumeSession(resume))).rejects.toThrow(
      "not a registered worktree",
    );
    h.state.registered = true;
    await Effect.runPromise(h.store.archive({ ...h.storeRef, archivedAt: 1 }));
    await expect(Effect.runPromise(h.live.resumeSession(resume))).rejects.toThrow("Restore");
    expect(h.inputs).toEqual([]);
  });

  test("refuses a goal row action on an archived chat before calling the runtime", async () => {
    const h = await setup();
    await Effect.runPromise(h.store.archive({ ...h.storeRef, archivedAt: 1 }));
    await expect(
      Effect.runPromise(
        h.live.applyGoalAction({
          ...h.ref,
          sessionScope: { kind: "repository", workspaceId: "fairnest" },
          action: "resume",
        }),
      ),
    ).rejects.toThrow("Restore");
    expect(h.inputs).toEqual([]);
  });

  test.each(["resume", "send", "read", "model"] as const)(
    "%s keeps target and archive validation ahead of other session checks",
    async (operation) => {
      const h = await setup();
      const validate = (ref: AgentSessionLiveRef) => {
        switch (operation) {
          case "resume":
            return h.persistence.prepareResume({
              resumeMode: "reattach",
              ...ref,
              sessionScope: { kind: "repository", workspaceId: "fairnest" },
            });
          case "send":
            return h.persistence.prepareSend({
              ...ref,
              sessionScope: { kind: "repository", workspaceId: "fairnest" },
              parts: [{ kind: "text", text: "Prompt" }],
            });
          case "read":
            return h.persistence.validateRef(ref);
          case "model":
            return h.persistence.prepareModelUpdate({
              ...ref,
              sessionScope: { kind: "repository", workspaceId: "fairnest" },
              model: null,
            });
        }
      };
      await expect(
        Effect.runPromise(validate({ ...h.ref, workingDirectory: "/wrong" })),
      ).rejects.toThrow("does not match");
      h.state.registered = false;
      await expect(Effect.runPromise(validate(h.ref))).rejects.toThrow("not a registered worktree");
      await Effect.runPromise(h.store.archive({ ...h.storeRef, archivedAt: 1 }));
      await expect(Effect.runPromise(validate(h.ref))).rejects.toThrow("Restore");
      await Effect.runPromise(validate({ ...h.ref, externalSessionId: "unknown" }));
      expect(h.inputs).toEqual([]);
      expect(h.updates).toEqual([]);
    },
  );

  test("does not import unknown runtime sessions", async () => {
    const h = await setup();
    const unknown = { ...h.ref, externalSessionId: "unknown" };
    await h.emit({ ...h.accepted(), externalSessionId: "unknown", sessionRef: unknown });
    expect(await h.get()).toEqual(h.record);
    expect(h.updates).toEqual([]);
  });

  test("publishes the transcript and a scoped error for each failed save", async () => {
    const h = await setup();
    h.state.failActivity = true;
    const event = { ...h.accepted(), sessionRef: h.ref };
    await h.emit(event);
    const fault: AgentSessionLiveEnvelope = {
      type: "fault",
      runnerId: h.ref.runnerId,
      workspaceId: h.ref.workspaceId,
      ref: h.ref,
      operation: "agent-session.persist",
      message: "activity write failed",
    };
    // The accepted message and the session activity are two facts. Each failed save is a fault.
    expect(h.events).toEqual([
      fault,
      fault,
      { type: "transcript_event", event, sequence: expect.any(Number) },
    ]);
    expect(await h.get()).toEqual(h.record);
    expect(h.titleAttempts).toEqual([]);
    expect(h.updates).toEqual([]);
  });
});
