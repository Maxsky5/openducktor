import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { describe, expect, spyOn, test } from "bun:test";
import * as realClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  type ClaudePolicyFields,
  formatModelMention,
  MODEL_DELEGATION_GUIDANCE,
  type SubagentBinding,
  isOdtWorkflowDesignerApprovalToolName,
  ODT_BROWSER_TOOL_NAMES,
  ODT_HTML_PREVIEW_TOOL_NAME,
  ODT_MCP_TOOL_NAMES,
  ODT_EVERY_SESSION_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  toClaudeOdtToolId,
} from "@openducktor/contracts";
import type { AgentEvent, AgentModelSelection, AgentRole } from "@openducktor/core";
import { normalizePathForComparison } from "@openducktor/path-support";
import { Effect } from "effect";
import { z } from "zod";
import type { HostOperationErrorAggregate } from "../../effect/host-errors";
import { createArtifactRuntimeDistribution } from "../runtimes/runtime-distribution";
import {
  buildClaudeAgentSdkBaseOptions,
  buildClaudeAgentSdkOptions,
  CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS_ENV,
  CLAUDE_CODE_RESUME_INTERRUPTED_TURN_ENV,
  CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS_ENV,
} from "./claude-agent-sdk-options";
import { AsyncInputQueue } from "./claude-agent-sdk-queue";
import { handleClaudeSdkMessage } from "./claude-agent-sdk-events";
import {
  type ClaudeEventSession,
  claudeSubagentEventSession,
} from "./claude-agent-sdk-event-session";
import { claudeSdkMessageFixture } from "./claude-agent-sdk-test-messages";
import type {
  ClaudeSessionContext,
  ClaudeSessionInput,
  ClaudeToolInput,
  CreateClaudeAgentSdkServiceInput,
} from "./claude-agent-sdk-types";

const createSession = (role: AgentRole = "build"): ClaudeSessionContext => ({
  acceptedUserMessages: [],
  transcriptEnvironment: {},
  checkoutPath: process.cwd(),
  activeSdkUserTurnCount: 0,
  abortController: new AbortController(),
  activity: "idle",
  externalSessionId: "session-1",
  input: {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "claude",
    workingDirectory: process.cwd(),
    runtimePolicy: { kind: "claude" },
    sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role },
    systemPrompt: "Build",
  },
  model: undefined,
  pendingApprovals: new Map(),
  pendingQuestions: new Map(),
  pendingUserMessageAdmissions: new Map(),
  unreadSteeredUserMessages: new Map(),
  toolDenialsByCallId: new Map(),
  pendingUserTurnCount: 0,
  queue: new AsyncInputQueue(),
  runtimeId: "claude-runtime-1",
  startedAt: "2026-06-25T20:00:00.000Z",
  summary: {
    externalSessionId: "session-1",
    runtimeKind: "claude",
    workingDirectory: process.cwd(),
    sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role },
    startedAt: "2026-06-25T20:00:00.000Z",
    status: "starting",
  },
  streamAssistantMessageOrdinal: 0,
  streamAssistantMessageIdsByBlockIndex: new Map(),
  subagentMessageIdsByTaskId: new Map(),
  subagentTaskIdsByToolUseId: new Map(),
  toolEndedAtMsByCallId: new Map(),
  toolInputsByCallId: new Map(),
  toolMessageIdsByCallId: new Map(),
  toolNamesByCallId: new Map(),
  toolStartedAtMsByCallId: new Map(),
  todosById: new Map(),
});

const createRepositorySession = (): ClaudeSessionContext => {
  const session = createSession();
  session.input = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "claude",
    workingDirectory: process.cwd(),
    runtimePolicy: { kind: "claude" },
    sessionScope: { kind: "repository", workspaceId: "workspace-1" },
    systemPrompt: "Help with this repository",
  };
  session.summary = {
    externalSessionId: "session-1",
    runtimeKind: "claude",
    workingDirectory: process.cwd(),
    sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
    startedAt: "2026-06-25T20:00:00.000Z",
    status: "starting",
  };
  return session;
};

const createServiceInput = (events?: {
  backgroundFailures?: HostOperationErrorAggregate[];
  onBackgroundFailure?: () => void;
  resolvedBridgeWorkspaceIds?: string[];
}): CreateClaudeAgentSdkServiceInput => ({
  claudeExecutablePath: process.execPath,
  resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
  composerPredictionsEnabled: () => false,
  launchPolicy: {
    resolve: () => Effect.succeed({}),
  },
  onBackgroundFailure: (failure) =>
    Effect.sync(() => {
      events?.backgroundFailures?.push(failure);
      events?.onBackgroundFailure?.();
    }),
  resolveCheckoutPath: () => Effect.succeed(process.cwd()),
  resolveMcpBridgeConnection: (workspaceId) => {
    events?.resolvedBridgeWorkspaceIds?.push(workspaceId);
    return Effect.succeed({
      workspaceId: "workspace-1",
      hostUrl: "http://127.0.0.1:1",
      hostToken: "bridge-secret-value",
    });
  },
  processEnv: {
    ANTHROPIC_API_KEY: "secret",
    GITHUB_TOKEN: "secret",
    HOME: "/Users/openducktor-test",
    ODT_HOST_TOKEN: "host-control-secret",
    ODT_HOST_TOKEN_FILE: "/tmp/inherited-host-token",
    OPENDUCKTOR_APP_TOKEN: "app-control-secret",
    PATH: "/usr/bin",
    VITE_ODT_BROWSER_AUTH_TOKEN: "browser-control-secret",
  },
  runtimeDistribution: createArtifactRuntimeDistribution({
    mcpLauncher: {
      kind: "executable",
      executablePath: process.execPath,
    },
  }),
  toolDiscovery: {
    discoverTool: () => Effect.die("unused"),
    resolveTool: () => Effect.die("unused"),
    resolveToolPath: () => Effect.succeed(process.execPath),
    validateToolPath: () => Effect.die("unused"),
  },
});

const buildOptions = async (
  session: ClaudeSessionContext,
  events?: {
    resolvedBridgeWorkspaceIds?: string[];
    emitted?: AgentEvent[];
    now?: () => string;
  },
  claudePolicy?: ClaudePolicyFields | null,
  sessionOptions: Partial<realClaudeSdk.Options> = {},
  preserveNativeSettings = false,
) => {
  events?.resolvedBridgeWorkspaceIds?.push(session.input.workspaceId);
  const request: Parameters<typeof buildClaudeAgentSdkOptions>[0] = {
    input: session.input,
    session,
    resolvedDependencies: {
      claudeExecutablePath: process.execPath,
      mcpBridgeConnection: {
        workspaceId: "workspace-1",
        hostUrl: "http://127.0.0.1:1",
        hostToken: "bridge-secret-value",
      },
      mcpCommand: [process.execPath],
    },
    serviceInput: createServiceInput(events),
    now: events?.now ?? (() => "2026-06-25T20:00:00.000Z"),
    randomId: () => "id",
    emit: (_session, event) => events?.emitted?.push(event),
    sessionOptions,
    preserveNativeSettings,
  };
  if (claudePolicy !== undefined) request.claudePolicy = claudePolicy;
  return (await buildClaudeAgentSdkOptions(request)).options;
};

const captureSdkLaunchArgs = (options: realClaudeSdk.Options): string[] => {
  const launchArgs: string[] = [];
  const warningOptions: unknown[] = [];
  const stopBeforeSpawn = new Error("Stopped before creating a Claude process");
  const emitWarning = spyOn(process, "emitWarning").mockImplementation((_warning, options) => {
    warningOptions.push(options);
  });
  try {
    expect(() =>
      realClaudeSdk.query({
        prompt: "Inspect native permission inheritance",
        options: {
          ...options,
          spawnClaudeCodeProcess: ({ args }) => {
            launchArgs.push(...args);
            throw stopBeforeSpawn;
          },
        },
      }),
    ).toThrow(stopBeforeSpawn);
  } finally {
    emitWarning.mockRestore();
  }
  // The SDK says that bypassPermissions never calls canUseTool, but Claude Code still asks
  // before a dangerous rm command in that mode.
  expect(warningOptions).toEqual(
    options.permissionMode === "bypassPermissions"
      ? [{ code: "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED" }]
      : [],
  );
  return launchArgs;
};

const preToolUseHook = async (
  options: realClaudeSdk.Options,
  input: {
    permissionMode: string;
    toolInput: ClaudeToolInput;
    toolName: string;
  },
) => {
  const hook = options.hooks?.PreToolUse?.[0]?.hooks[0];
  if (!hook) {
    throw new Error("Expected Claude SDK options to register a PreToolUse hook.");
  }
  return hook(
    {
      hook_event_name: "PreToolUse",
      session_id: "session-1",
      transcript_path: "/tmp/session-1.jsonl",
      cwd: options.cwd ?? process.cwd(),
      permission_mode: input.permissionMode,
      tool_name: input.toolName,
      tool_input: input.toolInput,
      tool_use_id: "tool-use-1",
    },
    "tool-use-1",
    { signal: new AbortController().signal },
  );
};

test.each(["root", "nested subagent"] as const)(
  "%s tool leaves preparation at SDK input completion and times only execution",
  async (owner) => {
    const session = createSession();
    let target: ClaudeEventSession = session;
    if (owner === "nested subagent") {
      session.subagentAgentIdsByToolUseId = new Map([["outer-tool", "outer-agent"]]);
      const outer = claudeSubagentEventSession(session, "outer-tool");
      if (!outer) throw new Error("Expected outer subagent.");
      outer.subagentAgentIdsByToolUseId = new Map([["inner-tool", "inner-agent"]]);
      const inner = claudeSubagentEventSession(outer, "inner-tool");
      if (!inner) throw new Error("Expected nested subagent.");
      target = inner;
    }
    const events: AgentEvent[] = [];
    let timestamp = "2026-06-25T20:00:00.000Z";
    const options = await buildOptions(session, { emitted: events, now: () => timestamp });
    const send = (message: ReturnType<typeof claudeSdkMessageFixture>) =>
      handleClaudeSdkMessage({
        session: target,
        message,
        timestamp,
        modelSelection: (model) => ({
          providerId: "claude",
          modelId: model,
          runtimeKind: "claude",
        }),
        emit: (event) => events.push(event),
      });
    const lastTool = () =>
      events.findLast((event) => event.type === "assistant_part" && event.part.kind === "tool");
    send(
      claudeSdkMessageFixture({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "call-1", name: "Bash", input: {} },
        },
      }),
    );
    timestamp = "2026-06-25T20:00:10.000Z";
    send(
      claudeSdkMessageFixture({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: '{"command":"sleep 1"}' },
        },
      }),
    );
    send(
      claudeSdkMessageFixture({
        type: "stream_event",
        event: { type: "content_block_stop", index: 0 },
      }),
    );
    expect(lastTool()).toMatchObject({ part: { status: "running", inputStreaming: false } });
    const hookInput: Omit<realClaudeSdk.PreToolUseHookInput, "hook_event_name"> = {
      session_id: session.externalSessionId,
      transcript_path: "/tmp/session-1.jsonl",
      cwd: process.cwd(),
      tool_name: "Bash",
      tool_use_id: "call-1",
      tool_input: { command: "sleep 1", timeout: 1000 },
    };
    if (owner === "nested subagent") hookInput.agent_id = "inner-agent";
    timestamp = "2026-06-25T20:00:20.000Z";
    const post = options.hooks?.PostToolUse?.[0]?.hooks[0];
    if (!post) throw new Error("Expected native completion hook.");
    const signal = new AbortController().signal;
    expect(lastTool()).toMatchObject({
      externalSessionId: target.externalSessionId,
      part: { callId: "call-1", status: "running", inputStreaming: false },
    });
    const running = lastTool();
    if (running?.type !== "assistant_part") throw new Error("Expected running tool.");
    expect(running.part).not.toHaveProperty("startedAtMs");
    send(
      claudeSdkMessageFixture({
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "call-1", name: "Bash", input: hookInput.tool_input }],
        },
      }),
    );
    expect(lastTool()).toMatchObject({ part: { status: "running", input: hookInput.tool_input } });
    timestamp = "2026-06-25T20:00:30.000Z";
    await post(
      { ...hookInput, hook_event_name: "PostToolUse", duration_ms: 1200, tool_response: "Done" },
      "call-1",
      { signal },
    );
    timestamp = "2026-06-25T20:00:32.000Z";
    send(
      claudeSdkMessageFixture({
        type: "tool_progress",
        tool_use_id: "call-1",
        tool_name: "Bash",
        elapsed_time_seconds: 1,
      }),
    );
    send(
      claudeSdkMessageFixture({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "call-1", content: "Done" }],
        },
      }),
    );
    expect(lastTool()).toMatchObject({
      externalSessionId: target.externalSessionId,
      part: {
        status: "completed",
        startedAtMs: Date.parse("2026-06-25T20:00:28.800Z"),
        endedAtMs: Date.parse("2026-06-25T20:00:30.000Z"),
      },
    });
    session.abortController.abort();
  },
);

test.each(["repository", "workflow"] as const)(
  "model-only attachment preserves native settings for %s sessions",
  async (kind) => {
    const session = kind === "repository" ? createRepositorySession() : createSession("spec");
    const { options } = await buildClaudeAgentSdkOptions({
      input: session.input,
      session,
      preserveNativeSettings: true,
      sessionOptions: { resume: "session-1" },
      serviceInput: createServiceInput(),
      now: () => "2026-09-20T00:00:00.000Z",
      randomId: () => "id",
      emit: () => {},
      resolvedDependencies: {
        claudeExecutablePath: process.execPath,
        mcpBridgeConnection: {
          workspaceId: "workspace-1",
          hostUrl: "http://127.0.0.1:1",
          hostToken: "test-token",
        },
        mcpCommand: [process.execPath],
      },
    });
    expect(options.resume).toBe("session-1");
    expect(options).not.toHaveProperty("systemPrompt");
    expect(options).not.toHaveProperty("permissionMode");
    expect(options).not.toHaveProperty("allowDangerouslySkipPermissions");
    expect(options).not.toHaveProperty("model");
    expect(options).not.toHaveProperty("title");
    expect(options).not.toHaveProperty("forkSession");
    expect(options.env?.[CLAUDE_CODE_RESUME_INTERRUPTED_TURN_ENV]).toBeUndefined();
    expect(options.hooks?.PreToolUse).toHaveLength(1);
    session.abortController.abort();
  },
);

test("a materialized repository fork replaces the source directory prompt without a custom role", async () => {
  const session = createRepositorySession();
  const destination = join(process.cwd(), "fork-destination");
  const { options } = await buildClaudeAgentSdkOptions({
    input: {
      ...session.input,
      parentExternalSessionId: "source-session",
      forkPoint: { messageId: "completed-reply" },
      workingDirectory: destination,
      systemPrompt: "",
    },
    session,
    claudePolicy: {},
    sessionOptions: { resume: "bounded-child-session" },
    serviceInput: createServiceInput(),
    now: () => "2026-10-22T10:00:00.000Z",
    randomId: () => "id",
    emit: () => {},
    resolvedDependencies: {
      claudeExecutablePath: process.execPath,
      mcpBridgeConnection: {
        workspaceId: "workspace-1",
        hostUrl: "http://127.0.0.1:1",
        hostToken: "token",
      },
      mcpCommand: [process.execPath],
    },
  });
  expect(options.systemPrompt).toEqual({
    type: "preset",
    preset: "claude_code",
    append: expect.stringContaining(`cwd set to ${destination}`),
  });
  session.abortController.abort();
});

describe("Claude subagents of a Codex session", () => {
  const delegated = (readOnly = false) => {
    const session = createRepositorySession();
    const binding: SubagentBinding = {
      rolePolicy: { tools: ["odt_get_subagent"], readOnly },
      mcpTools: ["odt_get_subagent"],
      native: [
        {
          kind: "codex",
          policy: {
            sandboxMode: "workspace-write",
            commandNetworkAccess: false,
            approvalPolicy: "on-request",
            approvalsReviewer: "auto_review",
            approvalsReviewerApplies: true,
          },
        },
        {
          kind: "claude",
          policy: { permissions: { deny: ["Read(.env)"] }, toolAvailability: { Grep: false } },
        },
      ],
    };
    session.input.sessionScope = {
      ...session.input.sessionScope,
      subagent: { subagentId: "review", binding },
    };
    return session;
  };
  const denied = { hookSpecificOutput: { permissionDecision: "deny" } };
  test.each(["default", "acceptEdits", "bypassPermissions", "auto"] as const)(
    "a writable child uses Claude's %s settings and only the permitted tools",
    async (permissionMode) => {
      const session = delegated();
      try {
        const options = await buildOptions(
          session,
          undefined,
          {
            permissionMode,
            toolAvailability: { Grep: false },
            permissions: { ask: ["Read(.env)"], allow: ["Bash(ls)"] },
            sandbox: { enabled: false },
          },
          { resume: session.externalSessionId },
        );
        expect(options.strictMcpConfig).toBe(true);
        expect(options.verbatimPrompts).toBe(true);
        expect(options.hooks).not.toHaveProperty("UserPromptSubmit");
        expect(options.env?.CLAUDE_CODE_TMPDIR).toBeUndefined();
        expect(options.settings).toMatchObject({
          permissions: { ask: ["Read(.env)"], allow: ["Bash(ls)"] },
        });
        expect(options.permissionMode).toBe(permissionMode);
        expect(options.sandbox).toMatchObject({ enabled: false });
        const call = (toolName: string, toolInput: ClaudeToolInput = {}) =>
          preToolUseHook(options, { toolName, toolInput, permissionMode });
        expect(await call("Write", { file_path: "src/new.ts" })).toEqual({});
        expect(await call("Bash", { command: "ls" })).toEqual({});
        expect(await call("Grep")).toMatchObject(denied);
        expect(await call("mcp__openducktor__odt_create_task")).toMatchObject(denied);
        expect(await call("mcp__openducktor_workflows__odt_list_workflows")).toMatchObject(denied);
        expect(await call("mcp__other__odt_get_subagent")).toMatchObject(denied);
        expect(await call("mcp__openducktor__odt_get_subagent")).toMatchObject({
          hookSpecificOutput: { permissionDecision: "allow" },
        });
      } finally {
        session.abortController.abort();
      }
    },
  );
  test.each(["default", "dontAsk"] as const)(
    "a delegated cold change keeps its instructions and trusted MCP calls in %s mode",
    async (permissionMode) => {
      const session = delegated(true);
      try {
        const options = await buildOptions(
          session,
          undefined,
          { permissionMode },
          { resume: session.externalSessionId },
          true,
        );
        expect(options.systemPrompt).toMatchObject({
          append: expect.stringContaining("Help with this repository"),
          snapshot: false,
        });
        expect(
          await preToolUseHook(options, {
            toolName: "mcp__openducktor__odt_get_subagent",
            toolInput: {},
            permissionMode,
          }),
        ).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });
      } finally {
        session.abortController.abort();
      }
    },
  );

  test("no approval can enable edits or unsandboxed commands under a read-only parent", async () => {
    const session = delegated(true);
    try {
      const options = await buildOptions(session, undefined, {
        permissionMode: "bypassPermissions",
      });
      expect(options.tools).not.toContain("Bash");
      expect(options.env?.CLAUDE_CODE_TMPDIR).toBeUndefined();
      for (const toolName of ["Bash", "Edit", "NotebookEdit", "PowerShell", "Agent", "WebFetch"])
        expect(
          await preToolUseHook(options, {
            toolName,
            toolInput: {},
            permissionMode: "bypassPermissions",
          }),
        ).toMatchObject(denied);
    } finally {
      session.abortController.abort();
    }
  });
  test("a read-only child cannot use file tools to read outside the checkout", async () => {
    const session = delegated(true);
    const root = await mkdtemp(join(tmpdir(), "child-read-"));
    const cwd = join(root, "checkout");
    await mkdir(cwd);
    session.input.workingDirectory = cwd;
    session.checkoutPath = cwd;
    try {
      await fsPromises.symlink(root, join(cwd, "exit"), "junction");
      await fsPromises.writeFile(join(root, "private"), "outside");
      await fsPromises.writeFile(join(cwd, "app"), "inside");
      const options = await buildOptions(session);
      const call = (toolName: string, toolInput: ClaudeToolInput) =>
        preToolUseHook(options, { toolName, toolInput, permissionMode: "bypassPermissions" });
      expect(await call("Read", { file_path: "app" })).toEqual({});
      expect(await call("Read", { file_path: "../private" })).toMatchObject(denied);
      expect(await call("Glob", { path: "exit", pattern: "*" })).toMatchObject(denied);
      expect(await call("TodoWrite", {})).toMatchObject(denied);
    } finally {
      session.abortController.abort();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("native project settings do not prevent a read-only launch", async () => {
    const session = delegated(true);
    const project = {
      hooks: { SessionStart: [{ hooks: [{ type: "command" as const, command: "true" }] }] },
      permissions: { allow: ["Write"] },
    };
    const settings = spyOn(realClaudeSdk, "resolveSettings").mockResolvedValue({
      effective: project,
      provenance: {},
      sources: [{ source: "project", settings: project }],
    });
    try {
      const options = await buildOptions(session);
      expect(options.tools).toContain("Read");
      expect(options.tools).not.toContain("Write");
      expect(options.tools).not.toContain("Bash");
    } finally {
      settings.mockRestore();
      session.abortController.abort();
    }
  });
});

describe("buildClaudeAgentSdkBaseOptions", () => {
  test("rejects managed settings that allow enabled sandbox execution without isolation", async () => {
    const sandbox = { enabled: true, failIfUnavailable: false };
    const resolve = spyOn(realClaudeSdk, "resolveSettings").mockResolvedValue({
      effective: { sandbox },
      provenance: {},
      sources: [{ source: "managed", settings: { sandbox } }],
    });
    try {
      await expect(buildOptions(createSession(), undefined, {})).rejects.toThrow(
        "Ask your administrator",
      );
      const inherited = await buildOptions(createSession(), undefined, null);
      expect(inherited.sandbox).toBeUndefined();
    } finally {
      resolve.mockRestore();
    }
  });

  test("leaves prompt suggestions off for helper queries", () => {
    const options = buildClaudeAgentSdkBaseOptions({
      claudeExecutablePath: process.execPath,
      cwd: process.cwd(),
    });
    expect(options.promptSuggestions).toBeUndefined();
  });

  test("names OpenDucktor as the Claude Code entrypoint instead of an inherited value", () => {
    const options = buildClaudeAgentSdkBaseOptions({
      claudeExecutablePath: process.execPath,
      cwd: process.cwd(),
      processEnv: { CLAUDE_CODE_ENTRYPOINT: "claude-desktop" },
    });

    expect(options.env?.CLAUDE_CODE_ENTRYPOINT).toBe("openducktor");
  });

  test("enables session state events and sets resume switches only for an explicit request", () => {
    const normal = buildClaudeAgentSdkBaseOptions({
      claudeExecutablePath: process.execPath,
      cwd: process.cwd(),
    });
    const resume = buildClaudeAgentSdkBaseOptions({
      claudeExecutablePath: process.execPath,
      cwd: process.cwd(),
      resumeInterruptedTurn: true,
    });
    const inherited = buildClaudeAgentSdkBaseOptions({
      claudeExecutablePath: process.execPath,
      cwd: process.cwd(),
      processEnv: {
        [CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS_ENV]: "0",
        [CLAUDE_CODE_RESUME_INTERRUPTED_TURN_ENV]: "1",
        [CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS_ENV]: "1",
      },
    });

    expect(normal.env?.[CLAUDE_CODE_RESUME_INTERRUPTED_TURN_ENV]).toBeUndefined();
    expect(resume.env?.[CLAUDE_CODE_RESUME_INTERRUPTED_TURN_ENV]).toBe("1");
    expect(inherited.env?.[CLAUDE_CODE_RESUME_INTERRUPTED_TURN_ENV]).toBeUndefined();
    expect(normal.env?.[CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS_ENV]).toBe("1");
    expect(resume.env?.[CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS_ENV]).toBe("1");
    expect(inherited.env?.[CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS_ENV]).toBe("1");
    expect(normal.env?.[CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS_ENV]).toBeUndefined();
    expect(inherited.env?.[CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS_ENV]).toBeUndefined();
  });
});

describe("buildClaudeAgentSdkOptions", () => {
  test.each(["default", "acceptEdits", "dontAsk", "bypassPermissions", "auto"] as const)(
    "launches the sandbox in %s mode and still excludes tools ahead of approvals",
    async (permissionMode) => {
      const session = createRepositorySession();
      const policy: ClaudePolicyFields = {
        permissionMode,
        sandbox: { enabled: true },
        permissions: { allow: ["Read", "Artifact", "AskUserQuestion", "Agent"] },
        toolAvailability: {
          Read: false,
          Artifact: false,
          AskUserQuestion: false,
          Task: false,
          Write: true,
        },
      };
      try {
        const options = await buildOptions(session, undefined, policy);
        expect(options.disallowedTools).toEqual(["Read", "Artifact", "AskUserQuestion", "Agent"]);
        const args = captureSdkLaunchArgs(options);
        expect(args).toContain(`--permission-mode=${permissionMode}`);
        expect(args).toContain("--disallowedTools=Read,Artifact,AskUserQuestion,Agent");
        expect(options.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true });
        expect(options.allowDangerouslySkipPermissions === true).toBe(
          permissionMode === "bypassPermissions",
        );
        expect(options.tools).toEqual({ type: "preset", preset: "claude_code" });
        expect(options).not.toHaveProperty("allowedTools");
        policy.toolAvailability = {};
        const hook = options.hooks?.PreToolUse?.[0]?.hooks[0];
        if (!hook || !options.canUseTool) throw new Error("Expected native tool guards");
        for (const toolName of ["Read", "Artifact", "AskUserQuestion", "Agent", "Task"]) {
          expect(
            await hook(
              {
                hook_event_name: "PreToolUse",
                session_id: "session-1",
                transcript_path: "/tmp/transcript",
                cwd: session.input.workingDirectory,
                tool_name: toolName,
                tool_input: {},
                tool_use_id: "child-tool",
                agent_id: "child-with-explicit-tools",
                permission_mode: permissionMode,
              },
              "child-tool",
              { signal: session.abortController.signal },
            ),
          ).toMatchObject({
            hookSpecificOutput: {
              permissionDecision: "deny",
              permissionDecisionReason: `Tool ${toolName} is disabled by this session's tool settings.`,
            },
          });
          expect(
            await options.canUseTool(
              toolName,
              {},
              {
                signal: session.abortController.signal,
                toolUseID: "root-tool",
                requestId: "request-1",
              },
            ),
          ).toMatchObject({
            behavior: "deny",
            message: `Tool ${toolName} is disabled by this session's tool settings.`,
          });
        }
        expect(session.pendingApprovals.size).toBe(0);
        expect(session.pendingQuestions.size).toBe(0);
      } finally {
        session.abortController.abort();
      }
    },
  );
  test("re-enabled preferences retain mandatory read-only exclusions and reject reserved tools", async () => {
    const session = createSession("qa");
    try {
      const options = await buildOptions(session, undefined, {
        toolAvailability: { Artifact: true, Write: true, Read: false },
      });
      expect(options.disallowedTools).toContain("Read");
      expect(options.disallowedTools).toContain("Write");
      expect(options.disallowedTools).not.toContain("Artifact");
      expect(
        await preToolUseHook(options, {
          permissionMode: "bypassPermissions",
          toolName: "Write",
          toolInput: {},
        }),
      ).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
      await expect(
        buildOptions(createRepositorySession(), undefined, {
          toolAvailability: { EndConversation: false },
        }),
      ).rejects.toThrow("Enable EndConversation");
    } finally {
      session.abortController.abort();
    }
  });
  test("maps launch settings without granting tool availability or changing native rule strings", async () => {
    const session = createSession("qa");
    const policy: ClaudePolicyFields = {
      permissionMode: "auto",
      permissions: {
        allow: ["Bash(git status)", "Read(./Finance (2024)/**)", "mcp__future__*"],
        ask: ["Read"],
        deny: ["Agent(custom-agent)", "WebFetch(domain:*.example.com)"],
      },
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: false,
        allowUnsandboxedCommands: false,
        excludedCommands: [],
        filesystem: {
          allowWrite: ["./src/**", "/tmp/**", "~/cache/**"],
          denyWrite: [],
          denyRead: ["./secrets/**"],
          allowRead: [],
        },
        network: {
          allowedDomains: [],
          deniedDomains: ["*.example.com"],
          strictAllowlist: true,
          allowLocalBinding: false,
          allowUnixSockets: ["./run/socket"],
          allowAllUnixSockets: false,
        },
      },
    };
    try {
      const options = await buildOptions(session, undefined, policy);
      expect(options.permissionMode).toBe("auto");
      expect<unknown>(options.settings).toEqual({ permissions: policy.permissions });
      expect(options).not.toHaveProperty("allowedTools");
      expect(options.sandbox).toEqual({
        ...policy.sandbox,
        failIfUnavailable: true,
        filesystem: {
          ...policy.sandbox?.filesystem,
          allowWrite: [join(session.input.workingDirectory, "src/**"), "/tmp/**", "~/cache/**"],
          denyRead: [join(session.input.workingDirectory, "secrets/**")],
        },
        network: {
          ...policy.sandbox?.network,
          allowUnixSockets: [join(session.input.workingDirectory, "run/socket")],
        },
      });
      expect(policy.sandbox?.filesystem?.allowWrite?.[0]).toBe("./src/**");
      expect(options.disallowedTools).toContain("Write");
      const denied = await preToolUseHook(options, {
        permissionMode: "bypassPermissions",
        toolName: "Write",
        toolInput: { file_path: join(session.input.workingDirectory, "src/file") },
      });
      expect(denied).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    } finally {
      session.abortController.abort();
    }
  });

  test("leaves native dontAsk policy to Claude at the real SDK launch boundary", async () => {
    const workingDirectory = await mkdtemp(join(tmpdir(), "odt-claude-native-mode-"));
    const session = createRepositorySession();
    session.input.workingDirectory = workingDirectory;
    try {
      await mkdir(join(workingDirectory, ".claude"));
      await writeFile(
        join(workingDirectory, ".claude", "settings.json"),
        JSON.stringify({ permissions: { defaultMode: "dontAsk" } }),
      );
      const nativeSettings = await realClaudeSdk.resolveSettings({ cwd: workingDirectory });
      expect(nativeSettings.effective.permissions?.defaultMode).toBe("dontAsk");
      const options = await buildOptions(session, undefined, null, {
        resume: "00000000-0000-4000-8000-000000000001",
      });
      for (const field of [
        "permissionMode",
        "settings",
        "sandbox",
        "allowDangerouslySkipPermissions",
      ])
        expect(options).not.toHaveProperty(field);
      const args = captureSdkLaunchArgs(options);
      expect(args).toContain("--resume=00000000-0000-4000-8000-000000000001");
      expect(args).not.toContainEqual(expect.stringMatching(/^--permission-mode=/));
    } finally {
      session.abortController.abort();
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test.each(["fresh", "fork"] as const)(
    "leaves inherited %s approval mode to the real SDK with no native default",
    async (launch) => {
      const session = createSession("spec");
      const resolve = spyOn(realClaudeSdk, "resolveSettings").mockResolvedValue({
        effective: {},
        provenance: {},
        sources: [],
      });
      try {
        const options = await buildOptions(
          session,
          undefined,
          {},
          launch === "fork"
            ? { resume: "00000000-0000-4000-8000-000000000001", forkSession: true }
            : {},
        );
        expect(captureSdkLaunchArgs(options)).not.toContainEqual(
          expect.stringMatching(/^--permission-mode=/),
        );
        expect(options.sandbox?.failIfUnavailable).toBe(true);
        expect(options.disallowedTools).toContain("Write");
        expect(options).not.toHaveProperty("allowDangerouslySkipPermissions");
      } finally {
        resolve.mockRestore();
        session.abortController.abort();
      }
    },
  );

  test("adds delegation guidance only to repository prompts with model mentions", async () => {
    const session = createRepositorySession();
    try {
      const options = await buildOptions(session);
      const hook = options.hooks?.UserPromptSubmit?.[0]?.hooks[0];
      if (!hook) throw new Error("Missing repository prompt hook");
      const submit = (prompt: string) =>
        hook(
          {
            hook_event_name: "UserPromptSubmit",
            session_id: session.externalSessionId,
            transcript_path: "/repo/transcript.jsonl",
            cwd: session.input.workingDirectory,
            prompt,
          },
          undefined,
          { signal: session.abortController.signal },
        );
      const model = formatModelMention({
        runtimeKind: "codex",
        runtimeProfileId: "codex",
        providerId: "codex",
        modelId: "gpt-6-luna",
      });
      expect(await submit("Explain the project")).toEqual({});
      expect(await submit(`Ask ${model} for a review`)).toEqual({
        hookSpecificOutput: {
          hookEventName: "UserPromptSubmit",
          additionalContext: MODEL_DELEGATION_GUIDANCE,
        },
      });
      expect(await submit("Explain the review")).toEqual({});
    } finally {
      session.abortController.abort();
    }
  });

  test("keeps the full workspace-bound OpenDucktor catalog available for repository sessions", async () => {
    const session = createRepositorySession();
    const options = await buildOptions(session);

    expect(options).not.toHaveProperty("allowedTools");
    expect(options.disallowedTools).toBeUndefined();
    expect(options.canUseTool).toBeFunction();
    const openducktorServer = options.mcpServers?.openducktor;
    expect(openducktorServer).toMatchObject({ alwaysLoad: true, type: "stdio" });
    if (!openducktorServer || !("env" in openducktorServer)) {
      throw new Error("Expected OpenDucktor MCP server to use stdio env config.");
    }
    expect(openducktorServer.env).toMatchObject({
      ODT_WORKSPACE_ID: "workspace-1",
      ODT_HOST_URL: "http://127.0.0.1:1",
      ODT_FORBID_WORKSPACE_ID_INPUT: "true",
      ODT_RUNTIME_KIND: "claude",
      ODT_RUNTIME_SESSION_ID: session.externalSessionId,
    });
    expect(openducktorServer.env?.ODT_ALLOWED_TOOLS).toBe(ODT_MCP_TOOL_NAMES.join(","));
    expect(openducktorServer.env?.ODT_ALLOWED_TOOLS?.split(",")).toEqual(
      expect.arrayContaining(["odt_create_task", "odt_search_tasks"]),
    );
    session.abortController.abort();
  });

  test("adds the OpenDucktor MCP server without overriding inherited Claude configuration", async () => {
    const session = createSession();
    const options = await buildOptions(session);

    expect(options).not.toHaveProperty("strictMcpConfig");
    expect(Object.keys(options.mcpServers ?? {})).toEqual(["openducktor"]);
    const openducktorServer = options.mcpServers?.openducktor;
    expect(openducktorServer).toMatchObject({ alwaysLoad: true });
    if (!openducktorServer || !("env" in openducktorServer)) {
      throw new Error("Expected OpenDucktor MCP server to use stdio env config.");
    }
    const openducktorEnv = openducktorServer.env;
    const workflowAllowedTools = openducktorEnv?.ODT_ALLOWED_TOOLS;
    expect(openducktorEnv).toMatchObject({
      ODT_WORKSPACE_ID: "workspace-1",
      ODT_HOST_URL: "http://127.0.0.1:1",
      ODT_FORBID_WORKSPACE_ID_INPUT: "true",
      ODT_ALLOWED_TOOLS: expect.stringContaining("odt_read_task"),
      ODT_RUNTIME_KIND: "claude",
      ODT_RUNTIME_SESSION_ID: "session-1",
    });
    if (!workflowAllowedTools) {
      throw new Error("Expected workflow ODT tool policy in the Claude MCP environment.");
    }
    expect(workflowAllowedTools.split(",")).toEqual(
      expect.arrayContaining(["odt_create_task", "odt_search_tasks"]),
    );
    expect(openducktorEnv).not.toHaveProperty("ODT_HOST_TOKEN");
    const hostTokenFile = openducktorEnv?.ODT_HOST_TOKEN_FILE;
    if (!hostTokenFile) {
      throw new Error("Expected Claude MCP setup to create a host token file.");
    }
    expect(await readFile(hostTokenFile, "utf8")).toBe("bridge-secret-value");
    expect(JSON.stringify(options.mcpServers)).not.toContain("bridge-secret-value");
    session.abortController.abort();
    expect(options).not.toHaveProperty("managedSettings");
    expect(options.sandbox).toEqual({ failIfUnavailable: true });
    expect(options.forwardSubagentText).toBe(true);
    expect(options.includePartialMessages).toBe(true);
    expect(options).not.toHaveProperty("permissionMode");
    expect(options).not.toHaveProperty("allowedTools");
    expect(options.skills).toBe("all");
    const systemPrompt = z
      .object({ append: z.string(), preset: z.literal("claude_code") })
      .safeParse(options.systemPrompt);
    if (!systemPrompt.success) {
      throw new Error("Expected Claude Code's system prompt preset.");
    }
    expect(systemPrompt.data.preset).toBe("claude_code");
    expect(systemPrompt.data.append).toContain("Build");
    expect(systemPrompt.data.append).toContain(
      "OpenDucktor starts this Claude Code session with cwd set to",
    );
    expect(options.onUserDialog).toBeInstanceOf(Function);
    expect(options.supportedDialogKinds).toContain("ask_user_question");
    expect(options.toolConfig).toEqual({
      askUserQuestion: { previewFormat: "markdown" },
    });
    expect(options.env).toMatchObject({
      ANTHROPIC_API_KEY: "secret",
      CLAUDE_AGENT_SDK_CLIENT_APP: "openducktor",
      GITHUB_TOKEN: "secret",
      HOME: "/Users/openducktor-test",
    });
    expect(options.env).not.toHaveProperty("ODT_HOST_TOKEN");
    expect(options.env).not.toHaveProperty("ODT_HOST_TOKEN_FILE");
    expect(options.env).not.toHaveProperty("OPENDUCKTOR_APP_TOKEN");
    expect(options.env).not.toHaveProperty("VITE_ODT_BROWSER_AUTH_TOKEN");
    expect(options.pathToClaudeCodeExecutable).toBe(process.execPath);
  });

  test("does not ask Claude for subagent progress summaries, which each cost a model request", async () => {
    const session = createSession();
    const options = await buildOptions(session);
    session.abortController.abort();

    expect(options.agentProgressSummaries).toBeUndefined();
  });

  test("inherits Claude Code filesystem settings", async () => {
    const session = createSession();

    const options = await buildOptions(session);

    expect(options).not.toHaveProperty("settingSources");
    session.abortController.abort();
  });

  test("keeps workflow tool availability separate from Claude approval policy", async () => {
    const session = createSession("spec");

    const options = await buildOptions(session);

    expect(options).not.toHaveProperty("allowedTools");
    const openducktorServer = options.mcpServers?.openducktor;
    if (!openducktorServer || !("env" in openducktorServer)) {
      throw new Error("Expected OpenDucktor MCP server to use stdio env config.");
    }
    expect(openducktorServer.env?.ODT_ALLOWED_TOOLS).toBe(
      [
        "odt_read_task",
        "odt_read_task_assets",
        "odt_read_task_artifacts",
        "odt_set_task_artifact",
        "odt_delete_task_artifact",
        "odt_search_tasks",
        "odt_create_task",
        "odt_update_task",
        ODT_HTML_PREVIEW_TOOL_NAME,
        ...ODT_BROWSER_TOOL_NAMES,
        ...ODT_EVERY_SESSION_TOOL_NAMES,
      ].join(","),
    );
    session.abortController.abort();
  });

  test("names the forked session, not its parent, in the OpenDucktor MCP environment", async () => {
    const session = createSession();
    session.externalSessionId = "fork-1";
    session.parentExternalSessionId = "session-1";

    const options = await buildOptions(session, undefined, undefined, {
      resume: "session-1",
      forkSession: true,
      sessionId: "fork-1",
    });

    const openducktorServer = options.mcpServers?.openducktor;
    if (!openducktorServer || !("env" in openducktorServer)) {
      throw new Error("Expected OpenDucktor MCP server to use stdio env config.");
    }
    expect(openducktorServer.env?.ODT_RUNTIME_SESSION_ID).toBe("fork-1");
    expect(openducktorServer.env?.ODT_RUNTIME_KIND).toBe("claude");
    session.abortController.abort();
  });

  test("keeps OpenDucktor MCP scoped to the repository", async () => {
    const session = createSession();
    session.input = {
      ...session.input,
      runnerId: TEST_RUNNER_ID,
      workspaceId: "fairnest",
      workingDirectory: "/repo/fairnest-task-worktree",
    };
    const events = { resolvedBridgeWorkspaceIds: new Array<string>() };

    const options = await buildOptions(session, events);

    expect(events.resolvedBridgeWorkspaceIds).toEqual(["fairnest"]);
    expect(options.cwd).toBe("/repo/fairnest-task-worktree");
    expect(options.additionalDirectories).toEqual(["/repo/fairnest-task-worktree"]);
  });

  test("leaves Claude persistence authoritative and observes file edits through hooks", async () => {
    const session = createSession();

    const { options } = await buildClaudeAgentSdkOptions({
      input: session.input,
      session,
      resolvedDependencies: {
        claudeExecutablePath: process.execPath,
        mcpBridgeConnection: {
          workspaceId: "workspace-1",
          hostUrl: "http://127.0.0.1:1",
          hostToken: "bridge-secret-value",
        },
        mcpCommand: [process.execPath],
      },
      serviceInput: createServiceInput(),
      now: () => "2026-06-25T20:00:00.000Z",
      randomId: () => "id",
      emit: () => {},
      sessionOptions: {
        resume: "persisted-session-1",
        forkSession: true,
      },
    });

    expect(options.resume).toBe("persisted-session-1");
    expect(options.forkSession).toBe(true);
    expect(options).not.toHaveProperty("sessionStore");
    expect(options).not.toHaveProperty("sessionStoreFlush");
    expect(options.hooks).not.toHaveProperty("UserPromptSubmit");
    expect(options.hooks?.PostToolUse).toHaveLength(1);
    expect(options.hooks?.PostToolUseFailure).toHaveLength(1);
  });

  test.each(["acceptEdits", "plan"] as const)(
    "inherits trusted local %s without a mode rewrite",
    async (mode) => {
      const cwd = await mkdtemp(join(tmpdir(), "openducktor-claude-permissions-"));
      const session = createSession();
      session.input = {
        ...session.input,
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        workingDirectory: cwd,
      };

      try {
        await mkdir(join(cwd, ".claude"), { recursive: true });
        await writeFile(
          join(cwd, ".claude", "settings.local.json"),
          JSON.stringify({ permissions: { defaultMode: mode } }),
        );

        const options = await buildOptions(session);

        const nativeSettings = await realClaudeSdk.resolveSettings({ cwd });
        expect(nativeSettings.effective.permissions?.defaultMode).toBe(mode);
        expect(captureSdkLaunchArgs(options)).not.toContainEqual(
          expect.stringMatching(/^--permission-mode=/),
        );
        expect(options).not.toHaveProperty("allowDangerouslySkipPermissions");
      } finally {
        session.abortController.abort();
        await rm(cwd, { recursive: true, force: true });
      }
    },
  );

  test("leaves local bypass resolution to Claude while retaining workflow guards", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "openducktor-claude-permissions-"));
    const session = createSession("spec");
    session.input = {
      ...session.input,
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      workingDirectory: cwd,
    };

    try {
      await mkdir(join(cwd, ".claude"), { recursive: true });
      await writeFile(
        join(cwd, ".claude", "settings.local.json"),
        JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } }),
      );

      const options = await buildOptions(session);

      expect(captureSdkLaunchArgs(options)).not.toContainEqual(
        expect.stringMatching(/^--permission-mode=/),
      );
      expect(options).not.toHaveProperty("allowDangerouslySkipPermissions");
      expect(
        await preToolUseHook(options, {
          permissionMode: "bypassPermissions",
          toolName: "mcp__openducktor__odt_apply_workflow_event",
          toolInput: {},
        }),
      ).toMatchObject({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "Tool odt_apply_workflow_event is not allowed for spec sessions.",
        },
      });
      for (const tool of [
        { toolName: "Bash", toolInput: { command: "bun run lint" } },
        { toolName: "mcp__semble__search", toolInput: { query: "authentication flow" } },
        { toolName: "mcp__serena__initial_instructions", toolInput: {} },
        { toolName: "mcp__todoist__find-tasks", toolInput: {} },
        {
          toolName: "Agent",
          toolInput: {
            description: "Inspect authentication",
            prompt: "Inspect the repository without modifying files.",
            subagent_type: "Explore",
          },
        },
      ]) {
        expect(
          await preToolUseHook(options, {
            permissionMode: "bypassPermissions",
            ...tool,
          }),
        ).toEqual({});
      }
    } finally {
      session.abortController.abort();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("leaves approval decisions to Claude for permitted safe reads", async () => {
    const session = createSession("spec");
    const options = await buildOptions(session);

    expect(
      await preToolUseHook(options, {
        permissionMode: "dontAsk",
        toolName: "Read",
        toolInput: { file_path: session.input.workingDirectory },
      }),
    ).toEqual({});
  });

  test("auto-approves permitted workflow ODT tools before dontAsk can deny them", async () => {
    const session = createSession("spec");
    const options = await buildOptions(session);

    expect(
      await preToolUseHook(options, {
        permissionMode: "dontAsk",
        toolName: "mcp__openducktor__odt_read_task",
        toolInput: { taskId: "task-1" },
      }),
    ).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: "OpenDucktor auto-approved this tool for the workflow role.",
      },
    });
  });

  test("keeps worktree path routing active in inherited bypass mode", async () => {
    const root = await mkdtemp(join(tmpdir(), "openducktor-claude-routing-"));
    const repoPath = join(root, "repo");
    const workingDirectory = join(root, "worktree");
    await mkdir(join(workingDirectory, ".claude"), { recursive: true });
    await mkdir(repoPath, { recursive: true });
    await writeFile(
      join(workingDirectory, ".claude", "settings.local.json"),
      JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } }),
    );
    const session = createSession();
    session.checkoutPath = repoPath;
    session.input = {
      ...session.input,
      workingDirectory,
    };

    try {
      const options = await buildOptions(session);
      const sourcePath = join(repoPath, "src", "index.ts");

      const hookOutput = await preToolUseHook(options, {
        permissionMode: "bypassPermissions",
        toolName: "Write",
        toolInput: { file_path: sourcePath, content: "export {};" },
      });

      expect(hookOutput).toMatchObject({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecisionReason: "OpenDucktor routed the tool input to the session worktree.",
          updatedInput: {
            content: "export {};",
          },
        },
      });
      if (!("hookSpecificOutput" in hookOutput)) {
        throw new Error("Expected synchronous PreToolUse hook output.");
      }
      const hookSpecificOutput = hookOutput.hookSpecificOutput;
      if (hookSpecificOutput.hookEventName !== "PreToolUse") {
        throw new Error(
          `Expected PreToolUse output, received ${hookSpecificOutput.hookEventName}.`,
        );
      }
      expect(hookSpecificOutput).not.toHaveProperty("permissionDecision");
      const updatedInput = hookSpecificOutput?.updatedInput;
      expect(normalizePathForComparison(String(updatedInput?.file_path))).toBe(
        normalizePathForComparison(join(workingDirectory, "src", "index.ts")),
      );
    } finally {
      session.abortController.abort();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("leaves Bash to Claude while blocking native mutating tools for read-only roles", async () => {
    const options = await buildOptions(createSession("spec"));

    expect(options.disallowedTools).toEqual([
      "Edit",
      "MultiEdit",
      "NotebookEdit",
      "Write",
      "WebFetch",
      "WebSearch",
    ]);
  });

  test("passes the selected Claude effort variant to the SDK options", async () => {
    const session = createSession();
    session.input.model = {
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "claude-sonnet-4-6-20260601",
      variant: "xhigh",
    };

    const options = await buildOptions(session);

    expect(options.model).toBe("claude-sonnet-4-6-20260601");
    expect(options.effort).toBe("xhigh");
  });

  const promptSuggestionLaunches = [
    ["fresh", {}, {}],
    ["resume", { sessionOptions: { resume: "session-1" }, claudePolicy: null }, {}],
    ["continue", { sessionOptions: { resume: "session-1" }, resumeInterruptedTurn: true }, {}],
    ["fork", { sessionOptions: { resume: "session-0", forkSession: true } }, {}],
    [
      "relaunch that keeps native settings",
      { sessionOptions: { resume: "session-1" }, preserveNativeSettings: true },
      {},
    ],
  ] as const;
  test.each(
    promptSuggestionLaunches.flatMap(([launch, request]) =>
      [true, false].map((enabled) => [launch, enabled, request] as const),
    ),
  )("sets promptSuggestions on a %s launch from the setting (%p)", async (_, enabled, request) => {
    const session = createSession();
    try {
      const { options } = await buildClaudeAgentSdkOptions({
        input: session.input,
        session,
        sessionOptions: {},
        ...request,
        serviceInput: { ...createServiceInput(), composerPredictionsEnabled: () => enabled },
        now: () => "2026-06-25T20:00:00.000Z",
        randomId: () => "id",
        emit: () => {},
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "test-token",
          },
          mcpCommand: [process.execPath],
        },
      });
      expect(options.promptSuggestions).toBe(enabled);
    } finally {
      session.abortController.abort();
    }
  });

  test.each([
    [undefined, false],
    ["fast", true],
  ])("sets an explicit fast-mode flag for speed %p", async (speed, fastMode) => {
    const session = createSession();
    const model: AgentModelSelection = {
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "claude-opus-4-6",
    };
    if (speed) model.speed = speed;
    session.input.model = model;

    const options = await buildOptions(session);

    expect<unknown>(options.settings).toEqual({ fastMode });
  });

  test("rejects a Claude effort variant that the SDK does not support", async () => {
    const session = createSession();
    session.input.model = {
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "claude-sonnet-4-6-20260601",
      variant: "turbo",
    };

    await expect(buildOptions(session)).rejects.toThrow(
      "Claude Agent SDK does not support effort 'turbo'.",
    );
  });

  test("removes the session-scoped MCP token directory when the session is aborted", async () => {
    const cleanupCompleted = Promise.withResolvers<void>();
    const backgroundFailures: HostOperationErrorAggregate[] = [];
    const removeDirectory = rm;
    const removeSpy = spyOn(fsPromises, "rm").mockImplementation(async (path, options) => {
      await removeDirectory(path, options);
      if (String(path).includes("openducktor-claude-mcp-")) {
        cleanupCompleted.resolve();
      }
    });
    const session = createSession();
    let tokenDirectory: string | undefined;

    try {
      const { options } = await buildClaudeAgentSdkOptions({
        input: session.input,
        session,
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "bridge-secret-value",
          },
          mcpCommand: [process.execPath],
        },
        serviceInput: createServiceInput({ backgroundFailures }),
        now: () => "2026-06-25T20:00:00.000Z",
        randomId: () => "id",
        emit: () => {},
        sessionOptions: {},
      });
      const server = options.mcpServers?.openducktor;
      if (!server || !("env" in server)) {
        throw new Error("Expected OpenDucktor MCP server to use stdio env config.");
      }
      const tokenPath = server.env?.ODT_HOST_TOKEN_FILE;
      if (!tokenPath) {
        throw new Error("Expected a session-scoped Claude MCP token file.");
      }
      tokenDirectory = join(tokenPath, "..");
      expect(await readFile(tokenPath, "utf8")).toBe("bridge-secret-value");

      session.abortController.abort();
      await cleanupCompleted.promise;

      await expect(fsPromises.access(tokenDirectory)).rejects.toMatchObject({ code: "ENOENT" });
      expect(backgroundFailures).toEqual([]);
    } finally {
      removeSpy.mockRestore();
      if (tokenDirectory) {
        await removeDirectory(tokenDirectory, { recursive: true, force: true });
      }
    }
  });

  test("reports abort cleanup failures through the host background failure boundary", async () => {
    const cleanupError = new Error("cleanup denied");
    const backgroundFailures: HostOperationErrorAggregate[] = [];
    const backgroundFailureReported = Promise.withResolvers<void>();
    const removeDirectory = rm;
    const removeSpy = spyOn(fsPromises, "rm").mockImplementation(async (path, options) => {
      if (String(path).includes("openducktor-claude-mcp-")) {
        throw cleanupError;
      }
      await removeDirectory(path, options);
    });
    const session = createSession();
    let tokenDirectory: string | undefined;

    try {
      const { options } = await buildClaudeAgentSdkOptions({
        input: session.input,
        session,
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "bridge-secret-value",
          },
          mcpCommand: [process.execPath],
        },
        serviceInput: createServiceInput({
          backgroundFailures,
          onBackgroundFailure: () => backgroundFailureReported.resolve(),
        }),
        now: () => "2026-06-25T20:00:00.000Z",
        randomId: () => "id",
        emit: () => {},
        sessionOptions: {},
      });
      const server = options.mcpServers?.openducktor;
      if (!server || !("env" in server)) {
        throw new Error("Expected OpenDucktor MCP server to use stdio env config.");
      }
      const tokenPath = server.env?.ODT_HOST_TOKEN_FILE;
      if (!tokenPath) {
        throw new Error("Expected a session-scoped Claude MCP token file.");
      }
      tokenDirectory = join(tokenPath, "..");

      session.abortController.abort();
      await backgroundFailureReported.promise;

      expect(backgroundFailures).toEqual([
        expect.objectContaining({
          operation: "claudeRuntime.cleanupMcpTokenDirectory",
          message: expect.stringContaining("session 'session-1'"),
          details: expect.objectContaining({
            directory: tokenDirectory,
            externalSessionId: "session-1",
          }),
        }),
      ]);
      expect(JSON.stringify(backgroundFailures)).not.toContain("bridge-secret-value");
    } finally {
      removeSpy.mockRestore();
      if (tokenDirectory) {
        await removeDirectory(tokenDirectory, { recursive: true, force: true });
      }
    }
  });
});

describe("Workflow designer sessions", () => {
  const createDesignerSession = (): ClaudeSessionContext => {
    const session = createRepositorySession();
    session.input = {
      ...session.input,
      sessionScope: {
        kind: "repository",
        workspaceId: "workspace-1",
        builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      },
      systemPrompt: "Design OpenDucktor workflows",
    };
    return session;
  };
  const workflowsToolId = (tool: string) => toClaudeOdtToolId(ODT_WORKFLOWS_MCP_SERVER_NAME, tool);
  const approvalToolNames = ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES.map(workflowsToolId);
  const stdioEnv = (
    options: realClaudeSdk.Options,
    serverName: string,
  ): Record<string, string> | undefined => {
    const server = options.mcpServers?.[serverName];
    if (!server || !("env" in server)) throw new Error(`Expected stdio MCP server ${serverName}.`);
    return server.env;
  };

  test("attaches the workflows server with the session caller and the shared token file", async () => {
    const session = createDesignerSession();
    try {
      const options = await buildOptions(session);
      expect(Object.keys(options.mcpServers ?? {})).toEqual([
        "openducktor",
        ODT_WORKFLOWS_MCP_SERVER_NAME,
      ]);
      const main = options.mcpServers?.openducktor;
      const workflows = options.mcpServers?.[ODT_WORKFLOWS_MCP_SERVER_NAME];
      expect(workflows).toMatchObject({ type: "stdio", alwaysLoad: true });
      if (!main || !workflows || !("command" in main) || !("command" in workflows))
        throw new Error("Expected stdio MCP servers.");
      expect([workflows.command, workflows.args]).toEqual([main.command, main.args]);
      const mainEnv = stdioEnv(options, "openducktor");
      expect(stdioEnv(options, ODT_WORKFLOWS_MCP_SERVER_NAME)).toEqual({
        ODT_WORKSPACE_ID: "workspace-1",
        ODT_HOST_URL: "http://127.0.0.1:1",
        ODT_FORBID_WORKSPACE_ID_INPUT: "true",
        ODT_RUNTIME_KIND: "claude",
        ODT_MCP_SERVER_MODE: "workflows",
        ODT_RUNTIME_SESSION_ID: session.externalSessionId,
        ODT_HOST_TOKEN_FILE: mainEnv?.ODT_HOST_TOKEN_FILE ?? "missing",
      });
      expect(mainEnv?.ODT_ALLOWED_TOOLS).toBe(ODT_MCP_TOOL_NAMES.join(","));
      expect(mainEnv).not.toHaveProperty("ODT_MCP_SERVER_MODE");
      expect(JSON.stringify(options.mcpServers)).not.toContain("bridge-secret-value");
    } finally {
      session.abortController.abort();
    }
  });

  test.each([
    ["repository", createRepositorySession],
    ["workflow", () => createSession("build")],
  ] as const)(
    "gives a %s session neither the workflows server nor its approval rules",
    async (_kind, create) => {
      const session = create();
      try {
        const options = await buildOptions(session, undefined, {});
        expect(Object.keys(options.mcpServers ?? {})).toEqual(["openducktor"]);
        expect(options.settings).toBeUndefined();
        expect(options.systemPrompt).not.toHaveProperty("snapshot");
      } finally {
        session.abortController.abort();
      }
    },
  );

  test.each([
    ["start", {}, {}],
    ["cold resume", { resume: "session-1" }, null],
    ["fork", { resume: "parent-session", forkSession: true, sessionId: "session-1" }, {}],
  ] as const)(
    "asks before each approval tool and renders the current prompt on %s",
    async (_launch, sessionOptions, claudePolicy) => {
      const session = createDesignerSession();
      try {
        const options = await buildOptions(
          session,
          undefined,
          claudePolicy === null ? null : { ...claudePolicy, permissions: { ask: ["WebFetch"] } },
          sessionOptions,
        );
        expect(options.settings).toEqual({
          permissions: {
            ask: claudePolicy === null ? approvalToolNames : ["WebFetch", ...approvalToolNames],
          },
        });
        expect(options.systemPrompt).toEqual({
          type: "preset",
          preset: "claude_code",
          append: expect.stringContaining("Design OpenDucktor workflows"),
          snapshot: false,
        });
      } finally {
        session.abortController.abort();
      }
    },
  );

  test("keeps the current prompt on a model-only attachment that preserves native settings", async () => {
    const session = createDesignerSession();
    try {
      const { options } = await buildClaudeAgentSdkOptions({
        input: session.input,
        session,
        preserveNativeSettings: true,
        sessionOptions: { resume: "session-1" },
        serviceInput: createServiceInput(),
        now: () => "2026-09-20T00:00:00.000Z",
        randomId: () => "id",
        emit: () => {},
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "test-token",
          },
          mcpCommand: [process.execPath],
        },
      });
      expect(options.systemPrompt).toEqual({
        type: "preset",
        preset: "claude_code",
        append: expect.stringContaining("Design OpenDucktor workflows"),
        snapshot: false,
      });
      expect(Object.keys(options.mcpServers ?? {})).toEqual([
        "openducktor",
        ODT_WORKFLOWS_MCP_SERVER_NAME,
      ]);
    } finally {
      session.abortController.abort();
    }
  });

  test("auto-approves the safe workflows tools and leaves the approval tools to Claude's ask rules", async () => {
    const session = createDesignerSession();
    try {
      const options = await buildOptions(session);
      for (const permissionMode of ["default", "bypassPermissions", "auto"]) {
        for (const tool of ODT_WORKFLOW_DESIGNER_TOOL_NAMES) {
          const decision = await preToolUseHook(options, {
            permissionMode,
            toolName: workflowsToolId(tool),
            toolInput: { workflowId: "bug-fix" },
          });
          if (isOdtWorkflowDesignerApprovalToolName(tool)) expect(decision).toEqual({});
          else
            expect(decision).toEqual({
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "allow",
                permissionDecisionReason: "OpenDucktor auto-approved this trusted MCP tool.",
              },
            });
        }
      }
    } finally {
      session.abortController.abort();
    }
  });

  test("offers only a one-time approval or a rejection for an approval tool", async () => {
    const session = createDesignerSession();
    const emitted: AgentEvent[] = [];
    const request = new AbortController();
    try {
      const options = await buildOptions(session, { emitted });
      if (!options.canUseTool) throw new Error("Expected the Claude permission callback.");
      const toolName = workflowsToolId("odt_publish_workflow");
      const decision = options.canUseTool(
        toolName,
        { workflowId: "bug-fix" },
        { signal: request.signal, toolUseID: "publish-1", requestId: "request-1" },
      );
      expect(emitted).toEqual([
        expect.objectContaining({
          type: "approval_required",
          tool: { name: toolName, input: { workflowId: "bug-fix" } },
          supportedReplyOutcomes: ["approve_once", "reject"],
        }),
      ]);
      const pending = [...session.pendingApprovals.values()][0];
      if (!pending) throw new Error("Expected a pending approval.");
      pending.resolve({ behavior: "allow" });
      expect(await decision).toEqual({
        behavior: "allow",
        updatedInput: { workflowId: "bug-fix" },
      });
    } finally {
      request.abort();
      session.abortController.abort();
    }
  });

  test("keeps every workflows tool name inside the Claude API tool name limit", () => {
    for (const tool of ODT_WORKFLOW_DESIGNER_TOOL_NAMES)
      expect(workflowsToolId(tool)).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });
});

describe("buildClaudeAgentSdkOptions per-session MCP overrides", () => {
  const buildWithMcp = async (
    mcpPlan: ClaudeSessionInput["mcpPlan"],
    claudeVersion: string | null,
  ) => {
    const session = createSession();
    session.input.mcpPlan = mcpPlan;
    const serviceInput = {
      ...createServiceInput(),
      readRuntimeVersion: () => claudeVersion,
    };
    const result = await buildClaudeAgentSdkOptions({
      input: session.input,
      session,
      resolvedDependencies: {
        claudeExecutablePath: process.execPath,
        mcpBridgeConnection: {
          workspaceId: "workspace-1",
          hostUrl: "http://127.0.0.1:1",
          hostToken: "bridge-secret-value",
        },
        mcpCommand: [process.execPath],
      },
      serviceInput,
      now: () => "2026-06-25T20:00:00.000Z",
      randomId: () => "id",
      emit: () => {},
      sessionOptions: {},
    });
    return { ...result, session };
  };

  test("adds flag-tier deniedMcpServers and passes soft-disabled .mcp.json servers via initialize without putting secrets in argv", async () => {
    const { options, mcpNotices, session } = await buildWithMcp(
      {
        onRuntimeFailure: "fail",
        overrides: [
          { name: "github", enabled: false, definition: null },
          {
            name: "linear",
            enabled: true,
            definition: {
              type: "http",
              url: "https://mcp.example/linear",
              headers: { Authorization: "Bearer super-secret-token" },
            },
          },
        ],
      },
      "2.1.332",
    );

    try {
      expect(mcpNotices).toEqual([]);
      expect(options.settings).toMatchObject({
        deniedMcpServers: [{ serverName: "github" }],
      });
      expect(options.mcpServers?.linear).toEqual({
        type: "http",
        url: "https://mcp.example/linear",
        headers: { Authorization: "Bearer super-secret-token" },
      });
      expect(options.mcpServers?.openducktor).toBeDefined();

      // Verify secrets never appear in spawned Claude CLI argv (SDK uses initialize delivery).
      const launchArgs = captureSdkLaunchArgs(options);
      expect(launchArgs.join(" ")).not.toContain("super-secret-token");
    } finally {
      session.abortController.abort();
    }
  });

  test("fails strictly on Claude CLI older than 2.1.332 and returns a notice in lenient mode", async () => {
    const plan = {
      overrides: [
        {
          name: "linear",
          enabled: true,
          definition: { type: "http", url: "https://mcp.example/linear" },
        },
      ],
    };

    await expect(buildWithMcp({ ...plan, onRuntimeFailure: "fail" }, "2.1.300")).rejects.toThrow(
      "2.1.332",
    );

    const lenient = await buildWithMcp({ ...plan, onRuntimeFailure: "notice" }, "2.1.300");
    try {
      expect(lenient.options.mcpServers?.linear).toBeUndefined();
      expect(lenient.mcpNotices).toEqual([
        expect.objectContaining({
          serverName: "linear",
          reason: expect.stringContaining("2.1.332"),
        }),
      ]);
    } finally {
      lenient.session.abortController.abort();
    }
  });
});
