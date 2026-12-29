import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { claudeDeniedActionConsent } from "../claude/claude-agent-sdk-tool-denials";
import { unexpectedAgentAssets } from "../../test-support/agent-asset-test-doubles";
import { unexpectedRuntimeQueries } from "../../test-support/runtime-query-test-doubles";
import { createGitPortTestDouble } from "../../test-support/service-test-doubles";
import { AgentSessionLiveRegistration } from "../../ports/agent-session-live-adapter-port";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import type { AgentSessionGoalCommand, AgentSessionSummary } from "@openducktor/core";
import { interruptedTurnResumeError } from "@openducktor/core";
import { Effect, Logger } from "effect";
import {
  AgentSessionMessageAcceptedError,
  AgentSessionMessageRejectedError,
} from "../../ports/agent-session-send-error";
import { AgentSessionResumeError } from "../../ports/agent-session-resume-error";
import type {
  ClaudeAgentSdkService,
  ClaudePendingInputResolution,
} from "../../application/runtimes/claude-agent-sdk-service";
import type { RuntimeWorkingDirectoryDependencies } from "../../application/runtimes/runtime-working-directory";
import {
  type HostError,
  HostOperationError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import { hostInvokeFailureFromError } from "../../interface/router/host-invoke-failure";
import type { AgentSessionLiveAdapterChange } from "../../ports/agent-session-live-adapter-port";
import type { RuntimeLiveSessionLifecyclePort } from "../../ports/runtime-live-session-lifecycle-port";
import { AsyncInputQueue } from "../claude/claude-agent-sdk-queue";
import { createClaudeServiceFixture } from "../claude/claude-agent-sdk-service.test-support";
import * as sessionFactory from "../claude/claude-agent-sdk-session-factory";
import * as todos from "../claude/claude-agent-sdk-todos";
import * as sessionMetadata from "../claude/claude-session-metadata";
import { observeClaudeGoalFrame } from "../claude/claude-agent-sdk-goals";
import type { ClaudeProtocolObject } from "../claude/claude-agent-sdk-ingress-schemas";
import { consumeClaudeSession, sendClaudeUserMessage } from "../claude/claude-agent-sdk-session-io";
import {
  claudeQueryWithMessages,
  createClaudeSession,
  createNonAdmittingClaudeSession,
  ignoreClaudeBackgroundFailure,
  throwingClaudeQuery,
} from "../claude/claude-agent-sdk-session-io.test-support";
import { claudeSdkMessageFixture } from "../claude/claude-agent-sdk-test-messages";
import { createClaudeAgentSdkSessionStore } from "../claude/claude-agent-sdk-session-store";
import { beginClaudeSessionClose } from "../claude/claude-agent-sdk-session-lifecycle";
import type { ClaudeSessionContext } from "../claude/claude-agent-sdk-types";
import {
  createClaudeAgentSdkEventHub,
  createClaudeLiveSessionAdapterPreparer,
} from "./claude-live-session-adapter";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { unexpectedTextGeneration } from "../../test-support/text-generation-test-doubles";
import { createTestWorktreeBases } from "../../test-support/worktree-bases";

const claudeRepoScope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "claude",
} as const;
const otherRepoScope = { runnerId: TEST_RUNNER_ID, workspaceId: "other-repo" } as const;
const claudeOtherRepoScope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "other-repo",
  runtimeKind: "claude",
} as const;

const runtime = {
  kind: "claude" as const,
  runtimeProfileId: "claude",
  runtimeId: "runtime-1",
  runtimeRoute: { type: "host_service" as const, identity: "runtime-1" },
  startedAt: "2026-07-17T10:00:00.000Z",
  descriptor: RUNTIME_DESCRIPTORS_BY_KIND.claude,
};

const workingDirectoryDependencies = {
  gitPort: createGitPortTestDouble({
    isGitRepository: () => Effect.succeed(false),
    readCheckout: () => Effect.succeed(null),
  }),
  filesystem: { canonicalize: (path: string) => Effect.succeed(path) },
  worktreeBases: createTestWorktreeBases({
    defaultRepoWorktreeBasePath: () => "/legacy-worktrees/repo",
    defaultWorktreeBasePath: () => "/worktrees/repo",
    resolveConfiguredPath: (path: string) => path,
  }),
  workspaceSettingsService: {
    getLocalRepoConfig: (workspaceId: string) =>
      Effect.succeed(
        repoConfigFixture(
          workspaceId === "other-repo"
            ? {
                workspaceId,
                workspaceName: "Other",
                checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/other-repo" } }],
              }
            : {
                checkouts: [
                  {
                    runnerId: TEST_RUNNER_ID,
                    checkout: { repoPath: "/repo", worktreeBasePath: "/worktrees/repo" },
                  },
                ],
              },
        ),
      ),
  },
};

const summary = {
  externalSessionId: "session-1",
  runtimeKind: "claude",
  workingDirectory: "/repo/worktree",
  title: "Claude build",
  sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
  startedAt: "2026-07-17T10:01:00.000Z",
  status: "idle",
} as const satisfies AgentSessionSummary;

const session: ClaudeSessionContext = {
  acceptedUserMessages: [],
  checkoutPath: "/repo",
  activeSdkUserTurnCount: 0,
  abortController: new AbortController(),
  activity: "idle",
  externalSessionId: "session-1",
  input: {
    ...claudeRepoScope,
    workingDirectory: "/repo/worktree",
    runtimePolicy: { kind: "claude" },
    sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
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
  runtimeId: "runtime-1",
  startedAt: summary.startedAt,
  summary,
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
  // Goal restores read no transcript of the host user.
  transcriptEnvironment: { CLAUDE_CONFIG_DIR: join(tmpdir(), "openducktor-missing-claude-config") },
};

const otherSummary = {
  ...summary,
  externalSessionId: "session-2",
  workingDirectory: "/other-repo",
  title: "Other repo session",
  sessionAssociation: { kind: "repository", workspaceId: "other-repo" },
} as const satisfies AgentSessionSummary;

const otherSession: ClaudeSessionContext = {
  ...session,
  externalSessionId: "session-2",
  input: {
    ...session.input,
    ...otherRepoScope,
    workingDirectory: "/other-repo",
    sessionScope: { kind: "repository", workspaceId: "other-repo" },
  },
  startedAt: otherSummary.startedAt,
  summary: otherSummary,
};

const otherStartInput = {
  ...claudeOtherRepoScope,
  workingDirectory: "/other-repo",
  sessionScope: { kind: "repository" as const, workspaceId: "other-repo" },
  systemPrompt: "Help",
};

const sessionRef = {
  ...claudeRepoScope,
  workingDirectory: "/repo/worktree",
  externalSessionId: "session-1",
};

const otherSessionRef = {
  ...claudeOtherRepoScope,
  workingDirectory: "/other-repo",
  externalSessionId: "session-2",
};

const hasTranscriptEvent =
  (eventType: string) =>
  (changes: readonly AgentSessionLiveAdapterChange[]): boolean =>
    changes.some((change) => change.type === "transcript_event" && change.event.type === eventType);

const sessionsById = new Map([
  [session.externalSessionId, session],
  [otherSession.externalSessionId, otherSession],
]);

const startInput = {
  ...claudeRepoScope,
  workingDirectory: "/repo/worktree",
  sessionScope: {
    kind: "workflow" as const,
    workspaceId: "repo",
    taskId: "task-1",
    role: "build" as const,
  },
  systemPrompt: "Build",
};

type MutationBarrier = {
  entered: ReturnType<typeof Promise.withResolvers<void>>;
  release: ReturnType<typeof Promise.withResolvers<void>>;
};

const createHarness = async (
  workingDirectoryDependenciesOverride: RuntimeWorkingDirectoryDependencies = workingDirectoryDependencies,
  sessionStore: Parameters<typeof createClaudeLiveSessionAdapterPreparer>[0]["sessionStore"] = {
    get: (externalSessionId) => sessionsById.get(externalSessionId),
    isLatest: (candidate) => sessionsById.get(candidate.externalSessionId) === candidate,
    stopBackgroundTask: () => Effect.die(new Error("unexpected background task stop")),
  },
) => {
  const changes: AgentSessionLiveAdapterChange[] = [];
  const eventHub = createClaudeAgentSdkEventHub();
  let startSessionImpl: ClaudeAgentSdkService["startSession"] = () =>
    Effect.die("startSession was not configured");
  let forkSessionImpl: ClaudeAgentSdkService["forkSession"] = () =>
    Effect.die("forkSession was not configured");
  let resumeSessionImpl: ClaudeAgentSdkService["resumeSession"] = () => Effect.succeed(summary);
  let continueInterruptedTurnImpl: ClaudeAgentSdkService["continueInterruptedTurn"] = () =>
    Effect.succeed(summary);
  let loadSessionContextUsageImpl: ClaudeAgentSdkService["loadSessionContextUsage"] = () =>
    Effect.die("loadSessionContextUsage was not configured");
  let sendUserMessageImpl: ClaudeAgentSdkService["sendUserMessage"] = () =>
    Effect.die("sendUserMessage was not configured");
  let prepareApprovalReplyImpl: ClaudeAgentSdkService["prepareApprovalReply"] = () =>
    Effect.die("prepareApprovalReply was not configured");
  let prepareQuestionReplyImpl: ClaudeAgentSdkService["prepareQuestionReply"] = () =>
    Effect.die("prepareQuestionReply was not configured");
  let updateSessionModelImpl: ClaudeAgentSdkService["updateSessionModel"] = () =>
    Effect.die("updateSessionModel was not configured");
  let updateSessionTitleImpl: ClaudeAgentSdkService["updateSessionTitle"] = () =>
    Effect.die("updateSessionTitle was not configured");
  let stopSessionImpl: ClaudeAgentSdkService["stopSession"] = () => Effect.void;
  let releaseSessionImpl: ClaudeAgentSdkService["releaseSession"] = () => Effect.void;
  let stopSessionsForRuntimeImpl: ClaudeAgentSdkService["stopSessionsForRuntime"] = () =>
    Effect.void;
  let disposeImpl: ClaudeAgentSdkService["dispose"] = () => Effect.void;
  let inspectSessionForImportImpl: ClaudeAgentSdkService["inspectSessionForImport"] = () =>
    Effect.die(new Error("Unexpected import"));
  let failingMutation: ((changes: readonly AgentSessionLiveAdapterChange[]) => boolean) | null =
    null;
  let mutationBarrier: MutationBarrier | undefined;
  startSessionImpl = (_input, _runtimeId, onSessionId) => {
    onSessionId("session-1");
    eventHub.emit(session, {
      type: "session_started",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:01:00.000Z",
      message: "Started build session",
    });
    eventHub.emit(session, {
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:01:01.000Z",
    });
    return Effect.succeed(summary);
  };
  const service = {
    ...unexpectedRuntimeQueries,
    resolvePendingApproval: () => Effect.die(new Error("unexpected pending approval resolution")),
    loadToolCatalog: () => Effect.die("Unexpected Claude tool catalog read"),
    inspectSessionForImport: (
      input: Parameters<ClaudeAgentSdkService["inspectSessionForImport"]>[0],
      runtimeId: string,
    ) => inspectSessionForImportImpl(input, runtimeId),
    startSession: (...args: Parameters<ClaudeAgentSdkService["startSession"]>) =>
      startSessionImpl(...args),
    forkSession: (...args: Parameters<ClaudeAgentSdkService["forkSession"]>) =>
      forkSessionImpl(...args),
    resumeSession: (
      input: Parameters<ClaudeAgentSdkService["resumeSession"]>[0],
      runtimeId: string,
    ) => resumeSessionImpl(input, runtimeId),
    continueInterruptedTurn: (
      input: Parameters<ClaudeAgentSdkService["continueInterruptedTurn"]>[0],
      runtimeId: string,
      onContinuationAdmission?: () => void,
    ) => continueInterruptedTurnImpl(input, runtimeId, onContinuationAdmission),
    loadSessionContextUsage: (
      input: Parameters<ClaudeAgentSdkService["loadSessionContextUsage"]>[0],
    ) => loadSessionContextUsageImpl(input),
    sendUserMessage: (
      input: Parameters<ClaudeAgentSdkService["sendUserMessage"]>[0],
      runtimeId: string,
      options?: Parameters<ClaudeAgentSdkService["sendUserMessage"]>[2],
    ) => sendUserMessageImpl(input, runtimeId, options),
    prepareApprovalReply: (
      input: Parameters<ClaudeAgentSdkService["prepareApprovalReply"]>[0],
      denialSource?: Parameters<ClaudeAgentSdkService["prepareApprovalReply"]>[1],
    ) => prepareApprovalReplyImpl(input, denialSource),
    prepareQuestionReply: (input: Parameters<ClaudeAgentSdkService["prepareQuestionReply"]>[0]) =>
      prepareQuestionReplyImpl(input),
    updateSessionModel: (...args) => updateSessionModelImpl(...args),
    updateSessionTitle: (input: Parameters<ClaudeAgentSdkService["updateSessionTitle"]>[0]) =>
      updateSessionTitleImpl(input),
    stopSession: (input: Parameters<ClaudeAgentSdkService["stopSession"]>[0]) =>
      stopSessionImpl(input),
    stopSessionsForRuntime: (runtimeId: string) => stopSessionsForRuntimeImpl(runtimeId),
    dispose: () => disposeImpl(),
    releaseSession: (input: Parameters<ClaudeAgentSdkService["releaseSession"]>[0]) =>
      releaseSessionImpl(input),
  } satisfies Parameters<typeof createClaudeLiveSessionAdapterPreparer>[0]["service"];
  const liveSessionLifecycle: Pick<RuntimeLiveSessionLifecyclePort, "createRuntimeRegistration"> = {
    createRuntimeRegistration: (binding) =>
      new AgentSessionLiveRegistration(binding, (mutation) => {
        const barrier = mutationBarrier;
        mutationBarrier = undefined;
        const waitForBarrier = barrier
          ? Effect.promise(async () => {
              barrier.entered.resolve();
              await barrier.release.promise;
            })
          : Effect.void;
        return waitForBarrier.pipe(
          Effect.andThen(
            Effect.flatMap(mutation, ({ value, changes: mutationChanges }) => {
              if (failingMutation?.(mutationChanges)) {
                failingMutation = null;
                return Effect.fail(
                  new HostOperationError({
                    operation: "test.publish",
                    message: "Publication failed.",
                  }),
                );
              }
              changes.push(...mutationChanges);
              return Effect.succeed(value);
            }),
          ),
        );
      }),
  };
  const prepareInput: Parameters<typeof createClaudeLiveSessionAdapterPreparer>[0] = {
    eventHub,
    liveSessionLifecycle,
    service,
    sessionStore,
    runtimeServices: {
      textGeneration: unexpectedTextGeneration,
      agentAssets: unexpectedAgentAssets(),
    },
    workingDirectoryDependencies: workingDirectoryDependenciesOverride,
  };
  const prepare = createClaudeLiveSessionAdapterPreparer(prepareInput);
  const prepared = await Effect.runPromise(prepare(runtime));
  await Effect.runPromise(prepared.startForwarding());
  return {
    adapter: prepared.adapter,
    changes,
    eventHub,
    setStartSession: (implementation: ClaudeAgentSdkService["startSession"]) => {
      startSessionImpl = implementation;
    },
    setForkSession: (implementation: ClaudeAgentSdkService["forkSession"]) => {
      forkSessionImpl = implementation;
    },
    setResumeSession: (implementation: ClaudeAgentSdkService["resumeSession"]) => {
      resumeSessionImpl = implementation;
    },
    setContinueInterruptedTurn: (
      implementation: ClaudeAgentSdkService["continueInterruptedTurn"],
    ) => {
      continueInterruptedTurnImpl = implementation;
    },
    setLoadSessionContextUsage: (
      implementation: ClaudeAgentSdkService["loadSessionContextUsage"],
    ) => {
      loadSessionContextUsageImpl = implementation;
    },
    pauseNextMutation: () => {
      const barrier = {
        entered: Promise.withResolvers<void>(),
        release: Promise.withResolvers<void>(),
      };
      mutationBarrier = barrier;
      return barrier;
    },
    /** Fails the next mutation whose changes match, or the next mutation without `matches`. */
    failNextMutationAfterStateApply: (
      matches: (changes: readonly AgentSessionLiveAdapterChange[]) => boolean = () => true,
    ) => {
      failingMutation = matches;
    },
    setPrepareApprovalReply: (implementation: ClaudeAgentSdkService["prepareApprovalReply"]) => {
      prepareApprovalReplyImpl = implementation;
    },
    setPrepareQuestionReply: (implementation: ClaudeAgentSdkService["prepareQuestionReply"]) => {
      prepareQuestionReplyImpl = implementation;
    },
    setSendUserMessage: (implementation: ClaudeAgentSdkService["sendUserMessage"]) => {
      sendUserMessageImpl = implementation;
    },
    setUpdateSessionModel: (implementation: ClaudeAgentSdkService["updateSessionModel"]) => {
      updateSessionModelImpl = implementation;
    },
    setUpdateSessionTitle: (implementation: ClaudeAgentSdkService["updateSessionTitle"]) => {
      updateSessionTitleImpl = implementation;
    },
    setStopSession: (implementation: ClaudeAgentSdkService["stopSession"]) => {
      stopSessionImpl = implementation;
    },
    setReleaseSession: (implementation: ClaudeAgentSdkService["releaseSession"]) => {
      releaseSessionImpl = implementation;
    },
    setStopSessionsForRuntime: (
      implementation: ClaudeAgentSdkService["stopSessionsForRuntime"],
    ) => {
      stopSessionsForRuntimeImpl = implementation;
    },
    setDispose: (implementation: ClaudeAgentSdkService["dispose"]) => {
      disposeImpl = implementation;
    },
    setInspectSessionForImport: (
      implementation: ClaudeAgentSdkService["inspectSessionForImport"],
    ) => {
      inspectSessionForImportImpl = implementation;
    },
  };
};

const transcriptEventTypes = (changes: readonly AgentSessionLiveAdapterChange[]): string[] =>
  changes.flatMap((change) => (change.type === "transcript_event" ? [change.event.type] : []));

describe("Claude host live-session adapter", () => {
  test("delivers the native stream failure before finish while send waits for admission", async () => {
    const cause = new Error("Claude native stream failed before command admission.");
    const current = createNonAdmittingClaudeSession({
      input: { ...session.input },
      runtimeId: runtime.runtimeId,
      query: throwingClaudeQuery(cause),
      summary: { ...summary },
    });
    const store = createClaudeAgentSdkSessionStore();
    store.set(current);
    const harness = await createHarness(workingDirectoryDependencies, store);
    harness.setStartSession(() => Effect.succeed(current.summary));
    harness.setLoadSessionContextUsage(() => Effect.succeed(null));
    const sent = Promise.withResolvers<void>();
    harness.setSendUserMessage((messageInput, _runtimeId, options) =>
      Effect.tryPromise({
        try: () =>
          sendClaudeUserMessage({
            messageInput,
            session: current,
            emit: harness.eventHub.emit,
            now: () => "2026-10-23T00:00:00.000Z",
            randomId: () => "11111111-1111-4111-8111-111111111111",
            onSent: () => {
              sent.resolve();
              options?.onSent?.();
            },
          }),
        catch: (failure) => toHostOperationError(failure, "claudeRuntime.sendUserMessage"),
      }),
    );
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.changes.splice(0);
    const sending = Effect.runPromise(
      Effect.result(
        harness.adapter.sendUserMessage({
          ...sessionRef,
          sessionScope: current.input.sessionScope,
          delivery: "new_turn",
          parts: [{ kind: "text", text: "Build" }],
        }),
      ),
    );
    await sent.promise;
    expect(current.pendingUserMessageAdmissions.size).toBe(1);
    await consumeClaudeSession({
      emitLive: () => {},
      emit: harness.eventHub.emit,
      now: () => "2026-10-23T00:00:01.000Z",
      onBackgroundFailure: ignoreClaudeBackgroundFailure,
      session: current,
      sessionStore: store,
    });
    expect((await sending)._tag).toBe("Failure");
    await Effect.runPromise(harness.adapter.loadContext(sessionRef));
    const terminalEvents = harness.changes.flatMap((change) =>
      change.type === "transcript_event" &&
      (change.event.type === "session_error" || change.event.type === "session_finished")
        ? [change.event]
        : [],
    );
    expect(terminalEvents).toMatchObject([
      { type: "session_error", message: cause.message },
      { type: "session_finished" },
    ]);
    expect(store.get(current.externalSessionId)).toBeUndefined();
  });

  test.each(["success", "failure"] as const)(
    "delivers accepted turn output after natural stream closure: %s",
    async (outcome) => {
      const result =
        outcome === "success"
          ? claudeSdkMessageFixture({
              type: "result",
              uuid: "b2df82cf-31ea-4a64-a43f-7bf755178e2d",
              subtype: "success",
              result: "The reply is complete.",
              stop_reason: "end_turn",
            })
          : claudeSdkMessageFixture({
              type: "result",
              uuid: "b2df82cf-31ea-4a64-a43f-7bf755178e2d",
              subtype: "error_max_turns",
              errors: ["The native turn failed."],
            });
      const current = createNonAdmittingClaudeSession({
        input: { ...session.input },
        runtimeId: runtime.runtimeId,
        summary: { ...summary },
        query: claudeQueryWithMessages([
          claudeSdkMessageFixture({
            type: "assistant",
            uuid: "2c303b60-a614-4daa-b04d-1b6268985313",
            message: {
              id: "native-reply",
              role: "assistant",
              model: "claude-haiku-5-5",
              stop_reason: null,
              content: [{ type: "text", text: "The reply is complete." }],
            },
          }),
          result,
        ]),
      });
      const store = createClaudeAgentSdkSessionStore();
      store.set(current);
      const harness = await createHarness(workingDirectoryDependencies, store);
      harness.setStartSession(() => Effect.succeed(current.summary));
      harness.setLoadSessionContextUsage(() => Effect.succeed(null));
      await Effect.runPromise(harness.adapter.startSession(startInput));
      harness.changes.splice(0);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      harness.setUpdateSessionModel(() =>
        Effect.promise(async () => {
          entered.resolve();
          await release.promise;
        }),
      );
      const updating = Effect.runPromise(
        harness.adapter.updateSessionModel({
          ...sessionRef,
          sessionScope: current.input.sessionScope,
          model: null,
        }),
      );
      await entered.promise;
      try {
        await consumeClaudeSession({
          emitLive: () => {},
          emit: harness.eventHub.emit,
          now: () => "2026-10-24T16:00:00.000Z",
          onBackgroundFailure: ignoreClaudeBackgroundFailure,
          session: current,
          sessionStore: store,
        });
      } finally {
        release.resolve();
      }
      await updating;
      const terminalEvents = harness.changes.flatMap((change) =>
        change.type === "transcript_event" &&
        ["assistant_message", "turn_error", "session_turn_finished", "session_finished"].includes(
          change.event.type,
        )
          ? [change.event]
          : [],
      );
      expect(terminalEvents).toMatchObject(
        outcome === "success"
          ? [
              { type: "assistant_message", message: "The reply is complete." },
              { type: "session_turn_finished", turnOutcome: "completed" },
              { type: "session_finished" },
            ]
          : [
              { type: "turn_error", message: "The native turn failed." },
              { type: "session_turn_finished", turnOutcome: "failed" },
              { type: "session_finished" },
            ],
      );
      expect(store.get(current.externalSessionId)).toBeUndefined();
    },
  );

  test.each([
    "latest closed",
    "unconfirmed closing",
    "after Stop",
    "replacement live",
    "replacement closed",
  ] as const)("keeps queued events within their execution: %s", async (scenario) => {
    const store = createClaudeAgentSdkSessionStore();
    const current = createNonAdmittingClaudeSession({
      input: { ...session.input },
      runtimeId: runtime.runtimeId,
      summary: { ...summary },
    });
    store.set(current);
    const harness = await createHarness(workingDirectoryDependencies, store);
    harness.setStartSession(() => Effect.succeed(current.summary));
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.changes.splice(0);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    harness.setUpdateSessionModel(() =>
      Effect.promise(async () => {
        entered.resolve();
        await release.promise;
      }),
    );
    const updating = Effect.runPromise(
      harness.adapter.updateSessionModel({
        ...sessionRef,
        sessionScope: current.input.sessionScope,
        model: null,
      }),
    );
    await entered.promise;
    try {
      if (scenario === "after Stop")
        await Effect.runPromise(store.stopSession({ ...sessionRef, runtimeProfileId: "claude" }));
      harness.eventHub.emit(current, {
        type: "session_error",
        externalSessionId: current.externalSessionId,
        timestamp: "2026-10-23T00:00:00.000Z",
        message: "Failure from the old execution",
      });
      harness.eventHub.emit(current, {
        type: "assistant_message",
        externalSessionId: current.externalSessionId,
        timestamp: "2026-10-23T00:00:00.000Z",
        messageId: "queued-reply",
        message: "The accepted reply",
      });
      if (scenario === "unconfirmed closing") beginClaudeSessionClose(current);
      else if (scenario !== "after Stop") store.close(current);
      if (scenario === "replacement live" || scenario === "replacement closed") {
        const replacement = createNonAdmittingClaudeSession({
          input: { ...session.input },
          runtimeId: runtime.runtimeId,
          summary: { ...summary },
        });
        store.set(replacement);
        if (scenario === "replacement closed") store.close(replacement);
      }
    } finally {
      release.resolve();
    }
    await updating;
    const errorMessages = harness.changes.flatMap((change) =>
      change.type === "transcript_event" && change.event.type === "session_error"
        ? [change.event.message]
        : [],
    );
    expect(errorMessages).toEqual(
      scenario === "latest closed" || scenario === "unconfirmed closing"
        ? ["Failure from the old execution"]
        : [],
    );
    expect(
      harness.changes.flatMap((change) =>
        change.type === "transcript_event" && change.event.type === "assistant_message"
          ? [change.event.messageId]
          : [],
      ),
    ).toEqual(scenario === "latest closed" ? ["queued-reply"] : []);
  });

  test.each(["Stop", "runtime release"] as const)(
    "finishes a delegated session when its input interrupt fails during %s",
    async (operation) => {
      const current = createNonAdmittingClaudeSession({
        input: {
          ...session.input,
          sessionScope: {
            ...session.input.sessionScope,
            subagent: {
              subagentId: "review",
              binding: { rolePolicy: { tools: [], readOnly: true }, native: [], mcpTools: [] },
            },
          },
        },
        runtimeId: runtime.runtimeId,
        summary: { ...summary },
      });
      current.query.interrupt = async () => {
        throw new Error("No interrupt receipt");
      };
      current.pendingQuestions.set("question", {
        event: {
          type: "question_required",
          externalSessionId: current.externalSessionId,
          timestamp: summary.startedAt,
          requestId: "question",
          questions: [],
        },
        resolve: () => {},
      });
      const store = createClaudeAgentSdkSessionStore({
        emit: (source, event) => harness.eventHub.emit(source, event),
      });
      store.set(current);
      const harness = await createHarness(workingDirectoryDependencies, store);
      harness.setStartSession(() => Effect.succeed(current.summary));
      harness.setStopSession(store.stopSession);
      harness.setStopSessionsForRuntime(store.stopSessionsForRuntime);
      let disposed = false;
      harness.setDispose(() =>
        Effect.sync(() => {
          disposed = true;
        }),
      );
      await Effect.runPromise(harness.adapter.startSession(startInput));
      const logs: unknown[] = [];
      const capture = Effect.provideService(
        Logger.CurrentLoggers,
        new Set([Logger.make(({ logLevel, message }) => logs.push([logLevel, message]))]),
      );
      if (operation === "Stop") {
        await Effect.runPromise(harness.adapter.stopSession(sessionRef).pipe(capture));
        expect(harness.changes.filter((change) => change.type === "session_removed")).toHaveLength(
          1,
        );
      } else {
        expect(await Effect.runPromise(harness.adapter.releaseRuntime().pipe(capture))).toEqual([
          sessionRef,
        ]);
      }
      expect(logs).toEqual([
        ["Warn", ["Claude input interruption failed.", "No interrupt receipt"]],
      ]);
      expect(disposed).toBe(operation === "runtime release");
      expect(store.getForCleanup(current.externalSessionId)).toBeUndefined();
      expect(harness.changes).toContainEqual(
        expect.objectContaining({
          type: "transcript_event",
          event: expect.objectContaining({
            type: "session_finished",
            message: expect.stringContaining("No interrupt receipt"),
          }),
        }),
      );
    },
  );

  test.each(["Stop", "runtime release"] as const)(
    "delivers an accepted error before finish during %s",
    async (operation) => {
      const current = createNonAdmittingClaudeSession({
        input: { ...session.input },
        runtimeId: runtime.runtimeId,
        summary: { ...summary },
      });
      const store = createClaudeAgentSdkSessionStore({
        emit: (source, event) => harness.eventHub.emit(source, event),
      });
      store.set(current);
      const harness = await createHarness(workingDirectoryDependencies, store);
      harness.setStartSession(() => Effect.succeed(current.summary));
      await Effect.runPromise(harness.adapter.startSession(startInput));
      harness.changes.splice(0);
      const publishFailure = Effect.sync(() =>
        harness.eventHub.emit(current, {
          type: "session_error",
          externalSessionId: current.externalSessionId,
          timestamp: "2026-10-23T00:00:00.000Z",
          message: "Native stream failed during cleanup",
        }),
      );
      harness.setStopSession((input) =>
        publishFailure.pipe(Effect.andThen(store.stopSession(input))),
      );
      harness.setStopSessionsForRuntime((runtimeId) =>
        publishFailure.pipe(Effect.andThen(store.stopSessionsForRuntime(runtimeId))),
      );
      if (operation === "Stop") await Effect.runPromise(harness.adapter.stopSession(sessionRef));
      else await Effect.runPromise(harness.adapter.releaseRuntime());
      expect(transcriptEventTypes(harness.changes)).toEqual(["session_error", "session_finished"]);
    },
  );

  test("rejects old query events at acceptance and after a queued projection waits", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.changes.splice(0);
    const replacement = { ...session };
    const barrier = harness.pauseNextMutation();
    const message = (messageId: string) => ({
      type: "assistant_message" as const,
      externalSessionId: session.externalSessionId,
      timestamp: "2026-10-23T00:00:00.000Z",
      messageId,
      message: messageId,
    });
    harness.eventHub.emit(session, message("old-before-replacement"));
    await barrier.entered.promise;
    try {
      sessionsById.set(session.externalSessionId, replacement);
      harness.eventHub.emit(session, message("old-after-replacement"));
      harness.eventHub.emit(replacement, message("replacement-message"));
      barrier.release.resolve();
      await Effect.runPromise(
        harness.adapter.resumeSession({
          ...startInput,
          externalSessionId: session.externalSessionId,
          resumeMode: "reattach",
        }),
      );
      expect(
        harness.changes.flatMap((change) =>
          change.type === "transcript_event" && change.event.type === "assistant_message"
            ? [change.event.messageId]
            : [],
        ),
      ).toEqual(["replacement-message"]);
    } finally {
      barrier.release.resolve();
      sessionsById.set(session.externalSessionId, session);
    }
  });

  test("delegates interrupted-turn resume to the Claude service", async () => {
    const harness = await createHarness(workingDirectoryDependencies);
    const calls: Array<{ input: unknown; runtimeId: string }> = [];
    harness.setContinueInterruptedTurn((input, runtimeId) => {
      calls.push({ input, runtimeId });
      return Effect.succeed(summary);
    });

    const result = await Effect.runPromise(
      harness.adapter.continueInterruptedTurn({
        ...startInput,
        externalSessionId: "session-1",
      }),
    );

    expect(result).toMatchObject({
      externalSessionId: "session-1",
      runtimeKind: "claude",
      workingDirectory: "/repo/worktree",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      externalSessionId: "session-1",
      workingDirectory: "/repo/worktree",
      runtimeKind: "claude",
      runtimePolicy: { kind: "claude" },
      systemPrompt: "Build",
    });
  });

  test("stops a background task through the session store of a Claude runtime only", async () => {
    const stopped: unknown[] = [];
    const harness = await createHarness(workingDirectoryDependencies, {
      get: (externalSessionId) => sessionsById.get(externalSessionId),
      isLatest: () => true,
      stopBackgroundTask: (input) => Effect.sync(() => void stopped.push(input)),
    });
    const input = {
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      taskId: "dev",
    };

    await Effect.runPromise(harness.adapter.stopBackgroundTask(input));
    const error = await Effect.runPromise(
      Effect.flip(harness.adapter.stopBackgroundTask({ ...input, runtimeKind: "codex" })),
    );

    expect(stopped).toEqual([input]);
    expect(error).toBeInstanceOf(HostValidationError);
  });

  test("maps a native continuation identity mismatch to the typed resume failure", async () => {
    const harness = await createHarness(workingDirectoryDependencies);
    harness.setContinueInterruptedTurn(() =>
      Effect.fail(
        toHostOperationError(
          interruptedTurnResumeError({
            reason: "identity_mismatch",
            message:
              "Cannot continue interrupted turn Claude session 'session-1' from repo '/repo' and working directory '/repo/worktree'.",
          }),
          "claudeRuntime.continueInterruptedTurn",
        ),
      ),
    );

    const failure = await Effect.runPromise(
      Effect.flip(
        harness.adapter.continueInterruptedTurn({
          ...startInput,
          externalSessionId: "session-1",
        }),
      ),
    );

    expect(failure).toBeInstanceOf(AgentSessionResumeError);
    expect(failure).toMatchObject({
      reason: "identity_mismatch",
      operation: "claude-live-session.continue-interrupted-turn",
      nextAction:
        "Reopen the session from the session list so the stored identity matches, then retry Resume.",
    });
  });

  test("serializes new-message advice when Claude does not admit the continuation", async () => {
    const harness = await createHarness(workingDirectoryDependencies);
    harness.setContinueInterruptedTurn(() =>
      Effect.fail(
        toHostOperationError(
          interruptedTurnResumeError({
            reason: "continuation_failed",
            message:
              "Claude Code did not start the continuation for session 'session-1'. Send a new message to continue.",
          }),
          "claudeRuntime.createSession",
        ),
      ),
    );

    const failure = await Effect.runPromise(
      Effect.flip(
        harness.adapter.continueInterruptedTurn({
          ...startInput,
          externalSessionId: "session-1",
        }),
      ),
    );

    expect(hostInvokeFailureFromError(failure)).toMatchObject({
      kind: "agent_session_resume",
      agentSessionResumeFailure: {
        reason: "continuation_failed",
        message:
          "Claude Code did not start the continuation for session 'session-1'. Send a new message to continue.",
        nextAction: "Send a new message to continue.",
      },
    });
  });

  test("preserves source-specific recovery advice before native admission", async () => {
    const harness = await createHarness(workingDirectoryDependencies);
    harness.setContinueInterruptedTurn(() =>
      Effect.fail(
        new HostOperationError({
          operation: "claudeRuntime.createSession",
          message: "Claude initialization timed out. Check authentication and connectivity.",
        }),
      ),
    );

    const failure = await Effect.runPromise(
      Effect.flip(
        harness.adapter.continueInterruptedTurn({
          ...startInput,
          externalSessionId: "session-1",
        }),
      ),
    );

    expect(hostInvokeFailureFromError(failure)).toMatchObject({
      kind: "agent_session_resume",
      agentSessionResumeFailure: {
        reason: "continuation_failed",
        message: "Claude initialization timed out. Check authentication and connectivity.",
        nextAction: "Resolve the reported runtime failure, then retry Resume.",
      },
    });
  });

  test("serializes inspect-session advice when retaining an admitted continuation fails", async () => {
    const harness = await createHarness(workingDirectoryDependencies);
    harness.setContinueInterruptedTurn((_input, _runtimeId, onContinuationAdmission) =>
      Effect.sync(() => onContinuationAdmission?.()).pipe(
        Effect.as({ ...summary, status: "running" as const }),
      ),
    );
    // The goal restore commits first. The summary commit, which retains the running session, fails.
    harness.failNextMutationAfterStateApply((changes) =>
      changes.some(
        (change) => change.type === "session_upsert" && change.snapshot.activity === "running",
      ),
    );

    const failure = await Effect.runPromise(
      Effect.flip(
        harness.adapter.continueInterruptedTurn({
          ...startInput,
          externalSessionId: "session-1",
        }),
      ),
    );

    expect(hostInvokeFailureFromError(failure)).toMatchObject({
      kind: "agent_session_resume",
      agentSessionResumeFailure: {
        reason: "continuation_failed",
        message:
          "Publication failed. The adapter already accepted the continuation, so the runtime can be working on it.",
        nextAction:
          "Inspect the runtime and this session. Retry Resume only if the turn is still unfinished.",
      },
    });
  });

  test("serializes inspect-session advice when startup fails after native admission", async () => {
    const harness = await createHarness(workingDirectoryDependencies);
    harness.setContinueInterruptedTurn((_input, _runtimeId, onContinuationAdmission) =>
      Effect.sync(() => onContinuationAdmission?.()).pipe(
        Effect.andThen(
          Effect.fail(
            new HostOperationError({
              operation: "claudeRuntime.createSession",
              message: "Claude startup failed after admission.",
            }),
          ),
        ),
      ),
    );

    const failure = await Effect.runPromise(
      Effect.flip(
        harness.adapter.continueInterruptedTurn({
          ...startInput,
          externalSessionId: "session-1",
        }),
      ),
    );

    expect(hostInvokeFailureFromError(failure)).toMatchObject({
      kind: "agent_session_resume",
      agentSessionResumeFailure: {
        reason: "continuation_failed",
        message:
          "Claude startup failed after admission. The adapter already accepted the continuation, so the runtime can be working on it.",
        nextAction:
          "Inspect the runtime and this session. Retry Resume only if the turn is still unfinished.",
      },
    });
  });

  test.each(["user_message", "session_status"])(
    "retains acceptance when %s publication fails",
    async (eventType) => {
      const harness = await createHarness();
      await Effect.runPromise(
        harness.adapter.resumeSession({
          resumeMode: "reattach",
          ...startInput,
          externalSessionId: "session-1",
        }),
      );
      let sends = 0;
      harness.setSendUserMessage((input) =>
        Effect.sync(() => {
          sends += 1;
          harness.eventHub.emit(session, {
            type: "session_status",
            externalSessionId: input.externalSessionId,
            timestamp: "2026-09-12T10:00:00Z",
            status: { type: "busy", message: null },
          });
          return {
            type: "user_message" as const,
            externalSessionId: input.externalSessionId,
            timestamp: "2026-09-12T10:00:00Z",
            messageId: "accepted-1",
            message: "Hello",
            parts: [],
            state: "read" as const,
          };
        }),
      );
      harness.failNextMutationAfterStateApply(hasTranscriptEvent(eventType));
      const result = await Effect.runPromise(
        Effect.result(
          harness.adapter.sendUserMessage({
            delivery: "new_turn",
            ...startInput,
            externalSessionId: "session-1",
            parts: [{ kind: "text", text: "Hello" }],
          }),
        ),
      );
      expect(sends).toBe(1);
      expect(result._tag).toBe("Failure");
      if (result._tag !== "Failure") throw new Error("Expected publication failure");
      expect(result.failure).toBeInstanceOf(AgentSessionMessageAcceptedError);
      expect(result.failure).toMatchObject({
        failure: { stage: "live_update", acceptedMessage: { messageId: "accepted-1" } },
      });
    },
  );
  test("forwards repository controls after workspace validation", async () => {
    const harness = await createHarness();
    const repositoryInput = {
      ...startInput,
      sessionScope: { kind: "repository", workspaceId: "repo" } as const,
    };
    const repositorySummary = {
      ...summary,
      title: "Repository session",
      sessionAssociation: { kind: "repository", workspaceId: "repo" } as const,
    };
    const calls: Array<{ operation: string; sessionScope: unknown; runtimeId: string }> = [];
    harness.setStartSession((input, runtimeId) => {
      calls.push({ operation: "start", sessionScope: input.sessionScope, runtimeId });
      return Effect.succeed(repositorySummary);
    });
    harness.setResumeSession((input, runtimeId) => {
      calls.push({ operation: "resume", sessionScope: input.sessionScope, runtimeId });
      return Effect.succeed(repositorySummary);
    });
    harness.setForkSession((input, runtimeId) => {
      calls.push({ operation: "fork", sessionScope: input.sessionScope, runtimeId });
      return Effect.succeed(repositorySummary);
    });
    const loadContextScopes: unknown[] = [];
    harness.setLoadSessionContextUsage((input) => {
      loadContextScopes.push(input.sessionScope);
      return Effect.succeed(null);
    });
    harness.setSendUserMessage((input, runtimeId, options) => {
      calls.push({ operation: "send", sessionScope: input.sessionScope, runtimeId });
      options?.onSent?.();
      return Effect.succeed({
        type: "user_message",
        externalSessionId: input.externalSessionId,
        timestamp: "2026-07-17T10:02:00.000Z",
        messageId: "user-1",
        message: "Start",
        parts: [{ kind: "text", text: "Start" }],
        state: "read",
      });
    });

    await Effect.runPromise(harness.adapter.startSession(repositoryInput));
    await Effect.runPromise(
      harness.adapter.resumeSession({
        resumeMode: "reattach",
        ...repositoryInput,
        externalSessionId: "session-1",
      }),
    );
    await Effect.runPromise(
      harness.adapter.forkSession({
        ...repositoryInput,
        parentExternalSessionId: "parent-session",
      }),
    );
    let sent = 0;
    await Effect.runPromise(
      harness.adapter.sendUserMessage(
        {
          delivery: "new_turn",
          ...repositoryInput,
          externalSessionId: "session-1",
          parts: [{ kind: "text", text: "Start" }],
        },
        {
          onSent: () => {
            sent += 1;
          },
        },
      ),
    );
    // The SDK service reports when the message enters its input queue.
    expect(sent).toBe(1);
    await Effect.runPromise(
      harness.adapter.loadContext({
        ...repositoryInput,
        externalSessionId: "session-1",
      }),
    );

    expect(calls).toEqual([
      {
        operation: "start",
        sessionScope: { kind: "repository", workspaceId: "repo" },
        runtimeId: "runtime-1",
      },
      {
        operation: "resume",
        sessionScope: { kind: "repository", workspaceId: "repo" },
        runtimeId: "runtime-1",
      },
      {
        operation: "fork",
        sessionScope: { kind: "repository", workspaceId: "repo" },
        runtimeId: "runtime-1",
      },
      {
        operation: "send",
        sessionScope: { kind: "repository", workspaceId: "repo" },
        runtimeId: "runtime-1",
      },
    ]);
    expect(loadContextScopes).toEqual([{ kind: "repository", workspaceId: "repo" }]);
  });

  test("rejects session operations outside the selected workspace before calling the SDK", async () => {
    const harness = await createHarness();
    const sdkCalls = { start: 0, resume: 0, fork: 0, loadContext: 0, sendUserMessage: 0 };
    harness.setStartSession(() => {
      sdkCalls.start += 1;
      return Effect.succeed(summary);
    });
    harness.setResumeSession(() => {
      sdkCalls.resume += 1;
      return Effect.succeed(summary);
    });
    harness.setForkSession(() => {
      sdkCalls.fork += 1;
      return Effect.succeed(summary);
    });
    harness.setLoadSessionContextUsage(() => {
      sdkCalls.loadContext += 1;
      return Effect.succeed(null);
    });
    harness.setSendUserMessage(() => {
      sdkCalls.sendUserMessage += 1;
      return Effect.die("sendUserMessage should not be called");
    });
    const outsideWorkspaceInput = {
      ...startInput,
      workingDirectory: "/private",
    };
    const attempts = [
      harness.adapter.startSession(outsideWorkspaceInput).pipe(Effect.asVoid),
      harness.adapter
        .resumeSession({
          resumeMode: "reattach",
          ...outsideWorkspaceInput,
          externalSessionId: "session-1",
        })
        .pipe(Effect.asVoid),
      harness.adapter
        .forkSession({
          ...outsideWorkspaceInput,
          parentExternalSessionId: "parent-session",
        })
        .pipe(Effect.asVoid),
      harness.adapter
        .loadContext({
          ...outsideWorkspaceInput,
          externalSessionId: "session-1",
        })
        .pipe(Effect.asVoid),
      harness.adapter
        .sendUserMessage({
          ...outsideWorkspaceInput,
          externalSessionId: "session-1",
          parts: [{ kind: "text", text: "Start" }],
          delivery: "new_turn",
        })
        .pipe(Effect.asVoid),
    ];

    for (const attempt of attempts) {
      expect(await Effect.runPromise(Effect.result(attempt))).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "HostValidationError",
          field: "workingDirectory",
        },
      });
    }
    expect(sdkCalls).toEqual({
      start: 0,
      resume: 0,
      fork: 0,
      loadContext: 0,
      sendUserMessage: 0,
    });
  });

  test("keeps a no-message start idle after SDK initialization settles", async () => {
    const harness = await createHarness();
    harness.setStartSession((_input, _runtimeId, onSessionId) =>
      Effect.promise(async () => {
        onSessionId(session.externalSessionId);
        harness.eventHub.emit(session, {
          type: "session_started",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:01:00.000Z",
          message: "Started build session",
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        return summary;
      }),
    );

    await expect(
      Effect.runPromise(harness.adapter.startSession(startInput)),
    ).resolves.toMatchObject({
      externalSessionId: "session-1",
      status: "idle",
    });

    expect(
      await Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).toMatchObject({
      type: "live",
      session: { activity: "idle" },
    });
    expect(transcriptEventTypes(harness.changes)).toEqual(["session_started"]);
  });

  test.each(["start", "resume", "fork", "stop"] as const)(
    "keeps the live events of other sessions during a slow %s",
    async (control) => {
      const harness = await createHarness();
      if (control === "stop") {
        await Effect.runPromise(harness.adapter.startSession(startInput));
        harness.changes.splice(0);
      }
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const native = async () => {
        harness.eventHub.emit(session, {
          type: "session_started",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:01:00.000Z",
          message: "Native event",
        });
        entered.resolve();
        await release.promise;
        return summary;
      };
      harness.setStartSession((_input, _runtimeId, onSessionId) =>
        Effect.promise(() => (onSessionId("session-1"), native())),
      );
      harness.setForkSession((_input, _runtimeId, onSessionId) =>
        Effect.promise(() => (onSessionId("session-1"), native())),
      );
      harness.setResumeSession(() => Effect.promise(native));
      harness.setStopSession(() => Effect.promise(native).pipe(Effect.asVoid));
      const controls = {
        start: () => harness.adapter.startSession(startInput),
        resume: () =>
          harness.adapter.resumeSession({
            ...sessionRef,
            sessionScope: startInput.sessionScope,
            resumeMode: "reattach",
          }),
        fork: () =>
          harness.adapter.forkSession({ ...startInput, parentExternalSessionId: "parent-session" }),
        stop: () => harness.adapter.stopSession(sessionRef),
      };
      const running = Effect.runPromise(
        Effect.asVoid<unknown, HostError, never>(controls[control]()),
      );
      await entered.promise;
      harness.eventHub.emit(otherSession, {
        type: "session_status",
        externalSessionId: "session-2",
        timestamp: "2026-07-17T10:02:00.000Z",
        status: { type: "busy", message: null },
      });
      for (let turn = 0; turn < 20; turn++) await Effect.runPromise(Effect.yieldNow);
      const sessionsOf = () =>
        new Set(
          harness.changes.flatMap((change) =>
            change.type === "transcript_event" ? [change.event.externalSessionId] : [],
          ),
        );
      expect([...sessionsOf()]).toEqual(["session-2"]);

      release.resolve();
      await running;
      const own = harness.changes.filter(
        (change) =>
          (change.type === "session_upsert" &&
            change.snapshot.ref.externalSessionId === "session-1") ||
          (change.type === "session_removed" && change.ref.externalSessionId === "session-1") ||
          (change.type === "transcript_event" && change.event.externalSessionId === "session-1"),
      );
      // The commit of the control comes first. A stopped session then publishes nothing.
      expect(own.map((change) => change.type)).toEqual(
        control === "stop" ? ["session_removed"] : ["session_upsert", "transcript_event"],
      );
    },
  );

  test("publishes an accepted message when the stream ends before its commit", async () => {
    const store = createClaudeAgentSdkSessionStore({
      emit: (source, event) => harness.eventHub.emit(source, event),
    });
    const current = createClaudeSession({
      input: { ...session.input },
      runtimeId: runtime.runtimeId,
      summary: { ...summary },
    });
    const other = createClaudeSession({
      externalSessionId: "session-2",
      input: { ...otherSession.input },
      runtimeId: runtime.runtimeId,
      summary: { ...otherSummary },
    });
    store.set(current);
    store.set(other);
    const harness = await createHarness(workingDirectoryDependencies, store);
    const entered = Promise.withResolvers<void>();
    const accepted = Promise.withResolvers<void>();
    harness.setSendUserMessage(() =>
      Effect.promise(async () => {
        entered.resolve();
        await accepted.promise;
        return {
          type: "user_message",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:00.000Z",
          messageId: "message-1",
          message: "Hello",
          parts: [{ kind: "text", text: "Hello" }],
          state: "read",
        };
      }),
    );
    const send = Effect.runPromise(
      harness.adapter.sendUserMessage({
        ...sessionRef,
        sessionScope: startInput.sessionScope,
        parts: [{ kind: "text", text: "Hello" }],
        delivery: "new_turn",
      }),
    );
    await entered.promise;
    // The publication of another session holds the event lane, so the commit of the send waits.
    const publication = harness.pauseNextMutation();
    harness.eventHub.emit(other, {
      type: "session_status",
      externalSessionId: "session-2",
      timestamp: "2026-07-17T10:02:01.000Z",
      status: { type: "busy", message: null },
    });
    await publication.entered.promise;
    accepted.resolve();
    for (let turn = 0; turn < 20; turn++) await Effect.runPromise(Effect.yieldNow);
    harness.eventHub.emit(current, {
      type: "session_status",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:02:02.000Z",
      status: { type: "busy", message: null },
    });
    await Effect.runPromise(store.settle(current));
    store.finish(current, "Claude ended");
    publication.release.resolve();

    await expect(send).resolves.toMatchObject({ messageId: "message-1" });
    expect(
      transcriptEventTypes(
        harness.changes.filter(
          (change) =>
            change.type === "transcript_event" && change.event.externalSessionId === "session-1",
        ),
      ),
    ).toEqual(["user_message", "session_status", "session_finished"]);
  });

  test("keeps a send to the source of a fork behind the fork", async () => {
    const harness = await createHarness();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const steps: string[] = [];
    harness.setForkSession((_input, _runtimeId, onSessionId) =>
      Effect.promise(async () => {
        onSessionId("session-1");
        entered.resolve();
        await release.promise;
        steps.push("fork read its source");
        return summary;
      }),
    );
    harness.setSendUserMessage((input) =>
      Effect.suspend(() => {
        steps.push(`send to ${input.externalSessionId}`);
        return Effect.fail(new HostOperationError({ operation: "test.send", message: "Refused" }));
      }),
    );
    const send = (externalSessionId: string) =>
      Effect.runPromiseExit(
        harness.adapter.sendUserMessage({
          ...sessionRef,
          externalSessionId,
          sessionScope: startInput.sessionScope,
          parts: [{ kind: "text", text: "Hello" }],
          delivery: "new_turn",
        }),
      );
    const fork = Effect.runPromise(
      harness.adapter.forkSession({ ...startInput, parentExternalSessionId: "source" }),
    );
    await entered.promise;
    const sourceSend = send("source");
    await send("other");
    for (let turn = 0; turn < 20; turn++) await Effect.runPromise(Effect.yieldNow);
    expect(steps).toEqual(["send to other"]);

    release.resolve();
    await Promise.all([fork, sourceSend]);
    expect(steps.slice(1)).toEqual(["fork read its source", "send to source"]);
  });

  test("starts no process for a model change beside the start of another session", async () => {
    const store = createClaudeAgentSdkSessionStore({
      emit: (source, event) => harness.eventHub.emit(source, event),
    });
    const changed = createClaudeSession({
      externalSessionId: "session-2",
      input: { ...otherSession.input },
      runtimeId: runtime.runtimeId,
    });
    store.set(changed);
    const service = createClaudeServiceFixture(null, undefined, store, {
      resolveMcpBridgeConnection: () =>
        Effect.succeed({
          workspaceId: "other-repo",
          hostUrl: "http://127.0.0.1:1",
          hostToken: "test-token",
        }),
    });
    const steps: string[] = [];
    const metadata = spyOn(sessionMetadata, "getClaudeSessionMetadata").mockResolvedValue({
      ...otherSessionRef,
      title: "Other",
      updatedAt: 1,
    });
    // The launch of a saved session reads its todos first.
    const loadTodos = spyOn(todos, "loadClaudeTodos").mockImplementation(() => {
      steps.push("launch of the model change");
      return Effect.succeed([]);
    });
    const create = spyOn(sessionFactory, "createClaudeAgentSdkSession").mockImplementation(
      async ({ sessionStore }) => {
        const attached = createClaudeSession({
          externalSessionId: "session-2",
          input: { ...otherSession.input },
          runtimeId: runtime.runtimeId,
        });
        sessionStore.set(attached);
        return attached.summary;
      },
    );
    const harness = await createHarness(workingDirectoryDependencies, store);
    harness.setUpdateSessionModel((...args) => service.updateSessionModel(...args));
    const entered = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    harness.setStartSession((_input, _runtimeId, onSessionId) =>
      Effect.promise(async () => {
        onSessionId("session-1");
        entered.resolve();
        await started.promise;
        steps.push("other start ends");
        return summary;
      }),
    );
    const sending = Promise.withResolvers<void>();
    harness.setSendUserMessage(() =>
      Effect.tryPromise({
        try: async () => {
          await sending.promise;
          throw new Error("Claude ended");
        },
        catch: (cause) => toHostOperationError(cause, "test.send"),
      }),
    );
    try {
      const start = Effect.runPromise(harness.adapter.startSession(startInput));
      await entered.promise;
      const send = Effect.runPromiseExit(
        harness.adapter.sendUserMessage({
          ...otherSessionRef,
          sessionScope: otherStartInput.sessionScope,
          parts: [{ kind: "text", text: "Hello" }],
          delivery: "new_turn",
        }),
      );
      // The session has its process when the change arrives, and loses it while the change waits.
      const change = Effect.runPromise(
        harness.adapter.updateSessionModel({
          ...otherSessionRef,
          sessionScope: otherStartInput.sessionScope,
          model: null,
        }),
      );
      await Effect.runPromise(store.settle(changed));
      sending.resolve();
      await send;
      for (let turn = 0; turn < 50; turn++) await Effect.runPromise(Effect.yieldNow);
      expect(metadata).toHaveBeenCalled();
      expect(steps).toEqual([]);

      started.resolve();
      await Promise.all([start, change]);
      expect(steps).toEqual(["other start ends", "launch of the model change"]);
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      create.mockRestore();
      loadTodos.mockRestore();
      metadata.mockRestore();
      await Effect.runPromise(service.dispose());
    }
  });

  test("keeps the events of other sessions while a send waits for Claude", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.changes.splice(0);
    const entered = Promise.withResolvers<void>();
    const admitted = Promise.withResolvers<void>();
    harness.setSendUserMessage(() =>
      Effect.promise(async () => {
        harness.eventHub.emit(session, {
          type: "session_status",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:00.000Z",
          status: { type: "busy", message: null },
        });
        entered.resolve();
        await admitted.promise;
        return {
          type: "user_message",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:00.000Z",
          messageId: "message-1",
          message: "Hello",
          parts: [{ kind: "text", text: "Hello" }],
          state: "read",
        };
      }),
    );
    const send = Effect.runPromise(
      harness.adapter.sendUserMessage({
        ...sessionRef,
        sessionScope: startInput.sessionScope,
        parts: [{ kind: "text", text: "Hello" }],
        delivery: "new_turn",
      }),
    );
    await entered.promise;
    harness.eventHub.emit(otherSession, {
      type: "session_status",
      externalSessionId: "session-2",
      timestamp: "2026-07-17T10:02:01.000Z",
      status: { type: "busy", message: null },
    });
    for (let turn = 0; turn < 20; turn++) await Effect.runPromise(Effect.yieldNow);
    const published = () =>
      harness.changes.flatMap((change) =>
        change.type === "transcript_event"
          ? [`${change.event.externalSessionId} ${change.event.type}`]
          : [],
      );
    expect(published()).toEqual(["session-2 session_status"]);

    admitted.resolve();
    await send;
    expect(published().slice(1)).toEqual(["session-1 user_message", "session-1 session_status"]);
  });

  test("closes a session that still starts when the runtime release begins", async () => {
    const store = createClaudeAgentSdkSessionStore({
      emit: (source, event) => harness.eventHub.emit(source, event),
    });
    const starting = createNonAdmittingClaudeSession({
      input: { ...session.input },
      runtimeId: runtime.runtimeId,
      summary: { ...summary },
    });
    const harness = await createHarness(workingDirectoryDependencies, store);
    harness.setStopSessionsForRuntime(store.stopSessionsForRuntime);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    harness.setStartSession((_input, _runtimeId, onSessionId) =>
      Effect.promise(async () => {
        onSessionId(starting.externalSessionId);
        entered.resolve();
        await release.promise;
        store.set(starting);
        return starting.summary;
      }),
    );
    const start = Effect.runPromise(harness.adapter.startSession(startInput));
    await entered.promise;
    const released = Effect.runPromise(harness.adapter.releaseRuntime());
    for (let turn = 0; turn < 20; turn++) await Effect.runPromise(Effect.yieldNow);
    expect(starting.abortController.signal.aborted).toBe(false);

    release.resolve();
    await start;
    expect(await released).toEqual([sessionRef]);
    expect(starting.abortController.signal.aborted).toBe(true);
    expect([...store.values()]).toEqual([]);
  });

  test("keeps a no-message fork idle after SDK initialization settles", async () => {
    const harness = await createHarness();
    harness.setForkSession((_input, _runtimeId, onSessionId) =>
      Effect.promise(async () => {
        onSessionId(session.externalSessionId);
        harness.eventHub.emit(session, {
          type: "session_started",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:01:00.000Z",
          message: "Forked build session",
        });
        harness.eventHub.emit(session, {
          type: "session_idle",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:01:01.000Z",
        });
        return summary;
      }),
    );

    await expect(
      Effect.runPromise(
        harness.adapter.forkSession({
          ...startInput,
          parentExternalSessionId: "parent-session",
        }),
      ),
    ).resolves.toMatchObject({
      externalSessionId: "session-1",
      status: "idle",
    });

    const current = await Effect.runPromise(
      harness.adapter.readSnapshot({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      }),
    );
    expect(current).toMatchObject({
      type: "live",
      session: { activity: "idle" },
    });
    if (current.type !== "live") {
      throw new Error("Expected a live fork snapshot.");
    }
    expect(current.session.parentExternalSessionId).toBeUndefined();
  });

  test("publishes accepted input before draining its runtime response", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.changes.splice(0);
    harness.setSendUserMessage((input) =>
      Effect.promise(async () => {
        harness.eventHub.emit(session, {
          type: "session_status",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:00.000Z",
          status: { type: "busy", message: null },
        });
        harness.eventHub.emit(session, {
          type: "assistant_message",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:01.000Z",
          messageId: "assistant-1",
          message: "Done",
        });
        harness.eventHub.emit(session, {
          type: "session_idle",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:02.000Z",
        });
        await Promise.resolve();
        return {
          type: "user_message" as const,
          externalSessionId: input.externalSessionId,
          timestamp: "2026-07-17T10:01:59.000Z",
          messageId: "user-1",
          message: "Start",
          parts: [{ kind: "text" as const, text: "Start" }],
          state: "read" as const,
        };
      }),
    );

    await Effect.runPromise(
      harness.adapter.sendUserMessage({
        delivery: "new_turn",
        ...startInput,
        externalSessionId: "session-1",
        parts: [{ kind: "text", text: "Start" }],
      }),
    );

    expect(transcriptEventTypes(harness.changes)).toEqual([
      "user_message",
      "session_status",
      "assistant_message",
      "session_idle",
    ]);
  });

  test("reattaches live events when sending to a stopped session", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    await Effect.runPromise(
      harness.adapter.stopSession({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      }),
    );
    harness.changes.splice(0);
    harness.setSendUserMessage((input) =>
      Effect.promise(async () => {
        harness.eventHub.emit(session, {
          type: "session_started",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:00.000Z",
          message: "Resumed build session",
        });
        harness.eventHub.emit(session, {
          type: "session_status",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:01.000Z",
          status: { type: "busy", message: null },
        });
        harness.eventHub.emit(session, {
          type: "assistant_message",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:02.000Z",
          messageId: "assistant-1",
          message: "Done",
        });
        harness.eventHub.emit(session, {
          type: "session_idle",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:02:03.000Z",
        });
        return {
          type: "user_message" as const,
          externalSessionId: input.externalSessionId,
          timestamp: "2026-07-17T10:01:59.000Z",
          messageId: "user-1",
          message: "Resume",
          parts: [{ kind: "text" as const, text: "Resume" }],
          state: "read" as const,
        };
      }),
    );

    await Effect.runPromise(
      harness.adapter.sendUserMessage({
        delivery: "new_turn",
        ...startInput,
        externalSessionId: "session-1",
        parts: [{ kind: "text", text: "Resume" }],
      }),
    );

    expect(harness.changes[0]).toMatchObject({
      type: "transcript_event",
      event: { type: "user_message" },
    });
    expect(transcriptEventTypes(harness.changes)).toEqual([
      "user_message",
      "session_started",
      "session_status",
      "assistant_message",
      "session_idle",
    ]);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: { activity: "idle" },
    });
  });

  test("keeps pending activity when an already-live session is resumed", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.eventHub.emit(session, {
      type: "approval_required",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:01:30.000Z",
      requestId: "approval-1",
      requestType: "command_execution",
      title: "Approve command",
      supportedReplyOutcomes: ["approve_once", "reject"],
    });

    await Effect.runPromise(
      harness.adapter.resumeSession({
        resumeMode: "reattach",
        ...startInput,
        externalSessionId: "session-1",
      }),
    );

    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: {
        activity: "waiting_for_permission",
        pendingApprovals: [{ requestId: "approval-1" }],
      },
    });
  });

  test("keeps a current running session running when it is resumed", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.eventHub.emit(session, {
      type: "session_status",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:01:30.000Z",
      status: { type: "busy", message: null },
    });

    await Effect.runPromise(
      harness.adapter.resumeSession({
        resumeMode: "reattach",
        ...startInput,
        externalSessionId: "session-1",
      }),
    );

    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: { activity: "running" },
    });
  });

  test("keeps a current pending question intact when it is resumed", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.eventHub.emit(session, {
      type: "question_required",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:01:30.000Z",
      requestId: "question-1",
      questions: [
        {
          question: "Proceed?",
          header: "Decision",
          options: [{ label: "Yes", description: "Continue." }],
          multiple: false,
          custom: true,
        },
      ],
    });

    await Effect.runPromise(
      harness.adapter.resumeSession({
        resumeMode: "reattach",
        ...startInput,
        externalSessionId: "session-1",
      }),
    );

    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: {
        activity: "waiting_for_question",
        pendingQuestions: [
          {
            requestId: "question-1",
            questions: [{ question: "Proceed?", header: "Decision" }],
          },
        ],
      },
    });
  });

  test("does not release an approval until its live resolution is published", async () => {
    const harness = await createHarness();
    const completed: string[] = [];
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.eventHub.emit(session, {
      type: "approval_required",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:01:30.000Z",
      requestId: "approval-1",
      requestType: "command_execution",
      title: "Approve command",
      supportedReplyOutcomes: ["approve_once", "reject"],
    });
    const resolution = {
      event: {
        type: "approval_resolved",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:01:31.000Z",
        requestId: "approval-1",
      },
      complete: () => completed.push("approval-1"),
    } satisfies ClaudePendingInputResolution;
    harness.setPrepareApprovalReply(() => Effect.succeed(resolution));
    harness.failNextMutationAfterStateApply();

    await expect(
      Effect.runPromise(
        harness.adapter.replyApproval({
          ...startInput,
          externalSessionId: "session-1",
          requestId: "approval-1",
          outcome: "approve_once",
        }),
      ),
    ).rejects.toThrow("Publication failed.");

    expect(completed).toEqual([]);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: {
        activity: "waiting_for_permission",
        pendingApprovals: [{ requestId: "approval-1" }],
      },
    });

    await Effect.runPromise(
      harness.adapter.replyApproval({
        ...startInput,
        externalSessionId: "session-1",
        requestId: "approval-1",
        outcome: "approve_once",
      }),
    );

    expect(completed).toEqual(["approval-1"]);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: { pendingApprovals: [] },
    });
  });

  test("does not release a question until its live resolution is published", async () => {
    const harness = await createHarness();
    const completed: string[] = [];
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.eventHub.emit(session, {
      type: "question_required",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:01:30.000Z",
      requestId: "question-1",
      questions: [
        {
          question: "Proceed?",
          header: "Decision",
          options: [{ label: "Yes", description: "Continue." }],
          multiple: false,
          custom: true,
        },
      ],
    });
    const resolution = {
      event: {
        type: "question_resolved",
        externalSessionId: "session-1",
        timestamp: "2026-07-17T10:01:31.000Z",
        requestId: "question-1",
      },
      complete: () => completed.push("question-1"),
    } satisfies ClaudePendingInputResolution;
    harness.setPrepareQuestionReply(() => Effect.succeed(resolution));
    harness.failNextMutationAfterStateApply();

    await expect(
      Effect.runPromise(
        harness.adapter.replyQuestion({
          ...startInput,
          externalSessionId: "session-1",
          requestId: "question-1",
          answers: [["Yes"]],
        }),
      ),
    ).rejects.toThrow("Publication failed.");

    expect(completed).toEqual([]);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: {
        activity: "waiting_for_question",
        pendingQuestions: [{ requestId: "question-1" }],
      },
    });

    await Effect.runPromise(
      harness.adapter.replyQuestion({
        ...startInput,
        externalSessionId: "session-1",
        requestId: "question-1",
        answers: [["Yes"]],
      }),
    );

    expect(completed).toEqual(["question-1"]);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: { pendingQuestions: [] },
    });
  });

  test("resolves a nested subagent approval through the root session", async () => {
    const harness = await createHarness();
    const completed: string[] = [];
    const parentExternalSessionId = "session-1::claude-subagent::outer-agent";
    const childExternalSessionId = `${parentExternalSessionId}::claude-subagent::nested-agent`;
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.eventHub.emit(session, {
      type: "approval_required",
      externalSessionId: childExternalSessionId,
      parentExternalSessionId,
      childExternalSessionId,
      subagentCorrelationKey: "nested-agent",
      timestamp: "2026-07-17T10:01:30.000Z",
      requestId: "approval-1",
      requestType: "command_execution",
      title: "Approve command",
      supportedReplyOutcomes: ["approve_once", "reject"],
    });
    harness.setPrepareApprovalReply(() =>
      Effect.succeed({
        event: {
          type: "approval_resolved",
          externalSessionId: childExternalSessionId,
          parentExternalSessionId,
          childExternalSessionId,
          subagentCorrelationKey: "nested-agent",
          timestamp: "2026-07-17T10:01:31.000Z",
          requestId: "approval-1",
        },
        complete: () => completed.push("approval-1"),
      }),
    );

    await Effect.runPromise(
      harness.adapter.replyApproval({
        ...startInput,
        externalSessionId: childExternalSessionId,
        requestId: "approval-1",
        outcome: "approve_once",
      }),
    );

    expect(completed).toEqual(["approval-1"]);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: childExternalSessionId,
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: { pendingApprovals: [] },
    });
  });

  test("resolves a nested subagent question through the root session", async () => {
    const harness = await createHarness();
    const completed: string[] = [];
    const parentExternalSessionId = "session-1::claude-subagent::outer-agent";
    const childExternalSessionId = `${parentExternalSessionId}::claude-subagent::nested-agent`;
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.eventHub.emit(session, {
      type: "question_required",
      externalSessionId: childExternalSessionId,
      parentExternalSessionId,
      childExternalSessionId,
      subagentCorrelationKey: "nested-agent",
      timestamp: "2026-07-17T10:01:30.000Z",
      requestId: "question-1",
      questions: [
        {
          question: "Proceed?",
          header: "Decision",
          options: [{ label: "Yes", description: "Continue." }],
          multiple: false,
          custom: true,
        },
      ],
    });
    harness.setPrepareQuestionReply(() =>
      Effect.succeed({
        event: {
          type: "question_resolved",
          externalSessionId: childExternalSessionId,
          parentExternalSessionId,
          childExternalSessionId,
          subagentCorrelationKey: "nested-agent",
          timestamp: "2026-07-17T10:01:31.000Z",
          requestId: "question-1",
        },
        complete: () => completed.push("question-1"),
      }),
    );

    await Effect.runPromise(
      harness.adapter.replyQuestion({
        ...startInput,
        externalSessionId: childExternalSessionId,
        requestId: "question-1",
        answers: [["Yes"]],
      }),
    );

    expect(completed).toEqual(["question-1"]);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: childExternalSessionId,
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: { pendingQuestions: [] },
    });
  });

  test("uses the SDK summary when resuming a session that is not loaded", async () => {
    const harness = await createHarness();
    harness.setResumeSession(() => Effect.succeed(summary));

    await Effect.runPromise(
      harness.adapter.resumeSession({
        resumeMode: "reattach",
        ...startInput,
        externalSessionId: "session-1",
      }),
    );

    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: { activity: "idle" },
    });
  });

  test("lets a direct context read replace an older event queued before the read", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.setLoadSessionContextUsage(() =>
      Effect.succeed({ totalTokens: 120, contextWindow: 200 }),
    );
    const eventMutation = harness.pauseNextMutation();
    harness.eventHub.emit(session, {
      type: "session_context_updated",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:02:00.000Z",
      totalTokens: 99,
      contextWindow: 200,
    });
    await eventMutation.entered.promise;

    const loadPromise = Effect.runPromise(
      harness.adapter.loadContext({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      }),
    );
    eventMutation.release.resolve();

    await expect(loadPromise).resolves.toEqual({ totalTokens: 120, contextWindow: 200 });
  });

  test("keeps a context event that arrives during a direct read", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    const readStarted = Promise.withResolvers<void>();
    const directRead = Promise.withResolvers<{ totalTokens: number; contextWindow: number }>();
    harness.setLoadSessionContextUsage(() =>
      Effect.promise(async () => {
        readStarted.resolve();
        return directRead.promise;
      }),
    );

    const loadPromise = Effect.runPromise(
      harness.adapter.loadContext({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      }),
    );
    await readStarted.promise;
    harness.eventHub.emit(session, {
      type: "session_context_updated",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:02:00.000Z",
      totalTokens: 130,
      contextWindow: 200,
    });
    directRead.resolve({ totalTokens: 120, contextWindow: 200 });

    await expect(loadPromise).resolves.toEqual({ totalTokens: 130, contextWindow: 200 });
  });

  test("keeps an equal-valued context event that arrives during a direct read", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.setLoadSessionContextUsage(() =>
      Effect.succeed({ totalTokens: 100, contextWindow: 200 }),
    );
    await Effect.runPromise(
      harness.adapter.loadContext({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      }),
    );

    const readStarted = Promise.withResolvers<void>();
    const directRead = Promise.withResolvers<{ totalTokens: number; contextWindow: number }>();
    harness.setLoadSessionContextUsage(() =>
      Effect.promise(async () => {
        readStarted.resolve();
        return directRead.promise;
      }),
    );

    const loadPromise = Effect.runPromise(
      harness.adapter.loadContext({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      }),
    );
    await readStarted.promise;
    harness.eventHub.emit(session, {
      type: "session_context_updated",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:02:00.000Z",
      totalTokens: 100,
      contextWindow: 200,
    });
    directRead.resolve({ totalTokens: 120, contextWindow: 200 });

    await expect(loadPromise).resolves.toEqual({ totalTokens: 100, contextWindow: 200 });
  });

  test("publishes retractions but not status events buffered during release", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.changes.splice(0);
    harness.setReleaseSession(() =>
      Effect.sync(() => {
        harness.eventHub.emit(session, {
          type: "session_status",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:03:00.000Z",
          status: { type: "busy", message: null },
        });
        harness.eventHub.emit(session, {
          type: "transcript_retracted",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:03:01.000Z",
          messageIds: ["queued-user-1"],
        });
      }),
    );

    await Effect.runPromise(
      harness.adapter.releaseSession({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      }),
    );

    expect(harness.changes).toEqual([
      {
        type: "transcript_event",
        event: expect.objectContaining({
          type: "transcript_retracted",
          messageIds: ["queued-user-1"],
        }),
      },
      {
        type: "session_removed",
        ref: {
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        },
      },
    ]);
  });

  test("publishes queued-message retraction and finish before removing a stopped session", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.changes.splice(0);
    harness.setStopSession(() =>
      Effect.sync(() => {
        harness.eventHub.emit(session, {
          type: "transcript_retracted",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:03:00.000Z",
          messageIds: ["queued-user-1"],
        });
        harness.eventHub.emit(session, {
          type: "session_finished",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:03:01.000Z",
          message: "Session stopped",
        });
      }),
    );

    await Effect.runPromise(
      harness.adapter.stopSession({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      }),
    );

    expect(transcriptEventTypes(harness.changes)).toEqual([
      "transcript_retracted",
      "session_finished",
    ]);
    expect(harness.changes.filter((change) => change.type === "session_removed")).toHaveLength(1);
  });

  test("retracts queued user messages while releasing the runtime", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.setSendUserMessage((input) =>
      Effect.succeed({
        type: "user_message",
        externalSessionId: input.externalSessionId,
        timestamp: "2026-07-17T10:02:00.000Z",
        messageId: "queued-user-1",
        message: "Queued",
        parts: [{ kind: "text", text: "Queued" }],
        state: "queued",
      }),
    );
    await Effect.runPromise(
      harness.adapter.sendUserMessage({
        delivery: "new_turn",
        ...startInput,
        externalSessionId: "session-1",
        parts: [{ kind: "text", text: "Queued" }],
      }),
    );
    harness.changes.splice(0);
    harness.setStopSessionsForRuntime(() =>
      Effect.sync(() => {
        harness.eventHub.emit(session, {
          type: "transcript_retracted",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:03:00.000Z",
          messageIds: ["queued-user-1"],
        });
        harness.eventHub.emit(session, {
          type: "session_finished",
          externalSessionId: "session-1",
          timestamp: "2026-07-17T10:03:01.000Z",
          message: "Finished",
        });
      }),
    );

    await expect(Effect.runPromise(harness.adapter.releaseRuntime())).resolves.toEqual([
      {
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      },
    ]);
    expect(transcriptEventTypes(harness.changes)).toEqual([
      "transcript_retracted",
      "session_finished",
    ]);
  });

  test("retains runtime state when cleanup fails so release can be retried", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    let cleanupAttempts = 0;
    let disposeCalls = 0;
    harness.setDispose(() => Effect.sync(() => void (disposeCalls += 1)));
    harness.setStopSessionsForRuntime(() => {
      cleanupAttempts += 1;
      return cleanupAttempts === 1
        ? Effect.fail(
            new HostOperationError({
              operation: "test.stop-sessions",
              message: "Claude cleanup failed.",
            }),
          )
        : Effect.void;
    });

    await expect(Effect.runPromise(harness.adapter.releaseRuntime())).rejects.toThrow(
      "Claude cleanup failed.",
    );
    expect(disposeCalls).toBe(0);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({ type: "live" });

    await expect(Effect.runPromise(harness.adapter.releaseRuntime())).resolves.toEqual([
      {
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      },
    ]);
    expect(cleanupAttempts).toBe(2);
    expect(disposeCalls).toBe(1);
  });

  test("serializes live model updates in selection order", async () => {
    const harness = await createHarness();
    const startedModels: string[] = [];
    let releaseFirstUpdate: (() => void) | undefined;
    const firstUpdateReleased = new Promise<void>((resolve) => {
      releaseFirstUpdate = resolve;
    });
    let markFirstUpdateStarted: (() => void) | undefined;
    const firstUpdateStarted = new Promise<void>((resolve) => {
      markFirstUpdateStarted = resolve;
    });
    harness.setUpdateSessionModel((input, runtimeId) =>
      Effect.promise(async () => {
        expect(runtimeId).toBe("runtime-1");
        expect(input.sessionScope).toEqual({ kind: "repository", workspaceId: "repo" });
        startedModels.push(input.model?.modelId ?? "default");
        if (startedModels.length === 1) {
          markFirstUpdateStarted?.();
          await firstUpdateReleased;
        }
      }),
    );
    const controlRef = {
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
    };

    const firstUpdate = Effect.runPromise(
      harness.adapter.updateSessionModel({
        ...controlRef,
        sessionScope: { kind: "repository", workspaceId: "repo" },
        model: {
          providerId: "claude",
          modelId: "claude-a",
        },
      }),
    );
    await firstUpdateStarted;
    const secondUpdate = Effect.runPromise(
      harness.adapter.updateSessionModel({
        ...controlRef,
        sessionScope: { kind: "repository", workspaceId: "repo" },
        model: {
          providerId: "claude",
          modelId: "claude-b",
        },
      }),
    );
    await Promise.resolve();

    expect(startedModels).toEqual(["claude-a"]);

    releaseFirstUpdate?.();
    await Promise.all([firstUpdate, secondUpdate]);
    expect(startedModels).toEqual(["claude-a", "claude-b"]);
  });

  test("delegates a live session title update to the Claude service", async () => {
    const harness = await createHarness();
    const calls: unknown[] = [];
    harness.setUpdateSessionTitle((input) =>
      Effect.sync(() => {
        calls.push(input);
        return {
          status: "renamed" as const,
          summary: {
            ...summary,
            title: input.title,
            sessionAssociation: {
              kind: "repository" as const,
              workspaceId: "repo",
              title: input.title,
            },
          },
        };
      }),
    );
    const controlRef = {
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      title: "Renamed",
    };

    await Effect.runPromise(harness.adapter.updateSessionTitle(controlRef));

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      externalSessionId: "session-1",
      workingDirectory: "/repo/worktree",
      title: "Renamed",
    });
  });

  test("keeps the current activity when a title update runs", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.eventHub.emit(session, {
      type: "session_status",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T10:01:30.000Z",
      status: { type: "busy", message: null },
    });
    harness.setUpdateSessionTitle((input) =>
      Effect.succeed({
        status: "renamed" as const,
        summary: { ...summary, title: input.title },
      }),
    );

    await Effect.runPromise(
      harness.adapter.updateSessionTitle({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
        title: "Renamed",
      }),
    );

    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({
      type: "live",
      session: { activity: "running", title: "Renamed" },
    });
  });

  test("keeps the saved title when the runtime does not hold the session", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.setUpdateSessionTitle(() => Effect.succeed({ status: "not_attached" as const }));
    harness.changes.length = 0;

    await expect(
      Effect.runPromise(
        harness.adapter.updateSessionTitle({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
          title: "Renamed",
        }),
      ),
    ).resolves.toEqual({ status: "not_attached" });

    expect(harness.changes).toEqual([]);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({ type: "live", session: { title: "Claude build" } });
  });

  test("keeps the saved title when the runtime rename fails", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.setUpdateSessionTitle(() =>
      Effect.fail(new HostOperationError({ operation: "test.rename", message: "Rename failed." })),
    );
    harness.changes.length = 0;

    await expect(
      Effect.runPromise(
        harness.adapter.updateSessionTitle({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
          title: "Renamed",
        }),
      ),
    ).rejects.toThrow("Rename failed.");

    expect(harness.changes).toEqual([]);
    await expect(
      Effect.runPromise(
        harness.adapter.readSnapshot({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        }),
      ),
    ).resolves.toMatchObject({ type: "live", session: { title: "Claude build" } });
  });

  describe("with sessions from two repositories", () => {
    const startBothSessions = async (harness: Awaited<ReturnType<typeof createHarness>>) => {
      harness.setStartSession((input) =>
        Effect.succeed(input.workspaceId === "other-repo" ? otherSummary : summary),
      );
      await Effect.runPromise(harness.adapter.startSession(startInput));
      await Effect.runPromise(harness.adapter.startSession(otherStartInput));
    };

    test("lists the sessions of every repository from one runtime adapter", async () => {
      const harness = await createHarness();

      await startBothSessions(harness);

      const snapshots = await Effect.runPromise(harness.adapter.listSnapshots());
      expect(snapshots.map((snapshot) => snapshot.ref)).toEqual([sessionRef, otherSessionRef]);
      expect(
        harness.changes.flatMap((change) =>
          change.type === "session_upsert" ? [change.snapshot.ref] : [],
        ),
      ).toEqual([sessionRef, otherSessionRef]);
    });

    test("publishes runtime events with the repository of their session", async () => {
      const harness = await createHarness();
      await startBothSessions(harness);
      harness.changes.splice(0);
      const catalog = { commands: [] };
      harness.setLoadSessionContextUsage(() => Effect.succeed(null));

      harness.eventHub.emit(otherSession, {
        type: "runtime_slash_commands_changed",
        externalSessionId: "session-2",
        timestamp: "2026-07-17T10:05:00.000Z",
        catalog,
      });
      await Effect.runPromise(
        harness.adapter.loadContext({
          ...otherSessionRef,
          sessionScope: { kind: "repository", workspaceId: "other-repo" },
        }),
      );

      expect(harness.changes).toContainEqual({
        type: "slash_command_catalog_updated",
        ...claudeOtherRepoScope,
        workingDirectory: "/other-repo",
        catalog,
      });
    });

    test("reports an event projection fault to the session", async () => {
      const harness = await createHarness();
      await startBothSessions(harness);
      harness.changes.splice(0);
      harness.failNextMutationAfterStateApply(hasTranscriptEvent("session_started"));

      harness.eventHub.emit(otherSession, {
        type: "session_started",
        externalSessionId: "session-2",
        timestamp: "2026-07-17T10:05:00.000Z",
        message: "Started",
      });
      harness.setLoadSessionContextUsage(() => Effect.succeed(null));
      await expect(
        Effect.runPromise(
          harness.adapter.loadContext({
            ...otherSessionRef,
            sessionScope: { kind: "repository", workspaceId: "other-repo" },
          }),
        ),
      ).rejects.toThrow("Publication failed.");

      expect(harness.changes).toEqual([
        {
          type: "fault",
          ...otherRepoScope,
          ref: otherSessionRef,
          operation: "test.publish",
          message: "Publication failed.",
        },
      ]);
    });

    test("reports a title projection fault to the repository of the request", async () => {
      const harness = await createHarness();
      await startBothSessions(harness);
      harness.setUpdateSessionTitle((input) =>
        Effect.succeed({
          status: "renamed" as const,
          summary: { ...otherSummary, title: input.title },
        }),
      );
      harness.changes.splice(0);
      harness.failNextMutationAfterStateApply();

      await expect(
        Effect.runPromise(
          harness.adapter.updateSessionTitle({ ...otherSessionRef, title: "Renamed" }),
        ),
      ).resolves.toEqual({ status: "renamed" });

      expect(harness.changes).toEqual([
        {
          type: "fault",
          ...otherRepoScope,
          operation: "claude-live-session.update-session-title",
          message: "Publication failed.",
        },
      ]);
    });

    test("retains an imported session under the repository of the import request", async () => {
      const harness = await createHarness();
      await startBothSessions(harness);
      harness.setInspectSessionForImport(() =>
        Effect.succeed({
          metadata: {
            externalSessionId: "session-3",
            runtimeKind: "claude",
            workingDirectory: "/other-repo",
            title: "Imported",
            updatedAt: null,
          },
          selectedModel: null,
          attach: Effect.succeed({ ...otherSummary, externalSessionId: "session-3" }),
        }),
      );
      const importedRef = { ...otherSessionRef, externalSessionId: "session-3" };

      const source = await Effect.runPromise(
        harness.adapter.sessionImport.inspectSession({
          ...importedRef,
          sessionScope: { kind: "repository", workspaceId: "other-repo" },
        }),
      );
      await Effect.runPromise(source.attach);

      const snapshots = await Effect.runPromise(harness.adapter.listSnapshots());
      expect(snapshots.map((snapshot) => snapshot.ref)).toEqual([
        sessionRef,
        otherSessionRef,
        importedRef,
      ]);
      expect(harness.changes).toContainEqual(
        expect.objectContaining({
          type: "session_upsert",
          provenance: "baseline",
          snapshot: expect.objectContaining({ ref: importedRef }),
        }),
      );
    });

    test("removes only the session tree of a stopped session", async () => {
      const harness = await createHarness();
      await startBothSessions(harness);
      const stopped: unknown[] = [];
      harness.setStopSession((input) =>
        Effect.sync(() => {
          stopped.push(input);
          harness.eventHub.emit(otherSession, {
            type: "session_finished",
            externalSessionId: "session-2",
            timestamp: "2026-07-17T10:06:00.000Z",
            message: "Session stopped",
          });
        }),
      );

      await Effect.runPromise(harness.adapter.stopSession(otherSessionRef));

      expect(stopped).toEqual([{ ...otherSessionRef, runtimeProfileId: "claude" }]);
      const snapshots = await Effect.runPromise(harness.adapter.listSnapshots());
      expect(snapshots.map((snapshot) => snapshot.ref)).toEqual([sessionRef]);
    });

    test("releases the sessions of every repository and disposes the service", async () => {
      const harness = await createHarness();
      await startBothSessions(harness);
      const stoppedRuntimeIds: string[] = [];
      let disposeCalls = 0;
      harness.setStopSessionsForRuntime((runtimeId) =>
        Effect.sync(() => {
          stoppedRuntimeIds.push(runtimeId);
        }),
      );
      harness.setDispose(() => Effect.sync(() => void (disposeCalls += 1)));

      await expect(Effect.runPromise(harness.adapter.releaseRuntime())).resolves.toEqual([
        sessionRef,
        otherSessionRef,
      ]);

      expect(stoppedRuntimeIds).toEqual(["runtime-1"]);
      expect(disposeCalls).toBe(1);
      await expect(Effect.runPromise(harness.adapter.listSnapshots())).resolves.toEqual([]);
    });
  });
});

describe("Claude host live-session adapter goals", () => {
  const OBJECTIVE = "All tests pass";
  const setRecord = {
    type: "attachment",
    uuid: "g1",
    parentUuid: null,
    attachment: { type: "goal_status", met: false, sentinel: true, condition: OBJECTIVE },
  };
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  const goalHarness = async (records: object[] = []) => {
    const configDirectory = await mkdtemp(join(tmpdir(), "claude-goal-adapter-"));
    directories.push(configDirectory);
    const projectDirectory = join(configDirectory, "projects", "-repo");
    await mkdir(projectDirectory, { recursive: true });
    const transcript = join(projectDirectory, `${session.externalSessionId}.jsonl`);
    await writeFile(transcript, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
    const { goalTracking: _sharedTracking, ...base } = session;
    const goalSession: ClaudeSessionContext = {
      ...base,
      acceptedUserMessages: [],
      transcriptEnvironment: { CLAUDE_CONFIG_DIR: configDirectory },
    };
    const harness = await createHarness(workingDirectoryDependencies, {
      get: (externalSessionId) =>
        externalSessionId === goalSession.externalSessionId ? goalSession : undefined,
      isLatest: (candidate) => candidate === goalSession,
      stopBackgroundTask: () => Effect.die(new Error("unexpected background task stop")),
    });
    harness.setStartSession(() => Effect.succeed(summary));
    harness.setLoadSessionContextUsage(() => Effect.succeed(null));
    const sent: Parameters<ClaudeAgentSdkService["sendUserMessage"]>[0][] = [];
    const observe = (frame: ClaudeProtocolObject) =>
      observeClaudeGoalFrame({
        session: goalSession,
        // SAFETY: The observer reads frames through its own schemas, like live SDK frames.
        message: frame as SDKMessage,
        now: () => "2026-11-07T10:00:01.000Z",
        emit: (event) => harness.eventHub.emit(goalSession, event),
        onFailure: () => {},
      });
    const reply = (args: string, text: string) =>
      observe({
        type: "assistant",
        parent_tool_use_id: null,
        local_command_run: { command: "goal", args },
        message: { model: "<synthetic>", content: [{ type: "text", text }] },
      });
    const accept = (messageId: string, text: string) =>
      Effect.succeed({
        type: "user_message" as const,
        externalSessionId: session.externalSessionId,
        timestamp: "2026-11-07T10:00:00.000Z",
        messageId,
        message: text,
        parts: [{ kind: "text" as const, text }],
        state: "read" as const,
      });
    const snapshotGoal = async () => {
      await Effect.runPromise(harness.adapter.loadContext(sessionRef));
      const snapshots = await Effect.runPromise(harness.adapter.listSnapshots());
      return snapshots[0]?.goal;
    };
    return { harness, goalSession, sent, reply, observe, accept, snapshotGoal, transcript };
  };

  const goalInput = (command: AgentSessionGoalCommand) => ({
    ...sessionRef,
    sessionScope: startInput.sessionScope,
    command,
  });

  test("refuses to pause a goal", async () => {
    const { harness } = await goalHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    const result = await Effect.runPromise(
      Effect.result(harness.adapter.controlGoal(goalInput({ kind: "pause" }))),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure")
      expect(result.failure.message).toBe("Claude cannot pause a goal.");
  });

  test("returns a refused goal input once, with no unhandled rejection", async () => {
    const { harness } = await goalHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.setSendUserMessage(() =>
      Effect.fail(new HostOperationError({ operation: "native", message: "Native input refused" })),
    );
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled += 1;
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const result = await Effect.runPromise(
        Effect.result(
          harness.adapter.controlGoal(goalInput({ kind: "set", objective: OBJECTIVE })),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure")
        expect(result.failure.message).toContain("Native input refused");
      expect(unhandled).toBe(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("reports a goal that Claude refused as a rejected message, so it can be sent again", async () => {
    const { harness, reply, observe, accept } = await goalHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    harness.setSendUserMessage(() => {
      setTimeout(() => {
        reply(OBJECTIVE, "Goals are not available in this session.");
        observe({ type: "result", subtype: "success" });
      }, 0);
      return accept("goal-1", `/goal ${OBJECTIVE}`);
    });
    const result = await Effect.runPromise(
      Effect.result(harness.adapter.controlGoal(goalInput({ kind: "set", objective: OBJECTIVE }))),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toBeInstanceOf(AgentSessionMessageRejectedError);
      expect(result.failure.message).toBe("Goals are not available in this session.");
    }
  });

  test("restores the goal of a resumed session as waiting for a message", async () => {
    const { harness, snapshotGoal } = await goalHarness([
      { type: "user", uuid: "u0", parentUuid: null, message: { content: "Hi" } },
      { ...setRecord, parentUuid: "u0" },
    ]);
    await Effect.runPromise(
      harness.adapter.resumeSession({
        ...startInput,
        resumeMode: "reattach",
        externalSessionId: "session-1",
      }),
    );
    expect(await snapshotGoal()).toEqual({ objective: OBJECTIVE, status: "waiting_for_message" });
  });

  test("clears the goal with /goal clear and removes it at the command reply", async () => {
    const { harness, sent, reply, accept, snapshotGoal } = await goalHarness([setRecord]);
    await Effect.runPromise(
      harness.adapter.resumeSession({
        ...startInput,
        resumeMode: "reattach",
        externalSessionId: "session-1",
      }),
    );
    expect(await snapshotGoal()).toMatchObject({ objective: OBJECTIVE });
    harness.setSendUserMessage((input) => {
      sent.push(input);
      setTimeout(() => reply("clear", `Goal cleared: ${OBJECTIVE}`), 0);
      return accept("clear-1", "/goal clear");
    });
    await expect(
      Effect.runPromise(harness.adapter.controlGoal(goalInput({ kind: "clear" }))),
    ).resolves.toEqual({ type: "command_accepted", commandName: "goal" });
    expect(sent).toMatchObject([
      {
        delivery: "new_turn",
        parts: [
          { kind: "slash_command", command: { trigger: "goal" } },
          { kind: "text", text: " clear" },
        ],
      },
    ]);
    expect(await snapshotGoal()).toBeUndefined();
  });

  test("replaces a goal during its running turn with priority now", async () => {
    const { harness, goalSession, sent, reply, observe, accept } = await goalHarness([setRecord]);
    await Effect.runPromise(
      harness.adapter.resumeSession({
        ...startInput,
        resumeMode: "reattach",
        externalSessionId: "session-1",
      }),
    );
    goalSession.foregroundTurnActive = true;
    harness.setSendUserMessage((input) => {
      sent.push(input);
      setTimeout(() => {
        reply("Ship the release", "Goal set: Ship the release");
        observe({ type: "assistant", parent_tool_use_id: null, message: { content: [] } });
      }, 0);
      return accept("goal-2", "/goal Ship the release");
    });
    await Effect.runPromise(
      harness.adapter.controlGoal(goalInput({ kind: "set", objective: "Ship the release" })),
    );

    expect(sent).toMatchObject([
      {
        delivery: "steer",
        parts: [
          { kind: "slash_command", command: { trigger: "goal" } },
          { kind: "text", text: " Ship the release" },
        ],
      },
    ]);
  });

  test("reads the goal of a retained session before the resume call", async () => {
    const { harness, goalSession, snapshotGoal } = await goalHarness([setRecord]);
    let goalAtCall: unknown;
    harness.setResumeSession(() =>
      Effect.sync(() => {
        goalAtCall = goalSession.goalTracking?.goal;
        return summary;
      }),
    );
    await Effect.runPromise(
      harness.adapter.resumeSession({
        ...startInput,
        resumeMode: "reattach",
        externalSessionId: "session-1",
      }),
    );
    expect(goalAtCall).toEqual({ objective: OBJECTIVE });
    expect(await snapshotGoal()).toEqual({ objective: OBJECTIVE, status: "waiting_for_message" });
  });

  test("keeps a goal waiting while its /goal clear turn runs", async () => {
    const { harness, goalSession, reply, accept } = await goalHarness([setRecord]);
    await Effect.runPromise(
      harness.adapter.resumeSession({
        ...startInput,
        resumeMode: "reattach",
        externalSessionId: "session-1",
      }),
    );
    harness.setSendUserMessage(() => {
      harness.eventHub.emit(goalSession, {
        type: "session_status",
        externalSessionId: goalSession.externalSessionId,
        timestamp: "2026-11-07T10:00:00.500Z",
        status: { type: "busy", message: null },
      });
      setTimeout(() => reply("clear", `Goal cleared: ${OBJECTIVE}`), 0);
      return accept("clear-1", "/goal clear");
    });
    harness.changes.splice(0);
    await Effect.runPromise(harness.adapter.controlGoal(goalInput({ kind: "clear" })));

    const goalSnapshots = harness.changes.flatMap((change) =>
      change.type === "session_upsert" && change.snapshot.goal ? [change.snapshot] : [],
    );
    expect(goalSnapshots.some((snapshot) => snapshot.activity !== "idle")).toBe(true);
    expect(goalSnapshots.map((snapshot) => snapshot.goal?.status)).not.toContain("active");
  });

  test("removes an ended goal without a native command", async () => {
    const { harness, goalSession, snapshotGoal, observe, transcript } = await goalHarness([
      setRecord,
    ]);
    await Effect.runPromise(
      harness.adapter.resumeSession({
        ...startInput,
        resumeMode: "reattach",
        externalSessionId: "session-1",
      }),
    );
    await appendFile(
      transcript,
      `${JSON.stringify({ ...setRecord, uuid: "g2", parentUuid: "g1", attachment: { type: "goal_status", met: true, condition: OBJECTIVE } })}\n`,
    );
    observe({ type: "result", subtype: "success" });
    await goalSession.goalTracking?.reads;
    expect(await snapshotGoal()).toEqual({ objective: OBJECTIVE, status: "complete" });
    harness.setSendUserMessage(() => Effect.die("Claude needs no command for an ended goal."));
    await Effect.runPromise(harness.adapter.controlGoal(goalInput({ kind: "clear" })));
    expect(await snapshotGoal()).toBeUndefined();
  });
});

describe("Claude host live-session adapter denied calls", () => {
  const denial = { source: "auto_mode" as const, reason: "[Force Push]" };
  const deniedActions = async (harness: Awaited<ReturnType<typeof createHarness>>) => {
    const result = await Effect.runPromise(harness.adapter.readSnapshot(sessionRef));
    return result.type === "live" ? result.session.deniedActions : undefined;
  };
  const denyCall = async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));
    session.toolDenialsByCallId.set("tool-1", {
      denial,
      allow: {
        consent:
          claudeDeniedActionConsent({ toolName: "Bash", input: { command: "git push -f" } }) ?? "",
      },
    });
    harness.eventHub.emit(session, {
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-11-21T10:00:00.000Z",
      part: {
        kind: "tool",
        messageId: "message-1",
        partId: "tool-1",
        callId: "tool-1",
        tool: "Bash",
        toolType: "bash",
        status: "error",
        error: "Denied.",
        denial,
      },
    });
    // Loading the context flushes the queued events.
    harness.setLoadSessionContextUsage(() => Effect.succeed(null));
    await Effect.runPromise(harness.adapter.loadContext({ ...sessionRef }));
    return harness;
  };

  afterEach(() => session.toolDenialsByCallId.clear());

  test("sends the hidden consent and marks the call allowed", async () => {
    const harness = await denyCall();
    expect(await deniedActions(harness)).toEqual([{ callId: "tool-1", state: "available" }]);
    const sent: unknown[] = [];
    let stateWhileSending: unknown;
    harness.setSendUserMessage((input, _runtimeId, options) =>
      Effect.promise(async () => {
        sent.push({ parts: input.parts, delivery: input.delivery, hidden: options?.hidden });
        stateWhileSending = await deniedActions(harness);
        return {
          type: "user_message" as const,
          externalSessionId: "session-1",
          timestamp: "2026-11-21T10:00:01.000Z",
          messageId: "consent-1",
          message: "",
          parts: [],
          state: "read" as const,
        };
      }),
    );
    harness.changes.splice(0);

    await Effect.runPromise(
      harness.adapter.allowDeniedAction!({ ...sessionRef, callId: "tool-1" }),
    );

    expect(sent).toEqual([
      {
        parts: [
          {
            kind: "text",
            text: expect.stringContaining(
              'Permission granted for this exact command only, as one whole string: "git push -f".',
            ),
          },
        ],
        delivery: "new_turn",
        hidden: true,
      },
    ]);
    expect(stateWhileSending).toEqual([{ callId: "tool-1", state: "sending" }]);
    expect(await deniedActions(harness)).toEqual([{ callId: "tool-1", state: "allowed" }]);
    expect(hasTranscriptEvent("user_message")(harness.changes)).toBe(false);
    const again = await Effect.runPromise(
      Effect.result(harness.adapter.allowDeniedAction!({ ...sessionRef, callId: "tool-1" })),
    );
    expect(again._tag === "Failure" ? again.failure.message : "").toContain("already allowed");
    expect(sent).toHaveLength(1);
  });

  test("keeps Allow with the failure when the consent fails", async () => {
    const harness = await denyCall();
    harness.setSendUserMessage(() =>
      Effect.fail(
        new HostOperationError({ operation: "test.consent", message: "The CLI stopped." }),
      ),
    );

    const result = await Effect.runPromise(
      Effect.result(harness.adapter.allowDeniedAction!({ ...sessionRef, callId: "tool-1" })),
    );

    expect(result._tag === "Failure" ? result.failure.message : "").toContain("The CLI stopped.");
    expect(await deniedActions(harness)).toEqual([
      {
        callId: "tool-1",
        state: "available",
        failure: expect.stringContaining("The CLI stopped."),
      },
    ]);
  });

  test("refuses a call without an Allow action", async () => {
    const harness = await createHarness();
    await Effect.runPromise(harness.adapter.startSession(startInput));

    const result = await Effect.runPromise(
      Effect.result(harness.adapter.allowDeniedAction!({ ...sessionRef, callId: "tool-9" })),
    );

    expect(result._tag === "Failure" ? result.failure.message : "").toContain(
      "has no Allow action",
    );
  });
});
