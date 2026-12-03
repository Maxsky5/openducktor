import { describe, expect, test } from "bun:test";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  type CodexEffectivePolicy,
  ODT_MCP_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
} from "@openducktor/contracts";
import { type PolicyBoundSessionRef, workflowAgentSessionScope } from "@openducktor/core";
import {
  codexStartSessionInput,
  createHarness,
  defaultCodexEffectivePolicy,
  expectedThreadConfig,
  RecordingTransport,
  testManagedMcpServer,
} from "./codex-app-server-adapter.test-harness";
import type { CodexJsonRpcRequest } from "./types";

const RUNTIME_ID = "runtime-live";
const THREAD_METHODS = new Set(["thread/start", "thread/resume", "thread/fork"]);
const DESIGNER_PROMPT = "You are the current Workflow designer.";
const model = { providerId: "openai", modelId: "gpt-5", variant: "medium" };
const designerScope = {
  kind: "repository" as const,
  workspaceId: "workspace-1",
  builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
};
/** A user policy that would run `prompt` tools without the user. */
const autoPolicy = (): CodexEffectivePolicy => ({
  ...defaultCodexEffectivePolicy(),
  approvalPolicy: "never",
  approvalsReviewer: "auto_review",
  approvalsReviewerApplies: false,
});

const designerRef = (
  externalSessionId: string,
  overrides: Partial<PolicyBoundSessionRef> = {},
): PolicyBoundSessionRef => ({
  repoPath: "/repo",
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId,
  sessionScope: designerScope,
  runtimePolicy: { kind: "codex", policy: autoPolicy() },
  systemPrompt: DESIGNER_PROMPT,
  ...overrides,
});

const designerThreadConfig = async () => {
  const server = await testManagedMcpServer("/repo");
  return {
    ...expectedThreadConfig("/repo", ODT_MCP_TOOL_NAMES),
    "mcp_servers.openducktor_workflows.command": "odt-mcp",
    "mcp_servers.openducktor_workflows.args": ["--stdio"],
    "mcp_servers.openducktor_workflows.env": {
      ...server.environment,
      ODT_MCP_SERVER_MODE: "workflows",
    },
    "mcp_servers.openducktor_workflows.enabled": true,
    "mcp_servers.openducktor_workflows.required": true,
    "mcp_servers.openducktor_workflows.default_tools_approval_mode": "approve",
    "mcp_servers.openducktor_workflows.enabled_tools": [...ODT_WORKFLOW_DESIGNER_TOOL_NAMES],
    ...Object.fromEntries(
      ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES.map((tool) => [
        `mcp_servers.openducktor_workflows.tools.${tool}.approval_mode`,
        "prompt",
      ]),
    ),
  };
};

/** Answers thread requests with the approval settings that a managed requirement enforces. */
class LockedReviewTransport extends RecordingTransport {
  constructor(private readonly locked: { approvalPolicy?: string; approvalsReviewer?: string }) {
    super(RUNTIME_ID, false);
  }

  override async request(input: CodexJsonRpcRequest) {
    const result = await super.request(input);
    if (!THREAD_METHODS.has(input.method)) return result;
    return { ...result, ...this.locked };
  }
}

const threadCalls = (transport: RecordingTransport) =>
  transport.calls.filter((call) => THREAD_METHODS.has(call.method));

describe("CodexAppServerAdapter Workflow designer sessions", () => {
  test("binds openducktor_workflows, user review, and the current prompt on start, resume, and fork", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    const resolved: Array<{ repoPath: string; workspaceId: string | undefined }> = [];
    const { adapter } = createHarness({
      transportFactory: () => transport,
      resolveManagedMcpServer: async (repoPath, workspaceId) => {
        resolved.push({ repoPath, workspaceId });
        return testManagedMcpServer(repoPath);
      },
    });

    const started = await adapter.startSession(
      codexStartSessionInput({
        sessionScope: designerScope,
        runtimePolicy: { kind: "codex", policy: autoPolicy() },
        systemPrompt: DESIGNER_PROMPT,
      }),
    );
    await adapter.resumeSession({ ...designerRef("thread-designer"), model });
    await adapter.forkSession({
      ...designerRef("unused"),
      parentExternalSessionId: "thread-designer",
      model,
    });
    await adapter.sendUserMessage({
      ...designerRef(started.externalSessionId),
      parts: [{ kind: "text", text: "Add a review state." }],
      delivery: "new_turn",
    });

    const config = await designerThreadConfig();
    expect(
      threadCalls(transport).map(({ method, params }) => ({
        method,
        config: "config" in params ? params.config : undefined,
        approvalPolicy: "approvalPolicy" in params ? params.approvalPolicy : undefined,
        approvalsReviewer: "approvalsReviewer" in params ? params.approvalsReviewer : undefined,
        developerInstructions:
          "developerInstructions" in params ? params.developerInstructions : undefined,
      })),
    ).toEqual(
      ["thread/start", "thread/resume", "thread/fork"].map((method) => ({
        method,
        config,
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        developerInstructions: DESIGNER_PROMPT,
      })),
    );
    const turnStart = transport.calls.find((call) => call.method === "turn/start");
    expect(turnStart?.params).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
    });
    expect(JSON.stringify(turnStart?.params)).toContain(DESIGNER_PROMPT);
    // One managed server read for each thread request gives both servers.
    expect(resolved).toEqual([
      { repoPath: "/repo", workspaceId: "workspace-1" },
      { repoPath: "/repo", workspaceId: "workspace-1" },
      { repoPath: "/repo", workspaceId: "workspace-1" },
    ]);
    await adapter.releaseRuntime(RUNTIME_ID);
  });

  test("keeps user review when it reattaches a designer session without a model", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    const { adapter } = createHarness({ transportFactory: () => transport });

    await adapter.resumeSession(designerRef("thread-designer"));
    await adapter.sendUserMessage({
      ...designerRef("thread-designer"),
      parts: [{ kind: "text", text: "Publish it." }],
      delivery: "new_turn",
    });

    const [resume] = threadCalls(transport);
    expect(resume?.params).toMatchObject({
      config: await designerThreadConfig(),
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      cwd: "/repo",
      developerInstructions: DESIGNER_PROMPT,
    });
    expect(transport.calls.find((call) => call.method === "turn/start")?.params).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
    });
    await adapter.releaseRuntime(RUNTIME_ID);
  });

  test("never gives openducktor_workflows to task sessions or other Workspace Sessions", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    const { adapter } = createHarness({ transportFactory: () => transport });
    const otherScopes: PolicyBoundSessionRef["sessionScope"][] = [
      { kind: "repository", workspaceId: "workspace-1" },
      workflowAgentSessionScope("repo", "task-1", "build"),
    ];

    for (const sessionScope of otherScopes) {
      await adapter.startSession(codexStartSessionInput({ sessionScope }));
      await adapter.resumeSession({
        ...designerRef(`thread-${sessionScope?.kind}`),
        sessionScope,
        model,
      });
    }

    for (const { params } of threadCalls(transport)) {
      const keys = Object.keys("config" in params ? (params.config ?? {}) : {});
      expect(keys.filter((key) => key.includes("openducktor_workflows"))).toEqual([]);
    }
    await adapter.releaseRuntime(RUNTIME_ID);
  });

  test.each([
    ["approval reviewer", { approvalsReviewer: "auto_review" }, "approvals reviewer 'auto_review'"],
    ["approval policy", { approvalPolicy: "never" }, "approval policy 'never'"],
  ])(
    "leaves a designer thread when a managed requirement locks the %s",
    async (_label, locked, reported) => {
      const transport = new LockedReviewTransport(locked);
      const { adapter } = createHarness({ transportFactory: () => transport });

      await expect(
        adapter.startSession(
          codexStartSessionInput({ sessionScope: designerScope, systemPrompt: DESIGNER_PROMPT }),
        ),
      ).rejects.toThrow(reported);
      await expect(
        adapter.resumeSession({ ...designerRef("thread-designer"), model }),
      ).rejects.toThrow(
        "Remove the managed Codex requirement that locks approval_policy or approvals_reviewer",
      );
      await expect(
        adapter.forkSession({
          ...designerRef("unused"),
          parentExternalSessionId: "thread-designer",
          model,
        }),
      ).rejects.toThrow("Codex did not accept user review for Workflow designer thread");

      expect(
        transport.calls
          .filter((call) => call.method === "thread/unsubscribe")
          .map(({ params }) => params),
      ).toEqual([
        { threadId: "thread/start-runtime-live" },
        { threadId: "thread-designer" },
        { threadId: "thread/fork-runtime-live" },
      ]);
      expect(adapter.listLiveSessionSnapshots(RUNTIME_ID)).toEqual([]);
      await adapter.releaseRuntime(RUNTIME_ID);
    },
  );

  test("leaves a designer thread whose model a managed requirement sends to automatic review", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    transport.autoReview = { requiredOnModels: ["gpt-5"] };
    const { adapter } = createHarness({ transportFactory: () => transport });
    const modelProblem =
      "The managed Codex requirement auto_review.required_on_models lists model 'gpt-5'";

    await expect(
      adapter.startSession(
        codexStartSessionInput({ sessionScope: designerScope, systemPrompt: DESIGNER_PROMPT }),
      ),
    ).rejects.toThrow(modelProblem);
    await expect(
      adapter.resumeSession({ ...designerRef("thread-designer"), model }),
    ).rejects.toThrow("Select another model for the session");
    await expect(
      adapter.forkSession({
        ...designerRef("unused"),
        parentExternalSessionId: "thread-designer",
        model,
      }),
    ).rejects.toThrow(modelProblem);

    expect(
      transport.calls
        .filter((call) => call.method === "thread/unsubscribe")
        .map(({ params }) => params),
    ).toEqual([
      { threadId: "thread/start-runtime-live" },
      { threadId: "thread-designer" },
      { threadId: "thread/fork-runtime-live" },
    ]);
    expect(adapter.listLiveSessionSnapshots(RUNTIME_ID)).toEqual([]);
    await adapter.releaseRuntime(RUNTIME_ID);
  });

  test("keeps other sessions on a model that a managed requirement sends to automatic review", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    transport.autoReview = { requiredOnModels: ["gpt-5"] };
    const { adapter } = createHarness({ transportFactory: () => transport });
    const sessionScope = { kind: "repository" as const, workspaceId: "workspace-1" };

    const started = await adapter.startSession(codexStartSessionInput({ sessionScope }));
    await adapter.updateSessionModel({
      ...designerRef(started.externalSessionId, { sessionScope }),
      model: { ...model, variant: "high" },
    });

    expect(transport.calls.map((call) => call.method)).not.toContain("configRequirements/read");
    expect(transport.calls.map((call) => call.method)).not.toContain("thread/unsubscribe");
    await adapter.releaseRuntime(RUNTIME_ID);
  });

  test("starts a designer session when Codex reports no automatic review models", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    // An older Codex reports requirements without the autoReview field.
    transport.featureRequirements = { hooks: false };
    const { adapter } = createHarness({ transportFactory: () => transport });

    const started = await adapter.startSession(
      codexStartSessionInput({ sessionScope: designerScope, systemPrompt: DESIGNER_PROMPT }),
    );
    await adapter.updateSessionModel({
      ...designerRef(started.externalSessionId),
      model: { ...model, variant: "high" },
    });

    expect(
      transport.calls.filter((call) => call.method === "configRequirements/read"),
    ).toHaveLength(2);
    expect(transport.calls.map((call) => call.method)).not.toContain("thread/unsubscribe");
    await adapter.releaseRuntime(RUNTIME_ID);
  });

  test("rejects a designer model change to a model that a managed requirement sends to automatic review", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    const { adapter } = createHarness({ transportFactory: () => transport });
    const started = await adapter.startSession(
      codexStartSessionInput({ sessionScope: designerScope, systemPrompt: DESIGNER_PROMPT }),
    );
    transport.autoReview = { requiredOnModels: ["gpt-5"] };

    await expect(
      adapter.updateSessionModel({
        ...designerRef(started.externalSessionId),
        model: { ...model, variant: "high" },
      }),
    ).rejects.toThrow(
      "Cannot use Codex model 'gpt-5' in a Workflow designer session. The managed Codex requirement auto_review.required_on_models lists model 'gpt-5'",
    );
    await adapter.sendUserMessage({
      ...designerRef(started.externalSessionId),
      parts: [{ kind: "text", text: "Publish it." }],
      delivery: "new_turn",
    });
    // The rejected change keeps the model settings of the session.
    expect(transport.calls.find((call) => call.method === "turn/start")?.params).toMatchObject({
      effort: "medium",
    });
    await adapter.releaseRuntime(RUNTIME_ID);
  });

  test("leaves a designer thread when Codex cannot read its managed requirements", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    transport.configRequirementsError = new Error("requirements.toml is not valid.");
    const { adapter } = createHarness({ transportFactory: () => transport });

    await expect(
      adapter.startSession(
        codexStartSessionInput({ sessionScope: designerScope, systemPrompt: DESIGNER_PROMPT }),
      ),
    ).rejects.toThrow(
      "OpenDucktor could not read the managed Codex requirements for Workflow designer thread 'thread/start-runtime-live', so it cannot confirm user review. Fix the Codex requirements, then open the session again. Codex reported: requirements.toml is not valid.",
    );
    expect(
      transport.calls
        .filter((call) => call.method === "thread/unsubscribe")
        .map(({ params }) => params),
    ).toEqual([{ threadId: "thread/start-runtime-live" }]);
    expect(adapter.listLiveSessionSnapshots(RUNTIME_ID)).toEqual([]);
    await adapter.releaseRuntime(RUNTIME_ID);
  });

  test("names both failures when it cannot leave a designer thread without user review", async () => {
    const transport = new LockedReviewTransport({ approvalsReviewer: "auto_review" });
    transport.unsubscribeError = new Error("Codex closed the connection.");
    const { adapter } = createHarness({ transportFactory: () => transport });

    await expect(
      adapter.startSession(
        codexStartSessionInput({ sessionScope: designerScope, systemPrompt: DESIGNER_PROMPT }),
      ),
    ).rejects.toThrow("OpenDucktor also could not leave the thread: Codex closed the connection.");
    expect(adapter.listLiveSessionSnapshots(RUNTIME_ID)).toEqual([]);
    await adapter.releaseRuntime(RUNTIME_ID);
  });

  test("keeps designer status and user review when a later scope has no built-in role", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    const { adapter } = createHarness({ transportFactory: () => transport });
    const started = await adapter.startSession(
      codexStartSessionInput({
        sessionScope: designerScope,
        runtimePolicy: { kind: "codex", policy: autoPolicy() },
        systemPrompt: DESIGNER_PROMPT,
      }),
    );

    await adapter.sendUserMessage({
      ...designerRef(started.externalSessionId),
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
      parts: [{ kind: "text", text: "Publish it." }],
      delivery: "new_turn",
    });

    // The turn policy comes from the kept association, so user review proves designer status.
    expect(transport.calls.find((call) => call.method === "turn/start")?.params).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
    });
    await adapter.releaseRuntime(RUNTIME_ID);
  });
  test("binds the designer tools and user review when context usage resumes a cold thread", async () => {
    const transport = new RecordingTransport(RUNTIME_ID, false);
    const { adapter } = createHarness({ transportFactory: () => transport });

    await adapter.loadSessionContextUsage(designerRef("thread-designer"));

    const [resume] = threadCalls(transport);
    expect(resume?.params).toMatchObject({
      config: await designerThreadConfig(),
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      cwd: "/repo",
    });
    await adapter.releaseRuntime(RUNTIME_ID);
  });
});
