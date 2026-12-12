import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { unbatchedPublications } from "../../test-support/live-publication-test-double";
import { unexpectedNativeRuntimeQueries } from "../../test-support/runtime-query-test-doubles";
import {
  AgentSessionLiveRegistration,
  type AgentSessionSendOptions,
} from "../../ports/agent-session-live-adapter-port";
import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesystemAdapter } from "../filesystem/filesystem-adapter";
import { createCodexDirectoryMatcher } from "../codex/codex-directory-identity";
import { CodexMessageAcceptedError } from "@openducktor/adapters-codex-app-server";
import type {
  CodexAppServerAdapter,
  CodexAppServerAdapterOptions,
  CodexDeniedActionClaim,
  CodexDeniedActionLocator,
  CodexLiveSessionLocator,
  CodexSessionContextUsage,
} from "@openducktor/adapters-codex-app-server";
import {
  type AgentSessionLiveSnapshot,
  type AgentSessionAuthorizedRoot,
  type AgentSessionLiveEnvelope,
  type AgentSessionScope,
  type CodexEffectivePolicy,
  parseCodexAppServerRequestResult,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type CodexAppServerClientRequestMap,
  type CodexAppServerRequestMethod,
  type RuntimeInstanceSummary,
  type FileDiff,
} from "@openducktor/contracts";
import type {
  ForkAgentSessionInput,
  ResumeAgentSessionInput,
  SendAgentUserMessageInput,
  SessionRef,
  StartAgentSessionInput,
} from "@openducktor/core";
import {
  AgentSessionMessageAcceptanceUnknownError,
  AgentSessionTurnActiveError,
  interruptedTurnResumeError,
} from "@openducktor/core";
import { Cause, Effect, Exit, Fiber } from "effect";
import {
  AgentSessionAcceptanceUnknownError,
  AgentSessionBusyError,
  AgentSessionMessageAcceptedError,
} from "../../ports/agent-session-send-error";
import { AgentSessionResumeError } from "../../ports/agent-session-resume-error";
import { createAgentSessionLiveStateService } from "../../application/agent-sessions/agent-session-live-state-service";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
} from "../../effect/host-errors";
import type {
  AgentSessionControlContinueInterruptedTurnInput,
  AgentSessionLiveAdapterChange,
} from "../../ports/agent-session-live-adapter-port";
import type { CodexAppServerPort } from "../../ports/codex-app-server-port";
import type { RuntimeLiveSessionLifecyclePort } from "../../ports/runtime-live-session-lifecycle-port";
import { createCodexLiveSessionAdapterPreparer } from "./codex-live-session-adapter";
import type { CodexSessionController } from "./codex-live-session-adapter-contract";
import { createLiveSessionAdapterRegistry } from "./live-session-adapter-registry";
import { createInMemoryProcessStartAdmission } from "../../test-support/in-memory-process-start-admission";

const codexRepoScope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex",
} as const;

type CodexLiveApprovalReplyInput = Parameters<CodexAppServerAdapter["replyLiveApproval"]>[0];

const runtime: RuntimeInstanceSummary = {
  kind: "codex",
  runtimeProfileId: "codex",
  runtimeId: "runtime-1",
  runtimeRoute: { type: "stdio", identity: "runtime-1" },
  startedAt: "2026-07-16T10:00:00.000Z",
  descriptor: RUNTIME_DESCRIPTORS_BY_KIND.codex,
};

const codexResult = <Method extends CodexAppServerRequestMethod>(
  method: Method,
  value: CodexAppServerClientRequestMap[Method]["result"],
) => parseCodexAppServerRequestResult(method, value);

const threadReadResult = (threadId: string, cwd: string) =>
  codexResult("thread/read", {
    thread: {
      id: threadId,
      extra: null,
      sessionId: threadId,
      forkedFromId: null,
      parentThreadId: null,
      preview: "Test thread",
      ephemeral: false,
      section: null,
      sectionEnteredAt: null,
      projectId: null,
      historyMode: "paginated",
      modelProvider: "openai",
      model: null,
      reasoningEffort: null,
      createdAt: 1,
      updatedAt: 1,
      recencyAt: 1,
      status: { type: "active", activeFlags: [] },
      path: null,
      cwd,
      cliVersion: "0.149.0-test",
      source: "appServer",
      canAcceptDirectInput: true,
      threadSource: null,
      agentNickname: null,
      agentRole: null,
      gitInfo: null,
      name: null,
      turns: [],
    },
  });

const ref = {
  ...codexRepoScope,
  workingDirectory: "/repo/worktree",
  externalSessionId: "thread-1",
};

const codexPolicy: CodexEffectivePolicy = {
  sandboxMode: "workspace-write",
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  commandNetworkAccess: false,
  approvalsReviewerApplies: true,
};

const resolveRuntimePolicy = (_input: { sessionScope: AgentSessionScope }) =>
  Effect.succeed(codexPolicy);

const noBackgroundFailure = () => Effect.void;

const directoriesMatch = createCodexDirectoryMatcher({
  canonicalize: (path) => Effect.succeed(path),
});

const mcpServerConfigFor = (workspaceId: string) => ({
  command: ["odt-mcp", "--stdio"] as const,
  environment: {
    ODT_WORKSPACE_ID: workspaceId,
    ODT_HOST_URL: "http://127.0.0.1:4000",
    ODT_HOST_TOKEN: "host-token",
    ODT_FORBID_WORKSPACE_ID_INPUT: "true",
    ODT_ALLOWED_TOOLS: "odt_read_task",
    ODT_RUNTIME_KIND: "codex",
  },
});

const resolveMcpServerConfig = (workspaceId: string) =>
  Effect.succeed(mcpServerConfigFor(workspaceId));

const liveSnapshot = (): AgentSessionLiveSnapshot => ({
  ref,
  activity: "waiting_for_permission",
  title: "Live Codex session",
  startedAt: "2026-07-16T10:01:00.000Z",
  pendingApprovals: [
    {
      requestId: "pending-opaque-1",
      requestType: "command_execution",
      title: "Run command",
      command: { command: "bun test", workingDirectory: "/repo/worktree" },
      supportedReplyOutcomes: ["approve_once", "reject"],
    },
  ],
  pendingQuestions: [],
  contextUsage: null,
});

const codexAppServer = {
  request: () => Effect.die(new Error("Unexpected request")),
  listThreadTurns: () => Effect.die(new Error("Unexpected listThreadTurns")),
  listLoadedThreads: () => Effect.die(new Error("Unexpected listLoadedThreads")),
  listThreads: () => Effect.die(new Error("Unexpected listThreads")),
  respond: () => Effect.die(new Error("Unexpected respond")),
} satisfies CodexAppServerPort &
  import("../../ports/codex-session-history-port").CodexSessionHistoryPort;

const createLifecycle = (changes: AgentSessionLiveAdapterChange[]) =>
  ({
    registerRuntimeAdapter: () => Effect.void,
    releaseRuntime: () => Effect.succeed([]),
    createRuntimeRegistration: (binding) =>
      new AgentSessionLiveRegistration(binding, (mutation) =>
        mutation.pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              changes.push(...result.changes);
            }),
          ),
          Effect.map((result) => result.value),
        ),
      ),
  }) satisfies RuntimeLiveSessionLifecyclePort;

type ControllerHarnessOptions = {
  settleGeneratedImages?: CodexAppServerAdapter["settleGeneratedImages"];
  initialSnapshots?: AgentSessionLiveSnapshot[];
  releaseRuntime?: () => void;
  liveContextUsage?: CodexSessionContextUsage | null;
  persistedContextUsage?: CodexSessionContextUsage | null;
  sessionDiffs?: FileDiff[];
  continueInterruptedTurnError?: Error;
  pauseGoalForStopError?: Error;
  stopBackgroundTaskError?: Error;
};

type CodexGoalControlCall = Parameters<CodexSessionController["controlGoal"]>[0];

type AgentControlInputs = {
  starts: StartAgentSessionInput[];
  resumes: ResumeAgentSessionInput[];
  continuations: AgentSessionControlContinueInterruptedTurnInput[];
  forks: ForkAgentSessionInput[];
  sends: SendAgentUserMessageInput[];
};

/** The denied action calls that a test controller records, and the outcomes that it returns. */
type DeniedActionHarness = {
  calls: Array<{ method: string; callId: string; failure?: string }>;
  claim: CodexDeniedActionClaim;
  allowError: Error | null;
};

const createControllerHarness = ({
  settleGeneratedImages = () => [],
  initialSnapshots = [liveSnapshot()],
  releaseRuntime = () => undefined,
  liveContextUsage = { totalTokens: 123, contextWindow: 1_000 },
  persistedContextUsage = { totalTokens: 456, contextWindow: 2_000 },
  sessionDiffs = [],
  continueInterruptedTurnError,
  pauseGoalForStopError,
  stopBackgroundTaskError,
}: ControllerHarnessOptions = {}) => {
  let options: CodexAppServerAdapterOptions | null = null;
  let snapshots = initialSnapshots;
  const rawEvents: unknown[] = [];
  const liveContextLoads: unknown[] = [];
  const policyBoundContextLoads: unknown[] = [];
  const sessionDiffLoads: unknown[] = [];
  const sendOptions: Array<AgentSessionSendOptions | undefined> = [];
  const controlInputs: AgentControlInputs = {
    starts: [],
    resumes: [],
    continuations: [],
    forks: [],
    sends: [],
  };
  const goalControls: CodexGoalControlCall[] = [];
  const approvalReplies: CodexLiveApprovalReplyInput[] = [];
  const deniedActions: DeniedActionHarness = {
    calls: [],
    claim: { kind: "claimed" },
    allowError: null,
  };
  const setDeniedAction = (
    deniedAction: NonNullable<AgentSessionLiveSnapshot["deniedActions"]>[number],
  ) => {
    const snapshot = snapshots[0];
    if (snapshot) snapshots = [{ ...snapshot, deniedActions: [deniedAction] }];
  };
  const goalPausesForStop: SessionRef[] = [];
  const goalInputs = { controls: goalControls, pausesForStop: goalPausesForStop };
  const backgroundTaskStops: Array<Parameters<CodexSessionController["stopBackgroundTask"]>[0]> =
    [];
  const controlSummary = {
    externalSessionId: "thread-1",
    runtimeKind: "codex" as const,
    workingDirectory: "/repo/worktree",
    title: "Live Codex session",
    sessionAssociation: {
      kind: "workflow",
      workspaceId: "repo",
      taskId: "task-1",
      role: "build",
    } as const,
    startedAt: "2026-07-16T10:01:00.000Z",
    status: "running" as const,
  };
  return {
    createController: (nextOptions: CodexAppServerAdapterOptions) => {
      options = nextOptions;
      return {
        ...unexpectedNativeRuntimeQueries,
        generateText: async () => {
          throw new Error("Unexpected text generation");
        },
        generateJson: async () => {
          throw new Error("Unexpected JSON generation");
        },
        listAssetSkills: async () => {
          throw new Error("Unexpected asset skill read");
        },
        startAssetThread: async () => {
          throw new Error("Unexpected asset thread");
        },
        releaseAssetThread: async () => {
          throw new Error("Unexpected asset thread release");
        },
        listMcpServerStatuses: async () => {
          throw new Error("Unexpected MCP status read");
        },
        startMcpOauthLogin: async () => {
          throw new Error("Unexpected MCP sign-in");
        },
        subscribeMcpNotifications: async () => {
          throw new Error("Unexpected MCP notification subscription");
        },
        requestSkillCatalogReload: () => {
          throw new Error("Unexpected skill catalog reload");
        },
        resolvePendingApproval: () => {
          throw new Error("unexpected pending approval resolution");
        },
        listSessionMetadataPage: async () => {
          throw new Error("Unexpected listing");
        },
        getSessionMetadata: async () => {
          throw new Error("Unexpected inspection");
        },
        openExistingSession: async () => {
          throw new Error("Unexpected preparation");
        },
        beginGeneratedImageBatch: async () => {
          throw new Error("Unexpected beginGeneratedImageBatch");
        },
        describeGeneratedImages: async () => {
          throw new Error("Unexpected describeGeneratedImages");
        },
        releaseGeneratedImageBatch: () => {
          throw new Error("Unexpected releaseGeneratedImageBatch");
        },
        resolveGeneratedImageSource: async () => {
          throw new Error("Unexpected generated image read");
        },
        settleGeneratedImages,
        prepareRuntime: async (runtimeId: string) => {
          await nextOptions.subscribeEvents?.(runtimeId, (event) => rawEvents.push(event));
        },
        listLiveSessionSnapshots: () => snapshots,
        loadLiveSessionContextUsage: async (input: CodexLiveSessionLocator) => {
          liveContextLoads.push(input);
          const usage = liveContextUsage;
          const snapshot = snapshots[0];
          if (!snapshot) {
            throw new Error("Expected a live Codex snapshot before loading context.");
          }
          snapshots = [{ ...snapshot, contextUsage: usage }];
          return usage;
        },
        loadSessionContextUsage: async (
          input: Parameters<CodexAppServerAdapter["loadSessionContextUsage"]>[0],
        ) => {
          policyBoundContextLoads.push(input);
          const usage = persistedContextUsage;
          const nextSnapshot: AgentSessionLiveSnapshot = {
            ...liveSnapshot(),
            ref: {
              runnerId: input.runnerId,
              workspaceId: input.workspaceId,
              runtimeKind: "codex",
              workingDirectory: input.workingDirectory,
              externalSessionId: input.externalSessionId,
            },
            contextUsage: usage,
          };
          if (input.sessionScope?.kind === "repository") {
            nextSnapshot.repositoryScope = input.sessionScope;
          }
          snapshots = [nextSnapshot];
          return usage;
        },
        loadSessionDiff: async (input: Parameters<CodexAppServerAdapter["loadSessionDiff"]>[0]) => {
          sessionDiffLoads.push(input);
          return sessionDiffs;
        },
        loadSessionMcpServers: async () => ({ availability: "not_live" as const }),
        readConfigLayers: async () => [],
        claimDeniedAction: (locator: CodexDeniedActionLocator) => {
          deniedActions.calls.push({ method: "claim", callId: locator.callId });
          if (deniedActions.claim.kind === "claimed")
            setDeniedAction({ callId: locator.callId, state: "sending" });
          return deniedActions.claim;
        },
        releaseDeniedActionClaim: (locator: CodexDeniedActionLocator, failure: string) => {
          deniedActions.calls.push({ method: "release", callId: locator.callId, failure });
          setDeniedAction({ callId: locator.callId, state: "available", failure });
        },
        allowDeniedAction: async (locator: CodexDeniedActionLocator) => {
          deniedActions.calls.push({ method: "allow", callId: locator.callId });
          if (deniedActions.allowError) throw deniedActions.allowError;
          setDeniedAction({ callId: locator.callId, state: "allowed" });
        },
        replyLiveApproval: async (input: CodexLiveApprovalReplyInput) => {
          approvalReplies.push(input);
          const snapshot = snapshots[0];
          if (!snapshot) {
            throw new Error("Expected a live Codex snapshot before replying to approval.");
          }
          snapshots = [
            {
              ...snapshot,
              activity: "running",
              pendingApprovals: [],
            },
          ];
        },
        replyLiveQuestion: async () => ({
          type: "assistant_part" as const,
          externalSessionId: "thread-1",
          timestamp: "2026-07-16T10:02:00.000Z",
          part: {
            kind: "tool" as const,
            messageId: "question-1",
            partId: "question-1",
            callId: "question-1",
            tool: "request_user_input",
            toolType: "question" as const,
            status: "completed" as const,
            input: {},
            output: "{}",
          },
        }),
        replyQuestion: async () => ({
          type: "user_message" as const,
          externalSessionId: "thread-1",
          timestamp: "2026-07-16T10:02:00.000Z",
          messageId: "question-reply-1",
          message: "Answer",
          parts: [{ kind: "text" as const, text: "Answer" }],
          state: "read" as const,
          resolvedQuestionRequestIds: ["question-1"],
        }),
        releaseRuntime: () => {
          snapshots = [];
          releaseRuntime();
        },
        startSession: async (input: StartAgentSessionInput) => {
          controlInputs.starts.push(input);
          return controlSummary;
        },
        resumeSession: async (input: ResumeAgentSessionInput) => {
          controlInputs.resumes.push(input);
          return controlSummary;
        },
        continueInterruptedTurn: async (
          input: Parameters<CodexSessionController["continueInterruptedTurn"]>[0],
        ) => {
          controlInputs.continuations.push(input);
          if (continueInterruptedTurnError) {
            throw continueInterruptedTurnError;
          }
          return controlSummary;
        },
        readLatestUsageLimitStop: async () => {
          throw new Error("Unexpected usage limit stop read");
        },
        readUsageLimitRecovery: async () => {
          throw new Error("Unexpected usage recovery read");
        },
        forkSession: async (input: ForkAgentSessionInput) => {
          controlInputs.forks.push(input);
          return controlSummary;
        },
        sendUserMessage: async (
          input: SendAgentUserMessageInput,
          options?: AgentSessionSendOptions,
        ) => {
          controlInputs.sends.push(input);
          sendOptions.push(options);
          return {
            type: "user_message" as const,
            externalSessionId: "thread-1",
            timestamp: "2026-07-16T10:02:00.000Z",
            messageId: "message-1",
            message: "Hello",
            parts: [{ kind: "text" as const, text: "Hello" }],
            state: "queued" as const,
          };
        },
        controlGoal: async (input: CodexGoalControlCall) => {
          goalInputs.controls.push(input);
          snapshots = snapshots.map((snapshot) => ({
            ...snapshot,
            goal: { objective: "Ship the release", status: "active" },
          }));
          return { type: "command_accepted" as const, commandName: "goal" as const };
        },
        pauseGoalForStop: async (input: SessionRef) => {
          goalInputs.pausesForStop.push(input);
          if (pauseGoalForStopError) throw pauseGoalForStopError;
        },
        updateSessionModel: async (
          input: Parameters<CodexAppServerAdapter["updateSessionModel"]>[0],
        ) => {
          snapshots = snapshots.map((snapshot) => {
            if (snapshot.ref.externalSessionId !== input.externalSessionId) return snapshot;
            const updated = { ...snapshot };
            if (input.model) updated.model = input.model;
            else delete updated.model;
            return updated;
          });
        },
        updateSessionTitle: async (
          input: Parameters<CodexAppServerAdapter["updateSessionTitle"]>[0],
        ) => {
          snapshots = snapshots.map((snapshot) =>
            snapshot.ref.externalSessionId === input.externalSessionId
              ? { ...snapshot, title: input.title }
              : snapshot,
          );
          return {
            status: "renamed" as const,
            summary: { ...controlSummary, title: input.title },
          };
        },
        stopSession: async () => {
          snapshots = [];
        },
        stopBackgroundTask: async (
          input: Parameters<CodexSessionController["stopBackgroundTask"]>[0],
        ) => {
          backgroundTaskStops.push(input);
          if (stopBackgroundTaskError) throw stopBackgroundTaskError;
          snapshots = snapshots.map((snapshot) => {
            const { backgroundTasks: _tasks, ...rest } = snapshot;
            return rest;
          });
        },
        releaseSession: async (input: Parameters<CodexAppServerAdapter["releaseSession"]>[0]) => {
          snapshots = snapshots.filter(
            (snapshot) => snapshot.ref.externalSessionId !== input.externalSessionId,
          );
        },
      };
    },
    getOptions: () => {
      if (!options) {
        throw new Error("Controller was not created.");
      }
      return options;
    },
    rawEvents,
    liveContextLoads,
    policyBoundContextLoads,
    sessionDiffLoads,
    controlInputs,
    goalInputs,
    backgroundTaskStops,
    sendOptions,
    approvalReplies,
    deniedActions,
  };
};

describe("createCodexLiveSessionAdapterPreparer", () => {
  test("loads saved history through a directory symlink and rejects invalid or different directories", async () => {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), "odt-codex-directory-"));
    const nativeDirectory = join(temporaryDirectory, "native-worktree");
    const savedDirectory = join(temporaryDirectory, "saved-worktree");
    const otherDirectory = join(temporaryDirectory, "other-worktree");
    await mkdir(nativeDirectory);
    await mkdir(otherDirectory);
    await symlink(
      nativeDirectory,
      savedDirectory,
      process.platform === "win32" ? "junction" : "dir",
    );
    const nativeCwd = await realpath(nativeDirectory);
    let returnedCwd = nativeCwd;
    const savedRef = { ...ref, workingDirectory: savedDirectory };
    const historyRequests: unknown[] = [];
    const canonicalizeRequests: string[] = [];
    const filesystem = createFilesystemAdapter();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch: createCodexDirectoryMatcher({
          canonicalize: (path) => {
            canonicalizeRequests.push(path);
            return filesystem.canonicalize(path);
          },
        }),
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer: {
          ...codexAppServer,
          request: (input) => {
            if (input.method !== "thread/read") {
              return Effect.die(new Error(`Unexpected request ${input.method}`));
            }
            return Effect.succeed(threadReadResult(ref.externalSessionId, returnedCwd));
          },
          listThreadTurns: (input) => {
            historyRequests.push(input);
            return Effect.succeed({ data: [], nextCursor: null, backwardsCursor: null });
          },
        },
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
      })(runtime),
    );
    const loadHistory = (workingDirectory: string) =>
      prepared.adapter.queries.loadSessionHistory({
        ...savedRef,
        workingDirectory,
        sessionScope: { kind: "repository", workspaceId: "repo" },
        runtimePolicy: { kind: "codex", policy: codexPolicy },
      });
    try {
      const history = await Effect.runPromise(loadHistory(savedDirectory));
      expect(history).toEqual([]);
      expect(historyRequests).toEqual([
        expect.objectContaining({ runtimeId: runtime.runtimeId, threadId: ref.externalSessionId }),
      ]);
      expect(await Effect.runPromise(prepared.adapter.listSnapshots())).toEqual([]);
      for (const [workingDirectory, nativeDirectory, code] of [
        [".", process.cwd(), "scope_mismatch"],
        ["", nativeCwd, "request_failed"],
        [process.cwd(), ".", "scope_mismatch"],
        [savedDirectory, "", "scope_mismatch"],
      ] as const) {
        returnedCwd = nativeDirectory;
        const canonicalizeCount = canonicalizeRequests.length;
        const result = await Effect.runPromise(Effect.result(loadHistory(workingDirectory)));
        expect(result._tag).toBe("Failure");
        if (result._tag !== "Failure") throw new Error("Expected directory mismatch");
        expect(result.failure).toMatchObject({
          _tag: "RuntimeQueryError",
          failure: { code },
        });
        expect(canonicalizeRequests).toHaveLength(canonicalizeCount);
        expect(historyRequests).toHaveLength(1);
      }
      returnedCwd = nativeCwd;
      for (const [workingDirectory, code] of [
        [otherDirectory, "scope_mismatch"],
        [join(temporaryDirectory, "missing-worktree"), "request_failed"],
      ] as const) {
        const failure = await Effect.runPromise(Effect.flip(loadHistory(workingDirectory)));
        expect(failure).toMatchObject({ _tag: "RuntimeQueryError", failure: { code } });
        if (code === "request_failed") {
          expect(failure.cause).toMatchObject({
            _tag: "HostOperationError",
            operation: "filesystem.canonicalize",
          });
        }
      }
      expect(historyRequests).toHaveLength(1);
      await rm(nativeDirectory, { recursive: true });
      const canonicalizeCount = canonicalizeRequests.length;
      for (const workingDirectory of [nativeCwd, "."]) {
        returnedCwd = workingDirectory;
        expect(await Effect.runPromise(loadHistory(workingDirectory))).toEqual([]);
        expect(canonicalizeRequests).toHaveLength(canonicalizeCount);
      }
      expect(historyRequests).toHaveLength(3);
    } finally {
      await Effect.runPromise(prepared.discard());
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });

  test.each(["start", "fork"] as const)(
    "records ownership before publishing a Codex %s without a saved record",
    async (operation) => {
      const sessionScope = { kind: "repository" as const, workspaceId: "repo" };
      const publishedRoots: AgentSessionAuthorizedRoot[][] = [];
      const service = createAgentSessionLiveStateService({
        processStartAdmission: createInMemoryProcessStartAdmission(),
        batchPublications: unbatchedPublications,
        adapterRegistry: createLiveSessionAdapterRegistry(),
        runtimeAdmission: { admit: (_kind, effect) => effect },
        faultLog: () => Effect.void,
        publish: (event) => {
          if (event.type === "session_upsert")
            publishedRoots.push(
              service.readStartedRoots({ runnerId: ref.runnerId, workspaceId: ref.workspaceId }),
            );
        },
      });
      const harness = createControllerHarness({ initialSnapshots: [] });
      let snapshots: AgentSessionLiveSnapshot[] = [];
      const prepared = await Effect.runPromise(
        createCodexLiveSessionAdapterPreparer({
          readRuntimeVersion: () => "0.171.0",
          readEnv: () => ({}),
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          directoriesMatch,
          resolveMcpServerConfig,
          prepareImageGenerations: async () => {
            throw new Error("Unexpected image preparation");
          },
          liveSessionLifecycle: service,
          codexAppServer,
          onBackgroundFailure: noBackgroundFailure,
          resolveRuntimePolicy,
          createController: (options) => {
            const controller = harness.createController(options);
            return {
              ...controller,
              listLiveSessionSnapshots: () => snapshots,
              startSession: async (input) => {
                const summary = await controller.startSession(input);
                snapshots = [{ ...liveSnapshot(), repositoryScope: sessionScope }];
                return summary;
              },
              forkSession: async (input) => {
                const summary = await controller.forkSession(input);
                snapshots = [{ ...liveSnapshot(), repositoryScope: sessionScope }];
                return summary;
              },
              releaseSession: async () => {
                snapshots = [];
              },
            };
          },
        })(runtime),
      );
      await Effect.runPromise(service.registerRuntimeAdapter(prepared.adapter));
      await Effect.runPromise(prepared.startForwarding());
      try {
        const input = { ...ref, sessionScope, systemPrompt: "Instructions" };
        if (operation === "start") await Effect.runPromise(service.startSession(input));
        else
          await Effect.runPromise(
            service.forkSession({ ...input, parentExternalSessionId: "parent-1" }),
          );
        const root = { ...ref, runtimeProfileId: "codex", sessionScope };
        expect(
          service.readStartedRoots({ runnerId: ref.runnerId, workspaceId: ref.workspaceId }),
        ).toEqual([root]);
        expect(publishedRoots).toEqual([[root]]);
        await Effect.runPromise(service.releaseSession(ref));
        expect(
          service.readStartedRoots({ runnerId: ref.runnerId, workspaceId: ref.workspaceId }),
        ).toEqual([]);
      } finally {
        await Effect.runPromise(service.releaseRuntime(runtime.runtimeId));
      }
    },
  );

  test("binds the native controller to the workspace MCP server of each session workspace", async () => {
    const harness = createControllerHarness();
    const resolvedWorkspaces: string[] = [];
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig: (workspaceId) =>
          workspaceId === "workspace-missing"
            ? Effect.fail(
                new HostOperationError({
                  operation: "test.resolveMcpServerConfig",
                  message: "Workspace is not registered. Add the repository in OpenDucktor.",
                }),
              )
            : Effect.sync(() => {
                resolvedWorkspaces.push(workspaceId);
                return mcpServerConfigFor(workspaceId);
              }),
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation.");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    const resolve = harness.getOptions().resolveManagedMcpServer;

    await expect(resolve("workspace-a")).resolves.toEqual(mcpServerConfigFor("workspace-a"));
    await expect(resolve("workspace-b")).resolves.toEqual(mcpServerConfigFor("workspace-b"));
    await expect(resolve("workspace-missing")).rejects.toThrow(
      "Workspace is not registered. Add the repository in OpenDucktor.",
    );
    expect(resolvedWorkspaces).toEqual(["workspace-a", "workspace-b"]);
    await Effect.runPromise(prepared.discard());
  });

  test("scans native sessions of the shared runtime without a runtime repository", async () => {
    const harness = createControllerHarness();
    const listings: unknown[] = [];
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation.");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: (options) => ({
          ...harness.createController(options),
          listSessionMetadataPage: async (input) => {
            listings.push({ runtimeId: input.runtimeId, pageToken: input.pageToken });
            return { sessions: [], nextPageToken: null };
          },
        }),
      })(runtime),
    );
    const reader = prepared.adapter.sessionImport.scanSessions({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo-b",
      signal: new AbortController().signal,
    });

    await expect(Effect.runPromise(reader.next())).resolves.toEqual({ done: false, value: [] });
    await expect(Effect.runPromise(reader.next())).resolves.toEqual({
      done: true,
      value: undefined,
    });
    expect(listings).toEqual([{ runtimeId: runtime.runtimeId, pageToken: undefined }]);
    await Effect.runPromise(prepared.discard());
  });

  test("shares question history when it rebuilds a runtime adapter", async () => {
    const harness = createControllerHarness();
    const histories: CodexAppServerAdapterOptions["questionHistory"][] = [];
    const prepare = createCodexLiveSessionAdapterPreparer({
      readRuntimeVersion: () => "0.171.0",
      readEnv: () => ({}),
      resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
      directoriesMatch,
      resolveMcpServerConfig,
      prepareImageGenerations: async () => {
        throw new Error("Unexpected image preparation.");
      },
      liveSessionLifecycle: createLifecycle([]),
      codexAppServer,
      onBackgroundFailure: noBackgroundFailure,
      resolveRuntimePolicy,
      createController: (options) => {
        histories.push(options.questionHistory);
        return harness.createController(options);
      },
    });

    const first = await Effect.runPromise(prepare(runtime));
    await Effect.runPromise(first.discard());
    const second = await Effect.runPromise(prepare(runtime));
    await Effect.runPromise(second.discard());

    expect(histories).toHaveLength(2);
    expect(histories[0]).toBeDefined();
    expect(histories[1]).toBe(histories[0]);
  });

  test("preserves a control model change through text deltas and removes only the released session", async () => {
    const originalModel = {
      providerId: "openai",
      modelId: "gpt-5",
      variant: "medium",
    };
    const nextModel = { ...originalModel, variant: "high" };
    const initial = { ...liveSnapshot(), model: originalModel };
    const idle = {
      ...liveSnapshot(),
      ref: { ...ref, externalSessionId: "idle-thread" },
      activity: "idle" as const,
      pendingApprovals: [],
    };
    const changes: AgentSessionLiveAdapterChange[] = [];
    const harness = createControllerHarness({ initialSnapshots: [initial, idle] });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation.");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());
    if (!prepared.adapter.supportsSessionControl)
      throw new Error("Expected Codex session controls.");
    const adapter = prepared.adapter;
    const onMutation = harness.getOptions().onLiveSessionMutation;
    if (!onMutation) throw new Error("Expected Codex mutation callback.");
    const changed = { ...initial, model: nextModel };
    try {
      await onMutation({
        runtimeId: runtime.runtimeId,
        snapshotMode: "full",
        snapshots: [initial, idle],
        transcriptEvents: [],
        catalogInvalidated: false,
      });
      expect(await Effect.runPromise(adapter.listSnapshots())).toEqual([initial, idle]);
      changes.length = 0;
      await Effect.runPromise(
        adapter.updateSessionModel({
          ...ref,
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          model: nextModel,
        }),
      );
      expect(changes).toEqual([{ type: "session_upsert", snapshot: changed }]);
      changes.length = 0;
      for (const delta of ["first", "second", "third"]) {
        await onMutation({
          runtimeId: runtime.runtimeId,
          snapshotMode: "delta",
          snapshots: [],
          removedRefs: [],
          catalogInvalidated: false,
          transcriptEvents: [
            {
              type: "assistant_delta",
              sessionRef: ref,
              externalSessionId: ref.externalSessionId,
              timestamp: "2026-07-16T10:02:00.000Z",
              messageId: "message-1",
              channel: "text",
              delta,
            },
          ],
        });
      }
      expect(changes.map((change) => change.type)).toEqual([
        "transcript_event",
        "transcript_event",
        "transcript_event",
      ]);
      expect(
        changes.flatMap((change) =>
          change.type === "transcript_event" && change.event.type === "assistant_delta"
            ? [change.event.delta]
            : [],
        ),
      ).toEqual(["first", "second", "third"]);
      expect(await Effect.runPromise(adapter.listSnapshots())).toEqual([changed, idle]);
      changes.length = 0;
      await Effect.runPromise(adapter.releaseSession(ref));
      expect(changes).toEqual([{ type: "session_removed", ref }]);
      expect(await Effect.runPromise(adapter.readSnapshot(ref))).toEqual({ type: "missing", ref });
      await onMutation({
        runtimeId: runtime.runtimeId,
        snapshotMode: "delta",
        snapshots: [],
        removedRefs: [],
        transcriptEvents: [],
        catalogInvalidated: false,
      });
      expect(await Effect.runPromise(adapter.listSnapshots())).toEqual([idle]);
    } finally {
      await Effect.runPromise(prepared.discard());
    }
  });

  test("exposes the controller's streamed session diff through the host adapter", async () => {
    const sessionDiffs = [
      {
        file: "src/app.ts",
        type: "modified",
        additions: 1,
        deletions: 1,
        diff: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n",
      },
    ];
    const harness = createControllerHarness({ sessionDiffs });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );

    const loadSessionDiff = prepared.adapter.loadSessionDiff;
    expect(loadSessionDiff).toBeDefined();
    if (!loadSessionDiff) {
      throw new Error("Codex host adapter is missing loadSessionDiff.");
    }
    await expect(
      Effect.runPromise(loadSessionDiff({ ...ref, runtimeHistoryAnchor: "turn-1" })),
    ).resolves.toEqual(sessionDiffs);
    expect(harness.sessionDiffLoads).toEqual([{ ...ref, runtimeHistoryAnchor: "turn-1" }]);
  });

  test("interrupts an active Codex turn before releasing its live projection", async () => {
    const calls: unknown[] = [];
    const interruptingCodexAppServer = {
      ...codexAppServer,
      request: (input: Parameters<CodexAppServerPort["request"]>[0]) => {
        calls.push(input);
        if (input.method === "thread/read") {
          return Effect.succeed(threadReadResult("thread-1", "/repo/worktree"));
        }
        if (input.method === "thread/turns/list") {
          return Effect.succeed(
            codexResult("thread/turns/list", {
              data: [
                {
                  id: "turn-1",
                  startedAt: 1_778_112_001,
                  completedAt: null,
                  durationMs: null,
                  error: null,
                  items: [],
                  itemsView: "summary",
                  status: "inProgress",
                },
              ],
              nextCursor: null,
              backwardsCursor: null,
            }),
          );
        }
        return Effect.succeed(codexResult("turn/interrupt", {}));
      },
    } satisfies CodexAppServerPort &
      import("../../ports/codex-session-history-port").CodexSessionHistoryPort;
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer: interruptingCodexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );

    await Effect.runPromise(prepared.adapter.stopSession(ref));

    expect(calls).toEqual([
      {
        runtimeId: "runtime-1",
        method: "thread/read",
        params: { threadId: "thread-1", includeTurns: false },
      },
      {
        runtimeId: "runtime-1",
        method: "thread/turns/list",
        params: {
          threadId: "thread-1",
          limit: 20,
          sortDirection: "desc",
          itemsView: "summary",
        },
      },
      {
        runtimeId: "runtime-1",
        method: "turn/interrupt",
        params: { threadId: "thread-1", turnId: "turn-1" },
      },
    ]);
    await expect(Effect.runPromise(prepared.adapter.listSnapshots())).resolves.toEqual([]);
  });

  test("pauses an active goal before it interrupts the turn, and a failed pause fails Stop", async () => {
    const calls: string[] = [];
    const recordingCodexAppServer = {
      ...codexAppServer,
      request: (input: Parameters<CodexAppServerPort["request"]>[0]) => {
        calls.push(input.method);
        return input.method === "thread/read"
          ? Effect.succeed(threadReadResult("thread-1", "/repo/worktree"))
          : Effect.succeed(
              codexResult("thread/turns/list", {
                data: [],
                nextCursor: null,
                backwardsCursor: null,
              }),
            );
      },
    } satisfies CodexAppServerPort &
      import("../../ports/codex-session-history-port").CodexSessionHistoryPort;
    const prepare = (harness: ReturnType<typeof createControllerHarness>) =>
      Effect.runPromise(
        createCodexLiveSessionAdapterPreparer({
          readRuntimeVersion: () => "0.171.0",
          readEnv: () => ({}),
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          directoriesMatch,
          resolveMcpServerConfig,
          prepareImageGenerations: async () => {
            throw new Error("Unexpected image preparation");
          },
          liveSessionLifecycle: createLifecycle([]),
          codexAppServer: recordingCodexAppServer,
          onBackgroundFailure: noBackgroundFailure,
          resolveRuntimePolicy,
          createController: harness.createController,
        })(runtime),
      );

    const harness = createControllerHarness();
    const prepared = await prepare(harness);
    await Effect.runPromise(prepared.adapter.stopSession(ref));
    expect(harness.goalInputs.pausesForStop).toEqual([ref]);
    expect(calls).toEqual(["thread/read", "thread/turns/list"]);

    calls.length = 0;
    const refusing = createControllerHarness({
      pauseGoalForStopError: new Error(
        "Codex could not pause the goal, so the session did not stop: goals feature is disabled",
      ),
    });
    const refusingAdapter = await prepare(refusing);
    const stopped = await Effect.runPromise(Effect.flip(refusingAdapter.adapter.stopSession(ref)));
    expect(stopped.message).toContain("goals feature is disabled");
    expect(calls).toEqual([]);
  });

  test("runs a goal action through the controller and publishes the reported goal", async () => {
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    const sessionScope = {
      kind: "workflow" as const,
      workspaceId: "repo",
      taskId: "task-1",
      role: "build" as const,
    };
    const onSent = () => undefined;

    const accepted = await Effect.runPromise(
      prepared.adapter.controlGoal(
        { ...ref, sessionScope, command: { kind: "set", objective: "Ship the release" } },
        { onSent },
      ),
    );

    expect(accepted).toEqual({ type: "command_accepted", commandName: "goal" });
    expect(harness.goalInputs.controls).toMatchObject([
      { ...ref, command: { kind: "set", objective: "Ship the release" } },
    ]);
    const [snapshot] = await Effect.runPromise(prepared.adapter.listSnapshots());
    expect(snapshot?.goal).toEqual({ objective: "Ship the release", status: "active" });
  });

  test("stops one background task through the controller and reports a Codex failure", async () => {
    const backgroundTask = {
      taskId: "thread-1:dev",
      kind: "command" as const,
      title: "bun run dev",
      stop: { allowed: true as const },
    };
    const prepare = (harness: ReturnType<typeof createControllerHarness>) =>
      Effect.runPromise(
        createCodexLiveSessionAdapterPreparer({
          readRuntimeVersion: () => "0.171.0",
          readEnv: () => ({}),
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          directoriesMatch,
          resolveMcpServerConfig,
          prepareImageGenerations: async () => {
            throw new Error("Unexpected image preparation");
          },
          liveSessionLifecycle: createLifecycle([]),
          codexAppServer,
          onBackgroundFailure: noBackgroundFailure,
          resolveRuntimePolicy,
          createController: harness.createController,
        })(runtime),
      );
    const input = { ...ref, taskId: backgroundTask.taskId };

    const harness = createControllerHarness({
      initialSnapshots: [{ ...liveSnapshot(), backgroundTasks: [backgroundTask] }],
    });
    const prepared = await prepare(harness);
    await Effect.runPromise(prepared.adapter.stopBackgroundTask(input));
    expect(harness.backgroundTaskStops).toEqual([input]);
    const [snapshot] = await Effect.runPromise(prepared.adapter.listSnapshots());
    expect(snapshot).not.toHaveProperty("backgroundTasks");

    const failing = createControllerHarness({
      initialSnapshots: [{ ...liveSnapshot(), backgroundTasks: [backgroundTask] }],
      stopBackgroundTaskError: new Error(
        "Codex did not stop the background command 'bun run dev'. The command still runs.",
      ),
    });
    const failingAdapter = await prepare(failing);
    const failure = await Effect.runPromise(
      Effect.flip(failingAdapter.adapter.stopBackgroundTask(input)),
    );
    expect(failure._tag).toBe("HostOperationError");
    expect(failure.message).toBe(
      "Codex did not stop the background command 'bun run dev'. The command still runs.",
    );
  });

  test("retains acceptance when the live projection cannot publish", async () => {
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: {
          ...createLifecycle([]),
          createRuntimeRegistration: (binding) =>
            new AgentSessionLiveRegistration(binding, (mutation) =>
              mutation.pipe(
                Effect.flatMap(({ value, changes }) =>
                  changes.some((change) => change.type === "transcript_event")
                    ? Effect.fail(
                        new HostOperationError({
                          operation: "test.publish",
                          message: "Publication failed",
                        }),
                      )
                    : Effect.succeed(value),
                ),
              ),
            ),
        },
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    const result = await Effect.runPromise(
      Effect.result(
        prepared.adapter.sendUserMessage({
          delivery: "new_turn",
          ...ref,
          sessionScope: { kind: "repository", workspaceId: "repo" },
          parts: [{ kind: "text", text: "Hello" }],
        }),
      ),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") throw new Error("Expected publication failure");
    expect(result.failure).toBeInstanceOf(AgentSessionMessageAcceptedError);
    expect(result.failure).toMatchObject({
      failure: { sessionRef: ref, stage: "live_update", acceptedMessage: { type: "user_message" } },
    });
    expect(harness.controlInputs.sends).toHaveLength(1);
  });

  test("retains a background question reply when the live projection cannot publish", async () => {
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: {
          ...createLifecycle([]),
          createRuntimeRegistration: (binding) =>
            new AgentSessionLiveRegistration(binding, (mutation) =>
              mutation.pipe(
                Effect.flatMap(() =>
                  Effect.fail(
                    new HostOperationError({
                      operation: "test.publish",
                      message: "Publication failed",
                    }),
                  ),
                ),
              ),
            ),
        },
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );

    const result = await Effect.runPromise(
      Effect.result(
        prepared.adapter.replyQuestion({
          ...ref,
          sessionScope: { kind: "repository", workspaceId: "repo" },
          requestId: "question-1",
          answers: [["Answer"]],
          blocking: false,
        }),
      ),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") throw new Error("Expected publication failure");
    expect(result.failure).toBeInstanceOf(AgentSessionMessageAcceptedError);
    expect(result.failure).toMatchObject({
      failure: {
        sessionRef: ref,
        stage: "live_update",
        acceptedMessage: { type: "user_message", messageId: "question-reply-1" },
      },
    });
  });

  test("retains a background question reply when controller publication fails", async () => {
    const harness = createControllerHarness();
    const acceptedMessage = {
      type: "user_message" as const,
      externalSessionId: "thread-1",
      timestamp: "2026-07-16T10:02:00.000Z",
      messageId: "question-reply-1",
      message: "Answer",
      parts: [{ kind: "text" as const, text: "Answer" }],
      state: "read" as const,
      resolvedQuestionRequestIds: ["question-1"],
    };
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: (options) => ({
          ...harness.createController(options),
          replyQuestion: async () => {
            throw new CodexMessageAcceptedError(acceptedMessage, new Error("Publication failed"));
          },
        }),
      })(runtime),
    );

    const result = await Effect.runPromise(
      Effect.result(
        prepared.adapter.replyQuestion({
          ...ref,
          sessionScope: { kind: "repository", workspaceId: "repo" },
          requestId: "question-1",
          answers: [["Answer"]],
          blocking: false,
        }),
      ),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") throw new Error("Expected publication failure");
    expect(result.failure).toBeInstanceOf(AgentSessionMessageAcceptedError);
    expect(result.failure).toMatchObject({
      failure: { sessionRef: ref, stage: "live_update", acceptedMessage },
    });
  });

  const admittedMessage = {
    type: "user_message" as const,
    externalSessionId: "thread-1",
    timestamp: "2026-07-16T10:02:00.000Z",
    messageId: "message-1",
    message: "Hello",
    parts: [{ kind: "text" as const, text: "Hello" }],
    state: "read" as const,
  };

  test.each([
    ["busy", () => new AgentSessionTurnActiveError("thread-1"), AgentSessionBusyError, {}],
    [
      "unknown",
      () =>
        new AgentSessionMessageAcceptanceUnknownError({
          externalSessionId: "thread-1",
          messageId: "message-1",
          cause: new Error("Connection closed."),
        }),
      AgentSessionAcceptanceUnknownError,
      { messageId: "message-1" },
    ],
    [
      // Codex admitted the message before a later failure, so it stays accepted.
      "accepted",
      () => new CodexMessageAcceptedError(admittedMessage, new Error("Owner released")),
      AgentSessionMessageAcceptedError,
      { failure: { sessionRef: ref, stage: "live_update", acceptedMessage: admittedMessage } },
    ],
  ] as const)(
    "reports a %s delivery as a typed host error",
    async (_label, error, expected, fields) => {
      const harness = createControllerHarness();
      const prepared = await Effect.runPromise(
        createCodexLiveSessionAdapterPreparer({
          readRuntimeVersion: () => "0.171.0",
          readEnv: () => ({}),
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          directoriesMatch,
          resolveMcpServerConfig,
          prepareImageGenerations: async () => {
            throw new Error("Unexpected image preparation");
          },
          liveSessionLifecycle: createLifecycle([]),
          codexAppServer,
          onBackgroundFailure: noBackgroundFailure,
          resolveRuntimePolicy,
          createController: (options) => ({
            ...harness.createController(options),
            sendUserMessage: async () => {
              throw error();
            },
          }),
        })(runtime),
      );

      const result = await Effect.runPromise(
        Effect.result(
          prepared.adapter.sendUserMessage({
            delivery: "new_turn",
            ...ref,
            sessionScope: { kind: "repository", workspaceId: "repo" },
            parts: [{ kind: "text", text: "Hello" }],
          }),
        ),
      );

      expect(result._tag).toBe("Failure");
      if (result._tag !== "Failure") throw new Error("Expected a delivery failure");
      expect(result.failure).toBeInstanceOf(expected);
      expect(result.failure).toMatchObject(fields);
    },
  );

  test("binds Codex policy and keeps native settings during reattach", async () => {
    const policyScopes: AgentSessionScope[] = [];
    const nativeModel = {
      runtimeKind: "codex" as const,
      providerId: "codex",
      modelId: "gpt-6",
      variant: "low",
      speed: "priority",
    };
    const harness = createControllerHarness({
      initialSnapshots: [{ ...liveSnapshot(), model: nativeModel }],
    });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy: ({ sessionScope: scope }) =>
          Effect.sync(() => {
            policyScopes.push(scope);
            return codexPolicy;
          }),
        createController: harness.createController,
      })(runtime),
    );
    const sessionScope = {
      kind: "workflow" as const,
      workspaceId: "repo",
      taskId: "task-1",
      role: "build" as const,
    };

    await Effect.runPromise(
      prepared.adapter.startSession({
        ...codexRepoScope,
        workingDirectory: "/repo/worktree",
        sessionScope,
        systemPrompt: "Build",
      }),
    );
    const resumed = await Effect.runPromise(
      prepared.adapter.resumeSession({
        resumeMode: "reattach",
        ...ref,
        sessionScope,
        systemPrompt: "Resume build",
        model: { providerId: "codex", modelId: "retired", variant: "high", speed: "priority" },
      }),
    );
    await Effect.runPromise(
      prepared.adapter.forkSession({
        ...codexRepoScope,
        workingDirectory: "/repo/worktree",
        sessionScope,
        systemPrompt: "Build",
        parentExternalSessionId: "parent-1",
        sourceWorkingDirectory: "/repo/source-worktree",
        forkPoint: { messageId: "completed-reply" },
      }),
    );
    await Effect.runPromise(
      prepared.adapter.sendUserMessage({
        delivery: "new_turn",
        ...ref,
        sessionScope,
        parts: [{ kind: "text", text: "Hello" }],
        resolvedQuestionRequestIds: ["question-1"],
      }),
    );

    expect(policyScopes).toEqual([sessionScope, sessionScope, sessionScope, sessionScope]);
    expect(harness.controlInputs.resumes[0]).not.toHaveProperty("model");
    expect(resumed).toHaveProperty("model", nativeModel);
    expect(harness.controlInputs.resumes[0]?.systemPrompt).toBe("Resume build");
    const { continuations, ...invokedControls } = harness.controlInputs;
    expect(continuations).toEqual([]);
    for (const inputs of Object.values(invokedControls)) {
      expect(inputs).toEqual([
        expect.objectContaining({
          runtimeKind: "codex",
          sessionScope,
          runtimePolicy: { kind: "codex", policy: codexPolicy },
        }),
      ]);
    }
    expect(harness.controlInputs.sends[0]?.resolvedQuestionRequestIds).toEqual(["question-1"]);
    expect(harness.controlInputs.forks[0]).toMatchObject({
      sourceWorkingDirectory: "/repo/source-worktree",
      forkPoint: { messageId: "completed-reply" },
    });
  });

  test("forwards send options to the Codex controller", async () => {
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy: () => Effect.succeed(codexPolicy),
        createController: harness.createController,
      })(runtime),
    );
    const sessionScope = {
      kind: "workflow" as const,
      workspaceId: "repo",
      taskId: "task-1",
      role: "build" as const,
    };
    const send = {
      ...ref,
      sessionScope,
      parts: [{ kind: "text" as const, text: "Hello" }],
      delivery: "new_turn" as const,
    };
    const onSent = () => undefined;
    await Effect.runPromise(prepared.adapter.sendUserMessage(send));
    await Effect.runPromise(prepared.adapter.sendUserMessage(send, { onSent }));
    expect(harness.sendOptions).toEqual([undefined, { onSent }]);
  });

  test("requires scope and accepts repository scope for direct Codex controls", async () => {
    const harness = createControllerHarness();
    const policyScopes: AgentSessionScope[] = [];
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy: ({ sessionScope: scope }) => {
          policyScopes.push(scope);
          return Effect.succeed(codexPolicy);
        },
        createController: harness.createController,
      })(runtime),
    );

    await expect(
      Effect.runPromise(
        // @ts-expect-error Deliberately omit sessionScope to verify the adapter boundary.
        prepared.adapter.sendUserMessage({
          ...ref,
          parts: [{ kind: "text", text: "Hello" }],
        }),
      ),
    ).rejects.toThrow("Codex live-session control 'send-user-message' requires session scope.");
    await Effect.runPromise(
      prepared.adapter.sendUserMessage({
        delivery: "new_turn",
        ...ref,
        sessionScope: { kind: "repository", workspaceId: "repo" },
        parts: [{ kind: "text", text: "Hello" }],
      }),
    );
    expect(policyScopes).toEqual([{ kind: "repository", workspaceId: "repo" }]);
    expect(harness.controlInputs.sends).toEqual([
      expect.objectContaining({
        sessionScope: { kind: "repository", workspaceId: "repo" },
        runtimePolicy: { kind: "codex", policy: codexPolicy },
      }),
    ]);
  });

  test("maps a native continuation session_not_found to the typed resume failure", async () => {
    const harness = createControllerHarness({
      continueInterruptedTurnError: interruptedTurnResumeError({
        reason: "session_not_found",
        message: "Codex thread 'thread-1' no longer exists on the runtime.",
      }),
    });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    const sessionScope = {
      kind: "workflow" as const,
      workspaceId: "repo",
      taskId: "task-1",
      role: "build" as const,
    };

    const failure = await Effect.runPromise(
      Effect.flip(
        prepared.adapter.continueInterruptedTurn({
          ...ref,
          sessionScope,
        }),
      ),
    );

    expect(failure).toBeInstanceOf(AgentSessionResumeError);
    expect(failure).toMatchObject({
      reason: "session_not_found",
      operation: "codex-live-session.continue-interrupted-turn",
      nextAction: "Reopen the session from the session list, then retry Resume.",
    });
  });

  test("releases through the host lifecycle without re-entering its coordinator", async () => {
    const events: AgentSessionLiveEnvelope[] = [];
    const service = createAgentSessionLiveStateService({
      processStartAdmission: createInMemoryProcessStartAdmission(),
      batchPublications: unbatchedPublications,
      adapterRegistry: createLiveSessionAdapterRegistry(),
      runtimeAdmission: { admit: (_runtimeKind, effect) => effect },
      faultLog: () => Effect.void,
      publish: (event) => events.push(event),
    });
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: service,
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(service.registerRuntimeAdapter(prepared.adapter));
    await Effect.runPromise(prepared.startForwarding());
    await harness.getOptions().onLiveSessionMutation?.({
      runtimeId: "runtime-1",
      snapshotMode: "delta",
      removedRefs: [],
      snapshots: [liveSnapshot()],
      transcriptEvents: [],
      catalogInvalidated: false,
    });
    await Effect.runPromise(service.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }));

    await expect(
      Effect.runPromise(service.releaseRuntime("runtime-1").pipe(Effect.timeout("100 millis"))),
    ).resolves.toEqual([ref]);
    expect(events.at(-1)).toMatchObject({ type: "session_removed", ref });
    await expect(
      Effect.runPromise(service.list({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" })),
    ).resolves.toEqual([]);
  });

  test("invalidates the catalogs of live and catalog-only repositories when Codex reports changed skills", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());
    // A workspace reads the catalog before it has a live session. The read result is not needed.
    await Effect.runPromise(
      Effect.result(
        prepared.adapter.queries.loadRuntimeCatalog({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo-b",
          runtimeKind: "codex",
          workingDirectory: "/repo-b",
        }),
      ),
    );

    await harness.getOptions().onLiveSessionMutation?.({
      runtimeId: runtime.runtimeId,
      snapshotMode: "delta",
      removedRefs: [],
      snapshots: [liveSnapshot()],
      transcriptEvents: [],
      catalogInvalidated: true,
    });

    for (const workspaceId of ["repo", "repo-b"]) {
      expect(changes).toContainEqual({
        type: "catalog_invalidated",
        runnerId: TEST_RUNNER_ID,
        workspaceId,
        runtimeKind: "codex",
      });
    }
  });

  test("clears the current projection when controller cleanup fails", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const harness = createControllerHarness({
      initialSnapshots: [liveSnapshot()],
      releaseRuntime: () => {
        throw new Error("controller cleanup failed");
      },
    });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());
    await harness.getOptions().onLiveSessionMutation?.({
      runtimeId: "runtime-1",
      snapshotMode: "delta",
      removedRefs: [],
      snapshots: [liveSnapshot()],
      transcriptEvents: [],
      catalogInvalidated: false,
    });
    await expect(Effect.runPromise(prepared.adapter.releaseRuntime())).rejects.toThrow(
      "controller cleanup failed",
    );

    await expect(Effect.runPromise(prepared.adapter.listSnapshots())).resolves.toEqual([]);
  });

  test("rehydrates three current pending approvals in the first snapshot after renderer reload", async () => {
    const snapshots = Array.from({ length: 3 }, (_, index) => {
      const sessionNumber = index + 1;
      const snapshot = liveSnapshot();
      return {
        ...snapshot,
        ref: {
          ...snapshot.ref,
          externalSessionId: `thread-${sessionNumber}`,
        },
        title: `Live Codex session ${sessionNumber}`,
        pendingApprovals: snapshot.pendingApprovals.map((approval) => ({
          ...approval,
          requestId: `pending-opaque-${sessionNumber}`,
        })),
      } satisfies AgentSessionLiveSnapshot;
    });
    const events: AgentSessionLiveEnvelope[] = [];
    const service = createAgentSessionLiveStateService({
      processStartAdmission: createInMemoryProcessStartAdmission(),
      batchPublications: unbatchedPublications,
      adapterRegistry: createLiveSessionAdapterRegistry(),
      runtimeAdmission: { admit: (_runtimeKind, effect) => effect },
      faultLog: () => Effect.void,
      publish: (event) => events.push(event),
    });
    const harness = createControllerHarness({ initialSnapshots: snapshots });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: service,
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(service.registerRuntimeAdapter(prepared.adapter));
    await Effect.runPromise(prepared.startForwarding());
    await harness.getOptions().onLiveSessionMutation?.({
      runtimeId: "runtime-1",
      snapshotMode: "delta",
      removedRefs: [],
      snapshots,
      transcriptEvents: [],
      catalogInvalidated: false,
    });

    events.length = 0;
    await Effect.runPromise(service.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }));
    await Effect.runPromise(service.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }));

    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      type: "snapshot",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      sessions: snapshots,
    });
    expect(harness.liveContextLoads).toEqual([]);
    expect(harness.policyBoundContextLoads).toEqual([]);
  });

  test("prepares observation before transport delivery and atomically forwards the first projection", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );

    prepared.emitRuntimeEvent({
      runtimeId: "runtime-1",
      kind: "notification",
      receivedAt: "2026-07-16T10:01:30.000Z",
      message: {
        method: "thread/status/changed",
        params: { threadId: "thread-1", status: { type: "idle" } },
      },
    });
    expect(harness.rawEvents).toHaveLength(1);

    const firstMutation = harness.getOptions().onLiveSessionMutation?.({
      runtimeId: "runtime-1",
      snapshotMode: "delta",
      removedRefs: [],
      snapshots: [liveSnapshot()],
      transcriptEvents: [],
      catalogInvalidated: false,
    });
    await Promise.resolve();
    expect(changes).toEqual([]);

    await Effect.runPromise(prepared.startForwarding());
    await firstMutation;
    expect(changes).toEqual([{ type: "session_upsert", snapshot: liveSnapshot() }]);
    await expect(Effect.runPromise(prepared.adapter.listSnapshots())).resolves.toEqual([
      liveSnapshot(),
    ]);

    const removeMutation = harness.getOptions().onLiveSessionMutation?.({
      runtimeId: "runtime-1",
      snapshotMode: "delta",
      removedRefs: [ref],
      snapshots: [],
      transcriptEvents: [],
      catalogInvalidated: false,
    });
    await removeMutation;
    expect(changes.at(-1)).toEqual({ type: "session_removed", ref });
  });

  test("rejects malformed transcript events without partially committing a mutation", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());

    await expect(
      harness.getOptions().onLiveSessionMutation?.({
        runtimeId: "runtime-1",
        snapshotMode: "delta",
        removedRefs: [],
        snapshots: [liveSnapshot()],
        transcriptEvents: [
          // @ts-expect-error This malformed event verifies contract validation before commit.
          { type: "session_status" },
        ],
        catalogInvalidated: false,
      }),
    ).rejects.toThrow("externalSessionId");
    expect(changes).toEqual([]);
    await expect(Effect.runPromise(prepared.adapter.listSnapshots())).resolves.toEqual([]);
  });

  test("reports a failed runtime event projection through the host background-failure boundary", async () => {
    const deliveredChanges: AgentSessionLiveAdapterChange[] = [];
    const deliveryFailure = new HostOperationError({
      operation: "test.live-session-lifecycle",
      message: "live session mutation delivery failed",
    });
    const backgroundFailures: HostOperationErrorAggregate[] = [];
    let resolveBackgroundFailure: (failure: HostOperationErrorAggregate) => void = () => undefined;
    const backgroundFailure = new Promise<HostOperationErrorAggregate>((resolve) => {
      resolveBackgroundFailure = resolve;
    });
    const lifecycle = {
      registerRuntimeAdapter: () => Effect.void,
      releaseRuntime: () => Effect.succeed([]),
      createRuntimeRegistration: (binding) =>
        new AgentSessionLiveRegistration(binding, (mutation) =>
          mutation.pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                deliveredChanges.push(...result.changes);
              }),
            ),
            Effect.andThen(Effect.fail(deliveryFailure)),
          ),
        ),
    } satisfies RuntimeLiveSessionLifecyclePort;
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: lifecycle,
        codexAppServer,
        onBackgroundFailure: (failure) =>
          Effect.sync(() => {
            backgroundFailures.push(failure);
            resolveBackgroundFailure(failure);
          }),
        resolveRuntimePolicy,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());

    // A change of the skills changes the catalog, so the adapter sends the mutation to the host.
    prepared.emitRuntimeEvent({
      runtimeId: runtime.runtimeId,
      kind: "notification",
      receivedAt: "2026-07-16T10:01:30.000Z",
      message: { method: "skills/changed", params: {} },
    });

    const failure = await backgroundFailure;

    expect(backgroundFailures).toEqual([failure]);
    expect(failure).toMatchObject({
      _tag: "HostOperationError",
      operation: "codex-live-session.forward-mutation",
      details: { runtimeId: runtime.runtimeId },
    });
    expect(
      deliveredChanges.filter(
        (change) => change.type === "transcript_event" && change.event.type === "session_error",
      ),
    ).toEqual([]);
  });

  test("rejects non-Codex fault refs and publishes Codex faults with their session ref", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());
    const onLiveSessionMutation = harness.getOptions().onLiveSessionMutation;

    await expect(
      onLiveSessionMutation?.({
        runtimeId: runtime.runtimeId,
        snapshotMode: "delta",
        removedRefs: [],
        snapshots: [liveSnapshot()],
        transcriptEvents: [],
        catalogInvalidated: false,
        fault: "Codex event processing failed.",
        faultRef: { ...ref, runtimeKind: "opencode" },
      }),
    ).rejects.toThrow("faultRef outside Codex runtime");
    expect(changes).toEqual([]);

    await expect(
      onLiveSessionMutation?.({
        runtimeId: runtime.runtimeId,
        snapshotMode: "delta",
        removedRefs: [],
        snapshots: [liveSnapshot()],
        transcriptEvents: [],
        catalogInvalidated: false,
        fault: "Codex event processing failed.",
        faultRef: ref,
      }),
    ).resolves.toBeUndefined();
    expect(changes).toContainEqual({
      type: "fault",
      runnerId: ref.runnerId,
      workspaceId: ref.workspaceId,
      operation: "codex-live-session.process-event",
      message: "Codex event processing failed.",
      ref,
    });
  });

  test("drops an in-flight projection after runtime release", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    let allowMutation: () => void = () => undefined;
    let signalMutationStarted: () => void = () => undefined;
    const mutationBarrier = new Promise<void>((resolve) => {
      allowMutation = resolve;
    });
    const mutationStarted = new Promise<void>((resolve) => {
      signalMutationStarted = resolve;
    });
    const lifecycle = {
      registerRuntimeAdapter: () => Effect.void,
      releaseRuntime: () => Effect.succeed([]),
      createRuntimeRegistration: (binding) =>
        new AgentSessionLiveRegistration(binding, (mutation) =>
          Effect.gen(function* () {
            signalMutationStarted();
            yield* Effect.promise(() => mutationBarrier);
            const result = yield* mutation;
            changes.push(...result.changes);
            return result.value;
          }),
        ),
    } satisfies RuntimeLiveSessionLifecyclePort;
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: lifecycle,
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());

    const mutation = harness.getOptions().onLiveSessionMutation?.({
      runtimeId: "runtime-1",
      snapshotMode: "delta",
      removedRefs: [],
      snapshots: [liveSnapshot()],
      transcriptEvents: [],
      catalogInvalidated: false,
    });
    await mutationStarted;
    await Effect.runPromise(prepared.adapter.releaseRuntime());
    allowMutation();
    await mutation;

    expect(changes).toEqual([]);
    await expect(Effect.runPromise(prepared.adapter.listSnapshots())).resolves.toEqual([]);
  });

  test("commits context and pending replies while leaving runtime removal to the lifecycle", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const harness = createControllerHarness();
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());
    await harness.getOptions().onLiveSessionMutation?.({
      runtimeId: "runtime-1",
      snapshotMode: "delta",
      removedRefs: [],
      snapshots: [liveSnapshot()],
      transcriptEvents: [],
      catalogInvalidated: false,
    });
    changes.splice(0);

    await expect(Effect.runPromise(prepared.adapter.loadContext({ ...ref }))).resolves.toEqual({
      totalTokens: 123,
      contextWindow: 1_000,
    });
    expect(harness.liveContextLoads).toHaveLength(1);
    expect(harness.policyBoundContextLoads).toEqual([]);
    expect(changes.at(-1)).toMatchObject({
      type: "session_upsert",
      snapshot: { contextUsage: { totalTokens: 123, contextWindow: 1_000 } },
    });

    await Effect.runPromise(
      prepared.adapter.replyApproval({
        ...ref,
        requestId: "pending-opaque-1",
        outcome: "approve_once",
      }),
    );
    expect(changes.at(-1)).toMatchObject({
      type: "session_upsert",
      snapshot: { pendingApprovals: [] },
    });

    const changeCountBeforeRelease = changes.length;
    const releasedRefs = await Effect.runPromise(prepared.adapter.releaseRuntime());
    expect(releasedRefs).toEqual([ref]);
    expect(changes).toHaveLength(changeCountBeforeRelease);
    await expect(Effect.runPromise(prepared.adapter.listSnapshots())).resolves.toEqual([]);
  });

  test("returns nullable Codex context usage through the public host adapter", async () => {
    const harness = createControllerHarness({
      initialSnapshots: [liveSnapshot()],
      liveContextUsage: null,
    });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());
    await harness.getOptions().onLiveSessionMutation?.({
      runtimeId: "runtime-1",
      snapshotMode: "delta",
      removedRefs: [],
      snapshots: [liveSnapshot()],
      transcriptEvents: [],
      catalogInvalidated: false,
    });
    await expect(Effect.runPromise(prepared.adapter.loadContext({ ...ref }))).resolves.toBeNull();
    expect(harness.liveContextLoads).toHaveLength(1);
  });

  test("loads an unmatched persisted session with host-resolved workflow policy", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const harness = createControllerHarness({ initialSnapshots: [] });
    const policyScopes: AgentSessionScope[] = [];
    const qaPolicy: CodexEffectivePolicy = {
      ...codexPolicy,
      approvalPolicy: "never",
      approvalsReviewerApplies: false,
    };
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy: ({ sessionScope: scope }) =>
          Effect.sync(() => {
            policyScopes.push(scope);
            return scope.kind === "workflow" && scope.role === "qa" ? qaPolicy : codexPolicy;
          }),
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());
    const persistedRef = {
      ...ref,
      externalSessionId: "persisted-thread",
      sessionScope: {
        kind: "workflow",
        workspaceId: "repo",
        taskId: "task-1",
        role: "qa",
      } as const,
    };

    await expect(Effect.runPromise(prepared.adapter.loadContext(persistedRef))).resolves.toEqual({
      totalTokens: 456,
      contextWindow: 2_000,
    });
    expect(policyScopes).toEqual([persistedRef.sessionScope]);
    expect(harness.liveContextLoads).toEqual([]);
    expect(harness.policyBoundContextLoads).toEqual([
      expect.objectContaining({
        ...persistedRef,
        runtimePolicy: { kind: "codex", policy: qaPolicy },
      }),
    ]);
    expect(changes.at(-1)).toMatchObject({
      type: "session_upsert",
      snapshot: {
        ref: expect.objectContaining({ externalSessionId: "persisted-thread" }),
        contextUsage: { totalTokens: 456, contextWindow: 2_000 },
      },
    });
  });

  test("returns nullable context for an unmatched persisted session", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const harness = createControllerHarness({
      initialSnapshots: [],
      persistedContextUsage: null,
    });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());
    const persistedRef = {
      ...ref,
      externalSessionId: "persisted-thread",
      sessionScope: { kind: "repository", workspaceId: "repo" } as const,
    };
    await expect(Effect.runPromise(prepared.adapter.loadContext(persistedRef))).resolves.toBeNull();
    expect(harness.liveContextLoads).toEqual([]);
    expect(harness.policyBoundContextLoads).toEqual([
      expect.objectContaining({
        ...persistedRef,
        runtimePolicy: { kind: "codex", policy: codexPolicy },
      }),
    ]);
    expect(changes.at(-1)).toMatchObject({
      type: "session_upsert",
      snapshot: {
        ref: expect.objectContaining({ externalSessionId: "persisted-thread" }),
        repositoryScope: { kind: "repository", workspaceId: "repo" },
        contextUsage: null,
      },
    });
  });

  test("rejects an unmatched context load without session scope", async () => {
    const harness = createControllerHarness({ initialSnapshots: [] });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );

    await expect(
      Effect.runPromise(
        prepared.adapter.loadContext({ ...ref, externalSessionId: "persisted-thread" }),
      ),
    ).rejects.toThrow("requires session scope");
    expect(harness.liveContextLoads).toEqual([]);
    expect(harness.policyBoundContextLoads).toEqual([]);
  });
});

for (const action of ["stop", "release", "runtime"] as const) {
  test(`publishes settled image output before ${action} removes the session`, async () => {
    const events: AgentSessionLiveEnvelope[] = [];
    const service = createAgentSessionLiveStateService({
      processStartAdmission: createInMemoryProcessStartAdmission(),
      batchPublications: unbatchedPublications,
      adapterRegistry: createLiveSessionAdapterRegistry(),
      runtimeAdmission: { admit: (_runtimeKind, effect) => effect },
      faultLog: () => Effect.void,
      publish: (event) => events.push(event),
    });
    const harness = createControllerHarness({
      settleGeneratedImages: () => [
        {
          type: "assistant_part",
          externalSessionId: ref.externalSessionId,
          sessionRef: ref,
          timestamp: "2026-07-16T10:02:00.000Z",
          part: {
            kind: "image_generation",
            messageId: "image",
            partId: "image",
            itemId: "image",
            status: "incomplete",
            incompleteReason: "turn_ended",
          },
        },
      ],
    });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        readRuntimeVersion: () => "0.171.0",
        readEnv: () => ({}),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: service,
        codexAppServer: {
          ...codexAppServer,
          request: () => {
            const result = threadReadResult(ref.externalSessionId, ref.workingDirectory);
            result.thread.status = { type: "idle" };
            return Effect.succeed(result);
          },
        },
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(service.registerRuntimeAdapter(prepared.adapter));
    await Effect.runPromise(prepared.startForwarding());
    await harness.getOptions().onLiveSessionMutation?.({
      runtimeId: runtime.runtimeId,
      snapshotMode: "full",
      snapshots: [liveSnapshot()],
      transcriptEvents: [],
      catalogInvalidated: false,
    });
    events.length = 0;
    const operation =
      action === "runtime"
        ? service.releaseRuntime(runtime.runtimeId)
        : action === "stop"
          ? prepared.adapter.stopSession(ref)
          : prepared.adapter.releaseSession(ref);
    await Effect.runPromise(operation.pipe(Effect.asVoid, Effect.timeout("1 second")));
    const settled = events.findIndex((event) => event.type === "transcript_event");
    const removed = events.findIndex((event) => event.type === "session_removed");
    expect(settled).toBeGreaterThanOrEqual(0);
    expect(removed).toBeGreaterThan(settled);
  });
}

for (const action of ["stop", "release"] as const) {
  for (const cleanupFails of [false, true]) {
    test(`${action} cleans up after image publication fails, cleanup failure: ${cleanupFails}`, async () => {
      const changes: AgentSessionLiveAdapterChange[] = [];
      let cleaned = false;
      const harness = createControllerHarness({
        settleGeneratedImages: () => [
          {
            type: "image_generation_settled",
            externalSessionId: ref.externalSessionId,
            sessionRef: ref,
            timestamp: "2026-07-16T10:02:00.000Z",
            reason: "turn_ended",
          },
        ],
      });
      const lifecycle = createLifecycle(changes);
      const prepared = await Effect.runPromise(
        createCodexLiveSessionAdapterPreparer({
          readRuntimeVersion: () => "0.171.0",
          readEnv: () => ({}),
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          directoriesMatch,
          resolveMcpServerConfig,
          prepareImageGenerations: async () => {
            throw new Error("Unexpected image preparation");
          },
          liveSessionLifecycle: {
            ...lifecycle,
            createRuntimeRegistration: (binding) =>
              new AgentSessionLiveRegistration(binding, (mutation) =>
                lifecycle.createRuntimeRegistration(binding).runMutation(
                  mutation.pipe(
                    Effect.flatMap((result) =>
                      result.changes.some((change) => change.type === "transcript_event")
                        ? Effect.fail(
                            new HostOperationError({
                              operation: "test.publish",
                              message: "Settlement publication failed",
                            }),
                          )
                        : Effect.succeed(result),
                    ),
                  ),
                ),
              ),
          },
          codexAppServer: {
            ...codexAppServer,
            request: () => {
              const result = threadReadResult(ref.externalSessionId, ref.workingDirectory);
              result.thread.status = { type: "idle" };
              return Effect.succeed(result);
            },
          },
          onBackgroundFailure: noBackgroundFailure,
          resolveRuntimePolicy,
          createController: (options) => {
            const controller = harness.createController(options);
            return {
              ...controller,
              [action === "stop" ? "stopSession" : "releaseSession"]: async () => {
                cleaned = true;
                await controller.releaseSession(ref);
                if (cleanupFails) throw new Error("Controller cleanup failed");
              },
            };
          },
        })(runtime),
      );
      await Effect.runPromise(prepared.startForwarding());
      const result = await Effect.runPromiseExit(
        action === "stop"
          ? prepared.adapter.stopSession(ref)
          : prepared.adapter.releaseSession(ref),
      );
      expect(cleaned).toBe(true);
      expect(changes.some((change) => change.type === "session_removed")).toBe(true);
      expect(Exit.isFailure(result)).toBe(true);
      if (Exit.isFailure(result)) {
        expect(Cause.pretty(result.cause)).toContain("Settlement publication failed");
        if (cleanupFails) expect(Cause.pretty(result.cause)).toContain("Controller cleanup failed");
      }
      await Effect.runPromise(prepared.discard());
    });
  }
}

test("interrupting an image read aborts the controller's preparation signal", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const harness = createControllerHarness();
  const prepared = await Effect.runPromise(
    createCodexLiveSessionAdapterPreparer({
      readRuntimeVersion: () => "0.171.0",
      readEnv: () => ({}),
      resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
      directoriesMatch,
      resolveMcpServerConfig,
      prepareImageGenerations: async () => {
        throw new Error("Unexpected image preparation");
      },
      liveSessionLifecycle: createLifecycle([]),
      codexAppServer,
      onBackgroundFailure: noBackgroundFailure,
      resolveRuntimePolicy,
      createController: (options) => ({
        ...harness.createController(options),
        resolveGeneratedImageSource: async (_input, signal) => {
          if (!signal) throw new Error("Missing image read signal");
          started.resolve(signal);
          await new Promise<void>((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
          );
          throw new Error("Unexpected image read completion");
        },
      }),
    })(runtime),
  );
  const fiber = Effect.runFork(
    prepared.adapter.resolveGeneratedImageSource({
      runnerId: TEST_RUNNER_ID,
      ref,
      itemId: "image",
      revision: "revision",
    }),
  );
  try {
    const signal = await started.promise;
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(signal.aborted).toBe(true);
  } finally {
    await Effect.runPromise(Fiber.interrupt(fiber));
    await Effect.runPromise(prepared.discard());
  }
});

describe("Codex denied action Allow", () => {
  const prepareAllowAdapter = async (changes: AgentSessionLiveAdapterChange[]) => {
    const harness = createControllerHarness({ initialSnapshots: [liveSnapshot()] });
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        readEnv: () => ({}),
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle(changes),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        readRuntimeVersion: () => "0.171.0",
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());
    changes.splice(0);
    const allow = prepared.adapter.allowDeniedAction;
    if (!allow) throw new Error("Expected the Codex adapter to allow denied actions.");
    return { harness, allow };
  };
  const deniedActionStates = (changes: AgentSessionLiveAdapterChange[]) =>
    changes.flatMap((change) =>
      change.type === "session_upsert" ? [change.snapshot.deniedActions ?? []] : [],
    );

  test("shows the request to every client, then the allowed call", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const { harness, allow } = await prepareAllowAdapter(changes);

    await Effect.runPromise(allow({ ...ref, callId: "cmd-1" }));

    expect(harness.deniedActions.calls).toEqual([
      { method: "claim", callId: "cmd-1" },
      { method: "allow", callId: "cmd-1" },
    ]);
    expect(deniedActionStates(changes)).toEqual([
      [{ callId: "cmd-1", state: "sending" }],
      [{ callId: "cmd-1", state: "allowed" }],
    ]);
  });

  test("rejects a call that the user cannot allow, without a native request", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const { harness, allow } = await prepareAllowAdapter(changes);
    harness.deniedActions.claim = { kind: "unavailable", message: "This call is already allowed." };

    const exit = await Effect.runPromiseExit(allow({ ...ref, callId: "cmd-1" }));

    expect(Exit.isFailure(exit)).toBe(true);
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;
    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure).toMatchObject({ message: "This call is already allowed." });
    expect(harness.deniedActions.calls).toEqual([{ method: "claim", callId: "cmd-1" }]);
    expect(changes).toEqual([]);
  });

  test("fails with the runtime reason and publishes the settled entry", async () => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    const { harness, allow } = await prepareAllowAdapter(changes);
    harness.deniedActions.allowError = new Error("Codex refused the approval.");

    const exit = await Effect.runPromiseExit(allow({ ...ref, callId: "cmd-1" }));

    expect(Exit.isFailure(exit)).toBe(true);
    expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : null).toMatchObject({
      message: expect.stringContaining("Codex refused the approval."),
    });
    expect(harness.deniedActions.calls.map(({ method }) => method)).toEqual([
      "claim",
      "allow",
      "release",
    ]);
    expect(deniedActionStates(changes).at(-1)).toEqual([
      {
        callId: "cmd-1",
        state: "available",
        failure: "OpenDucktor could not send the approval to Codex. Try again.",
      },
    ]);
  });

  test("passes a read-only role reject to Codex as a policy denial", async () => {
    const { harness } = await prepareAllowAdapter([]);
    const prepared = await Effect.runPromise(
      createCodexLiveSessionAdapterPreparer({
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        directoriesMatch,
        resolveMcpServerConfig,
        readEnv: () => ({}),
        prepareImageGenerations: async () => {
          throw new Error("Unexpected image preparation");
        },
        liveSessionLifecycle: createLifecycle([]),
        codexAppServer,
        onBackgroundFailure: noBackgroundFailure,
        resolveRuntimePolicy,
        readRuntimeVersion: () => "0.171.0",
        createController: harness.createController,
      })(runtime),
    );
    await Effect.runPromise(prepared.startForwarding());

    await Effect.runPromise(
      prepared.adapter.replyApproval(
        { ...ref, requestId: "pending-opaque-1", outcome: "reject", message: "Read-only role." },
        { denialSource: "read_only_role" },
      ),
    );

    expect(harness.approvalReplies.at(-1)).toMatchObject({
      outcome: "reject",
      message: "Read-only role.",
      denialSource: "read_only_role",
    });
  });
});
