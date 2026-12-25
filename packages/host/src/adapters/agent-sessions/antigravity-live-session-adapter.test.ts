import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import {
  type AntigravityMode,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeInstanceSummary,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import {
  type AgentSessionLiveAdapterChange,
  AgentSessionLiveRegistration,
} from "../../ports/agent-session-live-adapter-port";
import { AgentSessionMessageRejectedError } from "../../ports/agent-session-send-error";
import { createAntigravityClientApp } from "../antigravity/antigravity-acp-process";
import { AntigravityRuntimeSessions } from "../antigravity/antigravity-runtime-sessions";
import { ANTIGRAVITY_CLIENT_CAPABILITIES } from "../antigravity/antigravity-native-contract";
import { createFakeAntigravityAgent } from "../antigravity/antigravity-test-agent.test-support";
import { createAntigravityLiveSessionAdapterPreparer } from "./antigravity-live-session-adapter";
import { sideChatTurnBoundary } from "../../application/agent-sessions/side-chat-history";
import { createWorkflowsMcpReadiness } from "../../application/mcp/workflows/workflows-mcp-readiness";

const antigravityWorkspace1Scope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "antigravity",
} as const;

const runtime: RuntimeInstanceSummary = {
  kind: "antigravity",
  runtimeProfileId: "antigravity",
  runtimeId: "runtime-1",
  runtimeRoute: { type: "stdio", identity: "runtime-1" },
  startedAt: "2026-11-21T10:00:00.000Z",
  descriptor: RUNTIME_DESCRIPTORS_BY_KIND.antigravity,
};

const sessionScope = { kind: "repository" as const, workspaceId: "workspace-1" };

const prepareAdapter = async ({
  failPublication = false,
  sessionMode = "auto",
  redact,
}: {
  failPublication?: boolean;
  sessionMode?: AntigravityMode;
  redact?: (text: string) => string;
} = {}) => {
  // The runtime setting can change between sessions, so a test can change this mode.
  const setting = { mode: sessionMode };
  const changes: AgentSessionLiveAdapterChange[] = [];
  const prewarmed: string[] = [];
  const released: string[] = [];
  let failNext = failPublication;
  const runtimeSessions = new AntigravityRuntimeSessions();
  const prepared = await Effect.runPromise(
    createAntigravityLiveSessionAdapterPreparer({
      liveSessionLifecycle: {
        createRuntimeRegistration: (binding) =>
          new AgentSessionLiveRegistration(binding, (mutation) =>
            Effect.flatMap(mutation, ({ value, changes: mutationChanges }) => {
              const isFault = mutationChanges.every((change) => change.type === "fault");
              if (failNext && !isFault) {
                failNext = false;
                return Effect.fail(
                  new HostOperationError({ operation: "test.publish", message: "Publish failed." }),
                );
              }
              changes.push(...mutationChanges);
              return Effect.succeed(value);
            }),
          ),
      },
      resolveMcpServerConfig: (workspaceId) =>
        Effect.succeed({
          command: ["/bin/odt-mcp"],
          environment: {
            ODT_WORKSPACE_ID: workspaceId,
            ODT_HOST_URL: "http://127.0.0.1:1",
            ODT_HOST_TOKEN: "token",
            ODT_FORBID_WORKSPACE_ID_INPUT: "true",
            ODT_ALLOWED_TOOLS: "",
            ODT_RUNTIME_KIND: "antigravity",
          },
        }),
      resolveSessionMode: () => Effect.sync(() => setting.mode),
      resolveWorkflowRolePolicy: () => ({ tools: [], readOnly: false }),
      workflowsReadiness: createWorkflowsMcpReadiness(),
      directoriesMatch: (left, right) => Effect.succeed(left === right),
      attachmentStageDirectory: "/tmp/openducktor-local-attachments",
      createFileSearch: () => ({
        prewarm: (directory) => void prewarmed.push(directory),
        release: (directory) => void released.push(directory),
        search: async () => [],
        dispose: () => undefined,
      }),
      readEnv: Effect.sync(() => ({})),
      runtimeSessions,
    })(runtime, "/bin/agy", redact ? { redact } : undefined),
  );
  const fake = createFakeAntigravityAgent();
  const connection = createAntigravityClientApp(prepared.acp.handlers).connect(fake.app);
  const init = await connection.agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: ANTIGRAVITY_CLIENT_CAPABILITIES,
  });
  prepared.acp.attachConnection(
    connection,
    Boolean(init.agentCapabilities?.sessionCapabilities?.fork),
  );
  await Effect.runPromise(prepared.startForwarding());
  return {
    prepared,
    adapter: prepared.adapter,
    changes,
    fake,
    prewarmed,
    released,
    runtimeSessions,
    setting,
  };
};

const startEffect = (adapter: Awaited<ReturnType<typeof prepareAdapter>>["adapter"]) =>
  adapter.startSession({
    ...antigravityWorkspace1Scope,
    workingDirectory: "/repo/worktree",
    sessionScope,
    systemPrompt: "Help with the repository.",
  });

const startSession = (adapter: Awaited<ReturnType<typeof prepareAdapter>>["adapter"]) =>
  Effect.runPromise(startEffect(adapter));

const resume = (
  adapter: Awaited<ReturnType<typeof prepareAdapter>>["adapter"],
  externalSessionId: string,
) =>
  adapter.resumeSession({
    ...antigravityWorkspace1Scope,
    workingDirectory: "/repo/worktree",
    externalSessionId,
    sessionScope,
    systemPrompt: "Help.",
    resumeMode: "reattach",
  });

describe("Antigravity live session adapter", () => {
  test("publishes a started session and prepares its file search", async () => {
    const { adapter, changes, prewarmed } = await prepareAdapter();

    const summary = await startSession(adapter);

    expect(summary).toMatchObject({ runtimeKind: "antigravity", status: "idle" });
    expect(changes.map((change) => change.type)).toEqual(["session_upsert"]);
    expect(prewarmed).toEqual(["/repo/worktree"]);
    const snapshots = await Effect.runPromise(adapter.listSnapshots());
    expect(snapshots.map((snapshot) => snapshot.ref.externalSessionId)).toEqual([
      summary.externalSessionId,
    ]);
  });

  test("reports the prompt suggestion of a turn after its turn end", async () => {
    const { adapter, changes, fake } = await prepareAdapter();
    const { externalSessionId } = await startSession(adapter);
    const ref = {
      ...antigravityWorkspace1Scope,
      workingDirectory: "/repo/worktree",
      externalSessionId,
    };
    await Effect.runPromise(
      adapter.sendUserMessage({
        ...ref,
        sessionScope,
        parts: [{ kind: "text", text: "Fix the bug" }],
        delivery: "new_turn",
      }),
    );
    const prompt = await fake.waitForPrompts(1);
    await prompt.client.notify(methods.client.session.update, {
      sessionId: externalSessionId,
      update: {
        sessionUpdate: "prompt_suggestions_update",
        suggestions: [{ prompt: [{ type: "text", text: "Run the tests" }] }],
      },
    });
    prompt.respond({ stopReason: "end_turn" });
    await new Promise((resolve) => setImmediate(resolve));

    const turnEnd = changes.findIndex(
      (change) => change.type === "transcript_event" && change.event.type === "session_idle",
    );
    const predictions = changes.flatMap((change, index) =>
      change.type === "composer_prediction" ? [{ index, change }] : [],
    );
    expect(predictions).toHaveLength(1);
    expect(predictions[0]?.index).toBeGreaterThan(turnEnd);
    expect(predictions[0]?.change).toEqual({
      type: "composer_prediction",
      ref: expect.objectContaining(ref),
      text: "Run the tests",
    });
  });

  test("forks a side chat after the last tool and an ordinary session at the reply", async () => {
    const { adapter, fake } = await prepareAdapter();
    const { externalSessionId } = await startSession(adapter);
    const target = {
      ...antigravityWorkspace1Scope,
      workingDirectory: "/repo/worktree",
      externalSessionId,
      sessionScope,
    };
    const send = (text: string) =>
      Effect.runPromise(
        adapter.sendUserMessage({
          ...target,
          parts: [{ kind: "text", text }],
          delivery: "new_turn",
        }),
      );
    await send("Check the color");
    const prompt = await fake.waitForPrompts(1);
    const notify = (update: SessionUpdate) =>
      prompt.client.notify(methods.client.session.update, { sessionId: externalSessionId, update });
    await notify({
      sessionUpdate: "agent_message_chunk",
      messageId: "text",
      content: { type: "text", text: "I will check it." },
    });
    await notify({
      sessionUpdate: "cursor_update",
      cursorId: "after-text",
      anchor: { type: "agent_message", messageId: "text", position: "after" },
      capabilities: { fork: {} },
    });
    await notify({
      sessionUpdate: "tool_call",
      toolCallId: "check",
      title: "cat color",
      name: "run_command",
      kind: "execute",
      status: "completed",
      rawInput: { CommandLine: "cat color" },
      rawOutput: { output: "blue", exit_code: 0 },
    });
    prompt.respond({ stopReason: "end_turn" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await send("Continue");
    const active = await fake.waitForPrompts(2);
    const history = await Effect.runPromise(
      adapter.queries.loadSessionHistory({
        ...target,
        runtimePolicy: { kind: "antigravity" },
      }),
    );
    const boundary = sideChatTurnBoundary(history, [], true);
    const select = () =>
      Effect.runPromise(
        adapter.sideChatFork({
          ...target,
          lastCompleted: boundary.lastCompleted,
          completedTurnEndId: boundary.completedTurnEndId,
          runtimeProfileId: "antigravity",
          active: true,
          acceptedMessageId: boundary.acceptedMessageId!,
        }),
      );
    expect(await select()).toBeNull();
    await notify({
      sessionUpdate: "cursor_update",
      cursorId: "after-tool",
      anchor: { type: "tool_call", toolCallId: "check", position: "after" },
      capabilities: { fork: {} },
    });
    const selection = await select();
    expect(selection).not.toBeNull();
    const fork = { ...target, parentExternalSessionId: externalSessionId, systemPrompt: "Help." };
    await Effect.runPromise(adapter.forkSession({ ...fork, ...selection }));
    expect(fake.forked[0]?.cursorId).toBe("after-tool");
    const toolFork = await Effect.runPromise(
      Effect.flip(
        adapter.forkSession({
          ...fork,
          forkPoint: { messageId: boundary.completedTurnEndId! },
        }),
      ),
    );
    expect(toolFork.message).toContain("cannot fork at this reply");
    await notify({ sessionUpdate: "cursor_update", cursorId: "after-tool", capabilities: null });
    const stale = await Effect.runPromise(
      Effect.flip(adapter.forkSession({ ...fork, ...selection })),
    );
    expect(stale.message).toContain("can no longer fork at this turn");
    expect(fake.forked).toHaveLength(1);
    fake.settings.forkId = "fork-2";
    await Effect.runPromise(adapter.forkSession({ ...fork, forkPoint: boundary.lastCompleted }));
    expect(fake.forked[1]?.cursorId).toBe("after-text");
    active.respond({ stopReason: "end_turn" });
  });

  test("lists the command list and the skills of a session directory in the runtime catalog", async () => {
    const { adapter, fake } = await prepareAdapter();
    const summary = await startSession(adapter);
    const sent = Effect.runPromise(
      adapter.sendUserMessage({
        ...antigravityWorkspace1Scope,
        workingDirectory: "/repo/worktree",
        externalSessionId: summary.externalSessionId,
        sessionScope,
        parts: [{ kind: "text", text: "Hello" }],
        delivery: "new_turn",
      }),
    );
    const prompt = await fake.waitForPrompts(1);
    await prompt.client.notify(methods.client.session.update, {
      sessionId: summary.externalSessionId,
      update: {
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "plan", description: "Plan the work." },
          { name: "clean-code", description: "Coding standards." },
        ],
      },
    });
    prompt.respond({ stopReason: "end_turn" });
    await sent;

    const commands = await Effect.runPromise(
      adapter.queries.loadRuntimeCatalog({
        ...antigravityWorkspace1Scope,
        workingDirectory: "/repo/worktree",
      }),
    );
    expect(commands.slashCommands).toEqual({
      status: "available",
      catalog: {
        commands: [
          {
            id: "antigravity:plan",
            trigger: "plan",
            title: "/plan",
            description: "Plan the work.",
            source: "command",
            hints: [],
          },
          {
            id: "antigravity:clean-code",
            trigger: "clean-code",
            title: "/clean-code",
            description: "Coding standards.",
            source: "skill",
            hints: [],
          },
        ],
      },
    });
    // Antigravity lists its skills as commands, so `$` offers the same skills.
    expect(commands.skills).toEqual({
      status: "available",
      catalog: {
        skills: [
          {
            id: "clean-code",
            name: "clean-code",
            path: "clean-code",
            title: "clean-code",
            description: "Coding standards.",
          },
        ],
      },
    });
  });

  test("lists the newest command list of a live session in the directory, and drops a released one", async () => {
    const { adapter, fake } = await prepareAdapter();
    const startWithCommands = async (name: string) => {
      fake.updatesOnConfig.splice(0, fake.updatesOnConfig.length, {
        sessionUpdate: "available_commands_update",
        availableCommands: [{ name, description: `${name} command.` }],
      });
      return Effect.runPromise(
        adapter.startSession({
          ...antigravityWorkspace1Scope,
          workingDirectory: "/repo/worktree",
          sessionScope,
          systemPrompt: "Help.",
          model: { runtimeKind: "antigravity", providerId: "antigravity", modelId: "gemini-pro" },
        }),
      );
    };
    const catalogIds = async () => {
      const catalog = await Effect.runPromise(
        adapter.queries.loadRuntimeCatalog({
          ...antigravityWorkspace1Scope,
          workingDirectory: "/repo/worktree",
        }),
      );
      const slashCommands = catalog.slashCommands;
      return slashCommands?.status === "available"
        ? slashCommands.catalog.commands.map((command) => command.id)
        : null;
    };
    await startWithCommands("first");
    const second = await startWithCommands("second");
    expect(await catalogIds()).toEqual(["antigravity:second"]);

    await Effect.runPromise(
      adapter.releaseSession({
        ...antigravityWorkspace1Scope,
        workingDirectory: "/repo/worktree",
        externalSessionId: second.externalSessionId,
      }),
    );

    expect(await catalogIds()).toEqual(["antigravity:first"]);
  });

  test("lists the command list that Antigravity sends just after it reopens a session", async () => {
    const { adapter, fake } = await prepareAdapter();
    fake.sessions.push({ sessionId: "saved-1", cwd: "/repo/worktree" });
    fake.updatesAfterLoad.push({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "goal", description: "Work toward a goal." }],
    });

    await Effect.runPromise(
      adapter.resumeSession({
        ...antigravityWorkspace1Scope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "saved-1",
        sessionScope,
        systemPrompt: "Help.",
        resumeMode: "reattach",
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    const catalog = await Effect.runPromise(
      adapter.queries.loadRuntimeCatalog({
        ...antigravityWorkspace1Scope,
        workingDirectory: "/repo/worktree",
      }),
    );
    const slashCommands = catalog.slashCommands;
    expect(
      slashCommands?.status === "available"
        ? slashCommands.catalog.commands.map((command) => command.id)
        : null,
    ).toEqual(["antigravity:goal"]);
  });

  test("reports a failed publication as a fault of the session", async () => {
    const { adapter, changes } = await prepareAdapter({ failPublication: true });

    const failure = await Effect.runPromise(Effect.flip(startEffect(adapter)));

    expect(failure.message).toContain("Publish failed.");
    // The failed start then removes the session that it could not publish.
    expect(changes.map((change) => change.type)).toEqual(["fault", "session_removed"]);
    expect(changes[0]).toMatchObject({ type: "fault", message: "Publish failed." });
  });

  test("generates a JSON answer with the JSON Schema in the instructions", async () => {
    const { adapter, fake } = await prepareAdapter();

    const generation = Effect.runPromise(
      adapter.textGeneration.generateJson({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        repoPath: "/repo",
        model: { runtimeKind: "antigravity", providerId: "antigravity", modelId: "gemini" },
        instructions: "Name it.",
        prompt: "A task",
        answerSchema: z.strictObject({ title: z.string() }),
      }),
    );
    const prompt = await fake.waitForPrompts(1);
    expect(fake.created[0]?._meta).toEqual({
      antigravity: { systemPrompt: { append: expect.stringContaining('"title"') } },
    });
    await prompt.client.notify(methods.client.session.update, {
      sessionId: prompt.params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: '```json\n{"title":"Fix login"}\n```' },
      },
    });
    prompt.respond({ stopReason: "end_turn" });

    expect(await generation).toEqual({ title: "Fix login" });
  });

  test("closes a released session and releases the file search of its directory", async () => {
    const { adapter, fake, released } = await prepareAdapter();
    const summary = await startSession(adapter);
    const ref = {
      ...antigravityWorkspace1Scope,
      workingDirectory: "/repo/worktree",
      externalSessionId: summary.externalSessionId,
    };

    await Effect.runPromise(adapter.releaseSession(ref));

    expect(fake.closed).toEqual([summary.externalSessionId]);
    expect(released).toEqual(["/repo/worktree"]);
    expect(await Effect.runPromise(adapter.listSnapshots())).toEqual([]);
  });

  test("reopens a saved session only in its saved directory, and releases the file search of a failed open", async () => {
    const { adapter, fake, released } = await prepareAdapter();
    fake.sessions.push({ sessionId: "saved-1", cwd: "/other" });

    const wrongDirectory = await Effect.runPromise(Effect.flip(resume(adapter, "saved-1")));

    expect(wrongDirectory.message).toContain("belongs to '/other'");
    expect(fake.loaded).toEqual([]);
    expect(released).toEqual(["/repo/worktree"]);
  });

  test("reopens a session that got no message, which Antigravity does not list", async () => {
    const { adapter, fake } = await prepareAdapter();
    const { externalSessionId } = await startSession(adapter);
    await Effect.runPromise(
      adapter.releaseSession({
        ...antigravityWorkspace1Scope,
        workingDirectory: "/repo/worktree",
        externalSessionId,
      }),
    );

    const reopened = await Effect.runPromise(resume(adapter, externalSessionId));

    expect(fake.sessions).toEqual([]);
    expect(fake.loaded.map((load) => load.sessionId)).toEqual([externalSessionId]);
    expect(reopened.externalSessionId).toBe(externalSessionId);
  });

  test("sets the session mode of the runtime setting when a session starts and reopens", async () => {
    const { adapter, fake, setting } = await prepareAdapter({ sessionMode: "accept-edits" });
    const { externalSessionId } = await startSession(adapter);
    setting.mode = "auto";
    await Effect.runPromise(
      adapter.releaseSession({
        ...antigravityWorkspace1Scope,
        workingDirectory: "/repo/worktree",
        externalSessionId,
      }),
    );
    await Effect.runPromise(resume(adapter, externalSessionId));

    expect(fake.modes.map(({ sessionId, value }) => [sessionId, value])).toEqual([
      [externalSessionId, "accept-edits"],
      [externalSessionId, "auto"],
    ]);
  });

  test("runs a bypass session in auto and approves each request without asking", async () => {
    const { adapter, fake } = await prepareAdapter({ sessionMode: "bypass-permissions" });
    const { externalSessionId } = await startSession(adapter);
    const sent = Effect.runPromise(
      adapter.sendUserMessage({
        ...antigravityWorkspace1Scope,
        workingDirectory: "/repo/worktree",
        externalSessionId,
        sessionScope,
        parts: [{ kind: "text", text: "Delete the build folder" }],
        delivery: "new_turn",
      }),
    );
    const prompt = await fake.waitForPrompts(1);

    const reply = await prompt.client.request(methods.client.session.requestPermission, {
      sessionId: externalSessionId,
      toolCall: { toolCallId: "rm-1", kind: "execute", title: "rm -rf build" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    prompt.respond({ stopReason: "end_turn" });
    await sent;

    expect(fake.modes.map(({ value }) => value)).toEqual(["auto"]);
    expect(reply.outcome).toEqual({ outcome: "selected", optionId: "allow" });
    const snapshot = await Effect.runPromise(adapter.listSnapshots());
    expect(snapshot.flatMap((entry) => entry.pendingApprovals ?? [])).toEqual([]);
  });

  test("runs a goal as /goal, shows its state, and clears it with the stop message", async () => {
    const { adapter, fake } = await prepareAdapter();
    const { externalSessionId } = await startSession(adapter);
    const target = {
      ...antigravityWorkspace1Scope,
      workingDirectory: "/repo/worktree",
      externalSessionId,
    };
    const goal = (command: Parameters<typeof adapter.controlGoal>[0]["command"]) =>
      Effect.runPromise(adapter.controlGoal({ ...target, sessionScope, command }));
    const snapshotGoal = async () =>
      (await Effect.runPromise(adapter.listSnapshots())).find(
        (snapshot) => snapshot.ref.externalSessionId === externalSessionId,
      )?.goal;
    const reply = async (
      prompt: Awaited<ReturnType<typeof fake.waitForPrompts>>,
      textReply: string,
    ) => {
      await prompt.client.notify(methods.client.session.update, {
        sessionId: externalSessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: textReply },
        },
      });
      prompt.respond({ stopReason: "end_turn" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    };

    expect(await goal({ kind: "set", objective: "Ship it" })).toEqual({
      type: "command_accepted",
      commandName: "goal",
    });
    const setPrompt = await fake.waitForPrompts(1);
    expect(setPrompt.params.prompt).toEqual([{ type: "text", text: "/goal Ship it" }]);
    expect(await snapshotGoal()).toEqual({ objective: "Ship it", status: "active" });
    await reply(setPrompt, "Shipped. <!-- GOAL_COMPLETE -->");
    expect(await snapshotGoal()).toEqual({ objective: "Ship it", status: "complete" });

    // A clear of an ended goal needs no message.
    await goal({ kind: "clear" });
    expect(await snapshotGoal()).toBeUndefined();
    expect(fake.prompts).toHaveLength(1);

    await goal({ kind: "set", objective: "Ship again" });
    await reply(await fake.waitForPrompts(2), "Working.");
    expect(await snapshotGoal()).toEqual({
      objective: "Ship again",
      status: "waiting_for_message",
    });
    await goal({ kind: "clear" });
    const stopPrompt = await fake.waitForPrompts(3);
    expect(stopPrompt.params.prompt).toEqual([
      { type: "text", text: "Stop the current goal. I'll take it from here." },
    ]);
    expect(await snapshotGoal()).toEqual({
      objective: "Ship again",
      status: "waiting_for_message",
    });
    await reply(stopPrompt, "Stopped. <!-- GOAL_CANCELLED -->");
    expect(await snapshotGoal()).toBeUndefined();

    const refused = await Effect.runPromise(
      Effect.flip(adapter.controlGoal({ ...target, sessionScope, command: { kind: "pause" } })),
    );
    expect(refused.message).toBe("Antigravity cannot pause a goal.");
  });

  test("refuses to open a session in a mode that Antigravity does not offer", async () => {
    const { adapter, fake } = await prepareAdapter({ sessionMode: "auto" });
    fake.offeredModes.splice(fake.offeredModes.indexOf("auto"), 1);

    const failure = await Effect.runPromise(Effect.flip(startEffect(adapter)));

    expect(failure.message).toContain("Antigravity does not offer the session mode 'auto'.");
    expect(fake.closed).toHaveLength(1);
    expect(await Effect.runPromise(adapter.listSnapshots())).toEqual([]);
  });

  test("stops and probes the sessions of the runtime by its runtime ID until it is released", async () => {
    const { adapter, fake, runtimeSessions } = await prepareAdapter();
    const summary = await startSession(adapter);
    const target = {
      ...antigravityWorkspace1Scope,
      workingDirectory: "/repo/worktree",
      externalSessionId: summary.externalSessionId,
    };
    const sent = Effect.runPromise(
      adapter.sendUserMessage({
        ...target,
        sessionScope,
        parts: [{ kind: "text", text: "Work" }],
        delivery: "new_turn",
      }),
    );
    const prompt = await fake.waitForPrompts(1);
    prompt.respond({ stopReason: "end_turn" });
    await sent;
    // The send resolves when the prompt goes out, so the turn ends with the next answer.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const runtimeTarget = { ...target, runtimeProfileId: "antigravity" as const };
    const probe = () =>
      Effect.runPromise(runtimeSessions.operations.probeSessionStatus(runtimeTarget, runtime));
    expect(await probe()).toEqual({ supported: true, hasLiveSession: false });
    await Effect.runPromise(runtimeSessions.operations.stopSession(runtimeTarget, runtime));
    await Effect.runPromise(adapter.releaseRuntime());

    const failure = await Effect.runPromise(
      Effect.flip(runtimeSessions.operations.probeSessionStatus(runtimeTarget, runtime)),
    );
    expect(failure.message).toContain("Antigravity runtime 'runtime-1' is not running.");
  });

  test("redacts profile secrets from native ACP turn_error and refused prompts while keeping normal output", async () => {
    const secret = "agy-secret-token-999";
    const { adapter, changes, fake } = await prepareAdapter({
      redact: (text) => text.replaceAll(secret, "[REDACTED]"),
    });
    const summary = await startSession(adapter);
    const target = {
      ...antigravityWorkspace1Scope,
      workingDirectory: "/repo/worktree",
      externalSessionId: summary.externalSessionId,
    };

    // 1. Start a turn, stream normal assistant text containing the secret, and reject a steer before admission.
    await Effect.runPromise(
      adapter.sendUserMessage({
        ...target,
        sessionScope,
        parts: [{ kind: "text", text: "First" }],
        delivery: "new_turn",
      }),
    );
    const firstPrompt = await fake.waitForPrompts(1);
    await firstPrompt.client.notify(methods.client.session.update, {
      sessionId: summary.externalSessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `Model echoed ${secret}` },
      },
    });

    const steerFailurePromise = Effect.runPromise(
      Effect.flip(
        adapter.sendUserMessage({
          ...target,
          sessionScope,
          parts: [{ kind: "text", text: "Steer" }],
          delivery: "steer",
        }),
      ),
    );
    const steerPrompt = await fake.waitForPrompts(2);
    steerPrompt.respond(RequestError.internalError(undefined, `Auth failed with ${secret}`));
    const refused = await steerFailurePromise;
    expect(refused).toBeInstanceOf(AgentSessionMessageRejectedError);
    expect(refused.message).toContain("[REDACTED]");
    expect(refused.message).not.toContain(secret);

    // 2. Fail the admitted prompt and verify turn_error and history redact the secret while normal output stays intact.
    firstPrompt.respond(RequestError.internalError(undefined, `Upstream rejected ${secret}`));
    await new Promise((resolve) => setTimeout(resolve, 20));

    const events = changes.flatMap((change) =>
      change.type === "transcript_event" ? [change.event] : [],
    );
    const turnError = events.find((event) => event.type === "turn_error");
    expect(turnError?.type).toBe("turn_error");
    if (turnError?.type === "turn_error") {
      expect(turnError.message).toContain("[REDACTED]");
      expect(turnError.message).not.toContain(secret);
    }
    const history = await Effect.runPromise(
      adapter.queries.loadSessionHistory({
        ...target,
        runtimePolicy: { kind: "antigravity" },
        sessionScope,
      }),
    );
    expect(history.some((entry) => entry.role === "assistant" && entry.text.includes(secret))).toBe(
      true,
    );

    // 3. ACP request errors returned to callers (e.g., model selection) also redact the secret.
    fake.refusedConfigValues.add(secret);
    const modelError = await Effect.runPromise(
      Effect.flip(
        adapter.updateSessionModel({
          ...target,
          sessionScope,
          model: { providerId: "antigravity", modelId: secret },
        }),
      ),
    );
    expect(modelError.message).toContain("[REDACTED]");
    expect(modelError.message).not.toContain(secret);
  });
});
