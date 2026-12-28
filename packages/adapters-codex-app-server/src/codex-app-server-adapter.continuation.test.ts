import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID } from "@openducktor/contracts";
import {
  AgentSessionMessageRefusedError,
  type ContinueInterruptedAgentTurnInput,
  workflowAgentSessionScope,
} from "@openducktor/core";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import {
  codexSessionRuntimeRef,
  codexThreadFixture,
  codexThreadStartResultFixture,
  codexTurnFixture,
  defaultCodexEffectivePolicy,
  expectedThreadConfig,
  makeRuntimeSummary,
  testManagedMcpServer,
  testWorkflowRolePolicy,
} from "./codex-app-server-adapter.test-harness";
import { CodexAppServerAdapter } from "./index";
import type {
  CodexAppServerRequestResult,
  CodexAppServerAdapterOptions,
  CodexAppServerThreadStatus,
  CodexJsonRpcTransport,
} from "./types";

type RecordedCall = { method: string; params: unknown };

const modelCatalogResult = (): CodexAppServerRequestResult => ({
  data: [
    {
      id: "gpt-5",
      additionalSpeedTiers: [],
      availabilityNux: null,
      model: "gpt-5",
      displayName: "GPT-5",
      description: "GPT-5 model",
      hidden: false,
      supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Balanced reasoning" }],
      defaultReasoningEffort: "medium",
      defaultServiceTier: null,
      inputModalities: ["text"],
      modelSpecialty: null,
      multiAgentVersion: null,
      serviceTiers: [],
      supportsPersonality: true,
      isDefault: true,
      upgrade: null,
      upgradeInfo: null,
    },
  ],
  nextCursor: null,
});

const createContinuationAdapter = ({
  threadStatus,
  resumeStatus = threadStatus,
  latestTurnStatus,
  cwd = "/repo",
  threadId = "thread-1",
  turnStartError,
  continuationTurnStatus = "inProgress",
  threadSetNameError,
  directoriesMatch = async (left, right) => left === right,
}: {
  threadStatus: CodexAppServerThreadStatus;
  resumeStatus?: CodexAppServerThreadStatus;
  latestTurnStatus: "completed" | "failed" | "inProgress" | "interrupted";
  cwd?: string;
  threadId?: string;
  turnStartError?: Error;
  continuationTurnStatus?: "failed" | "inProgress" | "interrupted";
  threadSetNameError?: () => Error | undefined;
  directoriesMatch?: CodexAppServerAdapterOptions["directoriesMatch"];
}) => {
  const calls: RecordedCall[] = [];
  let resumeCount = 0;
  const adapter = new CodexAppServerAdapter({
    resolveWorkflowRolePolicy: testWorkflowRolePolicy,
    resolveManagedMcpServer: testManagedMcpServer,
    directoriesMatch,
    runtime: makeRuntimeSummary("runtime-live"),
    transportFactory: (): CodexJsonRpcTransport => ({
      async request({ method, params }) {
        calls.push({ method, params });
        switch (method) {
          case "initialize":
            return {
              codexHome: "/tmp/codex-home",
              platformFamily: "unix",
              platformOs: "macos",
              userAgent: "codex_cli_rs/0.149.0-test",
            };
          case "model/list":
            return modelCatalogResult();
          case "configRequirements/read":
            return { requirements: null };
          case "thread/read":
            return { thread: codexThreadFixture({ id: threadId, cwd, status: threadStatus }) };
          case "thread/turns/list":
            return {
              data: [codexTurnFixture({ id: "turn-1", items: [], status: latestTurnStatus })],
              nextCursor: null,
              backwardsCursor: null,
            };
          case "thread/resume": {
            resumeCount += 1;
            return {
              ...codexThreadStartResultFixture(threadId, "thread/resume"),
              thread: codexThreadFixture({
                id: threadId,
                cwd,
                status: resumeStatus,
                createdAt: 1_778_112_000 + resumeCount,
              }),
            };
          }
          case "thread/name/set": {
            const renameError = threadSetNameError?.();
            if (renameError) {
              throw renameError;
            }
            return {};
          }
          case "turn/start":
            if (turnStartError) {
              throw turnStartError;
            }
            return {
              turn: codexTurnFixture({
                id: "turn-2",
                items: [],
                status: continuationTurnStatus,
              }),
            };
          default:
            return {};
        }
      },
    }),
    subscribeEvents: () => () => {},
    respondServerRequest: async () => {},
  });
  return { adapter, calls };
};

const continuationInput = (
  overrides: Partial<ContinueInterruptedAgentTurnInput> = {},
): ContinueInterruptedAgentTurnInput => ({
  ...codexSessionRuntimeRef("thread-1"),
  ...overrides,
});

const methodsOf = (calls: RecordedCall[]) => calls.map((call) => call.method);

describe("CodexAppServerAdapter interrupted-turn continuation", () => {
  test("keeps directory resolution failures as typed identity mismatches", async () => {
    const cause = new Error("Restore directory access.");
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
      directoriesMatch: async () => {
        throw cause;
      },
    });

    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      reason: "identity_mismatch",
      message: cause.message,
      resumeCause: cause,
    });
    expect(methodsOf(calls)).not.toContain("thread/resume");
    expect(methodsOf(calls)).not.toContain("turn/start");
  });

  test("refuses a continuation when the resumed thread is already active without visible items", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      resumeStatus: { type: "active", activeFlags: [] },
      latestTurnStatus: "interrupted",
    });
    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      nativeOutcome: "not_issued",
      resumeCause: { name: "AgentSessionTurnActiveError" },
    });
    expect(methodsOf(calls)).not.toContain("turn/start");
  });

  test("continues an interrupted latest turn with an empty turn/start input", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
    });

    const summary = await adapter.continueInterruptedTurn(continuationInput());

    expect(summary).toMatchObject({
      externalSessionId: "thread-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
    });
    expect(methodsOf(calls)).toEqual([
      "model/list",
      "thread/read",
      "thread/turns/list",
      "thread/resume",
      "turn/start",
    ]);
    expect(calls.find((call) => call.method === "thread/resume")?.params).toMatchObject({
      config: expectedThreadConfig("repo", specPlanBuildWorkflow.role("build").tools),
      cwd: "/repo",
    });
    // The probe reads the latest turn only, not the whole history.
    expect(calls.find((call) => call.method === "thread/read")?.params).toEqual({
      threadId: "thread-1",
      includeTurns: false,
    });
    expect(calls.find((call) => call.method === "thread/turns/list")?.params).toMatchObject({
      threadId: "thread-1",
      limit: 1,
      sortDirection: "desc",
    });
    const turnStart = calls.find((call) => call.method === "turn/start");
    expect(turnStart?.params).toMatchObject({
      threadId: "thread-1",
      input: [],
      approvalPolicy: "on-request",
    });
  });

  test("tells the model to continue, with a new note for each resume", async () => {
    const continueOnce = async () => {
      const { adapter, calls } = createContinuationAdapter({
        threadStatus: { type: "idle" },
        latestTurnStatus: "interrupted",
      });
      await adapter.continueInterruptedTurn(continuationInput());
      return z
        .record(z.string(), z.unknown())
        .parse(calls.find((call) => call.method === "turn/start")?.params.additionalContext);
    };

    const first = await continueOnce();
    const second = await continueOnce();

    // An empty input gives the model nothing after Codex's "interrupted on purpose" note.
    const note = Object.entries(first).filter(([key]) => key.startsWith("openducktor-resume-"));
    expect(note).toEqual([
      [expect.any(String), { kind: "application", value: expect.stringContaining("Continue") }],
    ]);
    // Codex skips an unchanged context set, so each resume needs its own key.
    expect(Object.keys(second)).not.toContain(note[0]?.[0]);
    // The workflow context stays with the note.
    expect(Object.keys(first).some((key) => key.startsWith("openducktor-workflow-"))).toBe(true);
  });

  test("continues an open imported session without a resume", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
    });
    const input = continuationInput({
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
    });
    const source = await adapter.openExistingSession(input);
    await source.attach();
    calls.length = 0;

    await adapter.continueInterruptedTurn(input);

    // Codex keeps the interrupted thread open and ignores resume overrides while it is subscribed.
    expect(methodsOf(calls)).not.toContain("thread/resume");
    expect(methodsOf(calls)).not.toContain("thread/name/set");
    const turnStart = calls.find((call) => call.method === "turn/start");
    expect(turnStart?.params).not.toHaveProperty("approvalPolicy");
    expect(turnStart?.params).not.toHaveProperty("sandboxPolicy");
    expect(turnStart?.params).not.toHaveProperty("approvalsReviewer");
  });

  test("sends user review when it continues an open Workflow designer session", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
    });
    const input = continuationInput({
      sessionScope: {
        kind: "repository",
        workspaceId: "workspace-1",
        builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      },
      runtimePolicy: {
        kind: "codex",
        policy: {
          ...defaultCodexEffectivePolicy(),
          approvalPolicy: "never",
          approvalsReviewer: "auto_review",
          approvalsReviewerApplies: false,
        },
      },
      systemPrompt: "You are the current Workflow designer.",
    });
    const source = await adapter.openExistingSession(input);
    await source.attach();
    calls.length = 0;

    await adapter.continueInterruptedTurn(input);

    expect(methodsOf(calls)).not.toContain("thread/resume");
    expect(calls.find((call) => call.method === "turn/start")?.params).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
    });
  });

  test("releases the resumed session when the thread rename fails", async () => {
    const { adapter } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
      threadSetNameError: () => new Error("rename rejected"),
    });

    await expect(
      adapter.continueInterruptedTurn(
        continuationInput({
          sessionScope: { kind: "repository", workspaceId: "workspace-1", title: "Fairnest" },
        }),
      ),
    ).rejects.toMatchObject({ reason: "continuation_failed" });

    expect(adapter.listLiveSessionSnapshots("runtime-live")).toEqual([]);
  });

  test("continues an open session without a resume or a rename", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
    });
    const input = continuationInput({
      sessionScope: { kind: "repository", workspaceId: "workspace-1", title: "Fairnest" },
    });
    const resumed = await adapter.resumeSession(input);
    calls.length = 0;

    await adapter.continueInterruptedTurn(input);

    expect(methodsOf(calls)).not.toContain("thread/resume");
    expect(methodsOf(calls)).not.toContain("thread/name/set");
    expect(methodsOf(calls)).toContain("turn/start");
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.startedAt).toBe(resumed.startedAt);
  });

  test("continues an open session with the current runtime policy", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
    });
    await adapter.resumeSession(continuationInput());
    calls.length = 0;

    await adapter.continueInterruptedTurn(
      continuationInput({
        runtimePolicy: {
          kind: "codex",
          policy: { ...defaultCodexEffectivePolicy(), approvalPolicy: "untrusted" },
        },
      }),
    );

    expect(methodsOf(calls)).not.toContain("thread/resume");
    expect(calls.find((call) => call.method === "turn/start")?.params).toMatchObject({
      approvalPolicy: "untrusted",
    });
  });

  test("rejects a continuation whose session scope conflicts with the attached session", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
    });
    await adapter.resumeSession(continuationInput());
    calls.length = 0;

    await expect(
      adapter.continueInterruptedTurn(
        continuationInput({ sessionScope: workflowAgentSessionScope("repo", "task-2", "build") }),
      ),
    ).rejects.toMatchObject({
      reason: "identity_mismatch",
      message: expect.stringContaining("does not match the requested"),
    });

    expect(methodsOf(calls)).not.toContain("thread/resume");
    expect(methodsOf(calls)).not.toContain("turn/start");
  });

  test.each(["active", "idle"] as const)(
    "refuses an in-progress turn with thread status %s",
    async (type) => {
      const { adapter, calls } = createContinuationAdapter({
        threadStatus: type === "active" ? { type, activeFlags: [] } : { type },
        latestTurnStatus: "inProgress",
      });

      await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
        reason: "live_turn",
      });
      expect(methodsOf(calls)).not.toContain("thread/resume");
      expect(methodsOf(calls)).not.toContain("turn/start");
    },
  );

  test("classifies active flags waitingOnApproval as waiting input", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "active", activeFlags: ["waitingOnApproval"] },
      latestTurnStatus: "inProgress",
    });

    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      reason: "waiting_input",
    });
    expect(methodsOf(calls)).not.toContain("thread/resume");
    expect(methodsOf(calls)).not.toContain("turn/start");
  });

  test("refuses a completed turn with status idle", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "completed",
    });

    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      reason: "completed_turn",
    });
    expect(methodsOf(calls)).not.toContain("turn/start");
  });

  test.each(["idle", "systemError"] as const)(
    "continues a failed turn with status %s",
    async (type) => {
      const { adapter, calls } = createContinuationAdapter({
        threadStatus: { type },
        latestTurnStatus: "failed",
      });

      const summary = await adapter.continueInterruptedTurn(continuationInput());

      expect(summary).toMatchObject({ externalSessionId: "thread-1", runtimeKind: "codex" });
      expect(calls.find((call) => call.method === "turn/start")?.params).toMatchObject({
        threadId: "thread-1",
        input: [],
      });
    },
  );

  test("refuses a thread that does not match the stored working directory", async () => {
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
      cwd: "/repo/other",
    });

    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      reason: "identity_mismatch",
    });
    expect(methodsOf(calls)).not.toContain("turn/start");
  });

  test("keeps a rejected turn/start with thread status idle", async () => {
    const message = "Selected model is at capacity. Please try a different model.";
    const { adapter, calls } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "failed",
      turnStartError: new AgentSessionMessageRefusedError(new Error(message)),
    });

    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      reason: "continuation_failed",
      message: `Codex could not continue the interrupted turn for session 'thread-1': ${message}`,
    });
    expect(methodsOf(calls)).toContain("turn/start");
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.activity).toBe("idle");
  });

  test("keeps the continuation turn running when turn/start fails without a native answer", async () => {
    const { adapter } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
      turnStartError: new Error("Codex app-server connection closed."),
    });

    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      reason: "continuation_failed",
    });
    // Codex can still run the turn, so only its native outcome settles it.
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.activity).not.toBe("idle");
  });

  test("reports a typed continuation failure when turn/start ends the turn at once", async () => {
    const { adapter } = createContinuationAdapter({
      threadStatus: { type: "idle" },
      latestTurnStatus: "interrupted",
      continuationTurnStatus: "failed",
    });

    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      reason: "continuation_failed",
      message: expect.stringContaining("ended the continuation turn"),
    });
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.activity).toBe("idle");
  });

  test("reports a missing thread as session_not_found without starting a turn", async () => {
    const calls: RecordedCall[] = [];
    const adapter = new CodexAppServerAdapter({
      resolveWorkflowRolePolicy: testWorkflowRolePolicy,
      resolveManagedMcpServer: testManagedMcpServer,
      directoriesMatch: async (left, right) => left === right,
      runtime: makeRuntimeSummary("runtime-live"),
      transportFactory: (): CodexJsonRpcTransport => ({
        async request({ method, params }) {
          calls.push({ method, params });
          switch (method) {
            case "initialize":
              return {
                codexHome: "/tmp/codex-home",
                platformFamily: "unix",
                platformOs: "macos",
                userAgent: "codex_cli_rs/0.149.0-test",
              };
            case "model/list":
              return modelCatalogResult();
            case "thread/read":
              throw new Error(
                "Codex app-server request thread/read failed for runtime runtime-live: thread not loaded: thread-1",
              );
            default:
              return {};
          }
        },
      }),
      subscribeEvents: () => () => {},
      respondServerRequest: async () => {},
    });

    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      reason: "session_not_found",
      message: "Codex thread 'thread-1' no longer exists on the runtime.",
    });
    expect(methodsOf(calls)).not.toContain("thread/resume");
    expect(methodsOf(calls)).not.toContain("turn/start");
  });

  test("reports a failed probe without starting a turn", async () => {
    const calls: RecordedCall[] = [];
    const adapter = new CodexAppServerAdapter({
      resolveWorkflowRolePolicy: testWorkflowRolePolicy,
      resolveManagedMcpServer: testManagedMcpServer,
      directoriesMatch: async (left, right) => left === right,
      runtime: makeRuntimeSummary("runtime-live"),
      transportFactory: (): CodexJsonRpcTransport => ({
        async request({ method, params }) {
          calls.push({ method, params });
          switch (method) {
            case "initialize":
              return {
                codexHome: "/tmp/codex-home",
                platformFamily: "unix",
                platformOs: "macos",
                userAgent: "codex_cli_rs/0.149.0-test",
              };
            case "model/list":
              return modelCatalogResult();
            case "thread/read":
              throw new Error("thread store unavailable");
            default:
              return {};
          }
        },
      }),
      subscribeEvents: () => () => {},
      respondServerRequest: async () => {},
    });

    await expect(adapter.continueInterruptedTurn(continuationInput())).rejects.toMatchObject({
      reason: "probe_failed",
    });
    expect(methodsOf(calls)).not.toContain("turn/start");
  });
});
