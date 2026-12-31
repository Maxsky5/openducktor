import { afterEach, beforeEach, expect } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { Effect, Deferred } from "effect";
import {
  type AcceptedAgentUserMessage,
  type AgentSessionControlSendInput,
  type AgentSessionHistoryMessage,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type AgentSessionTranscriptEvent,
  type AgentTranscriptModelSelection,
  type SubagentStartInput,
  type WorkspaceSession,
  agentSessionLiveEnvelopeSchema,
} from "@openducktor/contracts";
import { createSqliteAgentSessionTurnStore } from "../../../adapters/sqlite/sqlite-agent-session-turn-store";
import { createSqliteSideChatStore } from "../../../adapters/sqlite/sqlite-side-chat-store";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../../adapters/sqlite/sqlite-workspace-session-store";
import { agentSessionMessageFingerprint } from "../../../domain/agent-session-message-fingerprint";
import {
  HostValidationError,
  type HostError,
  toHostOperationError,
} from "../../../effect/host-errors";
import { AgentSessionAcceptanceUnknownError } from "../../../ports/agent-session-send-error";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { withRunner } from "../../../ports/runner-registry-port";
import { createTestRunnerConnection, runOnTestRunner } from "../../../test-support/test-runner";
import {
  workspaceSessionCatalog,
  workspaceSessionOwnership,
} from "../../../test-support/workspace-session-ownership";
import type { SubagentCaller } from "../../mcp/odt-mcp-bridge-subagent-tools";
import { createSubagentCoordinator } from "../subagent-coordinator";
import type { SubagentWork } from "../subagent-work";

type Dependencies = Parameters<typeof createSubagentCoordinator>[0];
export const timestamp = "2026-03-01T00:00:00Z";
const run = runOnTestRunner;
export const transcript = (event: AgentSessionTranscriptEvent): AgentSessionLiveEnvelope => ({
  type: "transcript_event",
  event,
});
export const runtimeModel = {
  runtimeKind: "claude",
  providerId: "claude",
  modelId: "opus",
  runtimeProfileId: "team",
} as const;
export const request = {
  clientRequestId: "once",
  title: "Review",
  prompt: "  /goal check @file and $skills  ",
  model: { ...runtimeModel, effort: null },
} satisfies SubagentStartInput;

export function recoverWithTurnReads(deps: Dependencies) {
  const turnReads: string[] = [];
  const recovered = createSubagentCoordinator({
    ...deps,
    turns: {
      ...deps.turns,
      listTurns: (ref) =>
        Effect.suspend(() => {
          turnReads.push(ref.externalSessionId);
          return deps.turns.listTurns(ref);
        }),
    },
  });
  const expectTurnReads = (...sessions: AgentSessionLiveRef[]) =>
    expect(turnReads.sort()).toEqual(
      sessions.map(({ externalSessionId }) => externalSessionId).sort(),
    );
  return { recovered, expectTurnReads };
}

/** Each suite owns its SQLite connections, including in the shared Bun test worker. */
export function setupSubagentTests() {
  let db: SqliteTaskStoreTestHarness;
  beforeEach(async () => {
    db = await createSqliteTaskStoreHarness({ repoPath: "/repo" });
  });
  afterEach(async () => {
    await db.cleanup();
  });

  return () => fixture(db);
}

async function fixture(db: SqliteTaskStoreTestHarness) {
  const { workspaceId, repoPath } = db;
  const runnerId = TEST_RUNNER_ID;
  const scope = { workspaceId, runnerId };
  const parent: AgentSessionLiveRef = {
    ...scope,
    runtimeKind: "codex",
    runtimeProfileId: "codex",
    externalSessionId: "parent",
    workingDirectory: repoPath,
  };
  const record: WorkspaceSession = {
    runnerId,
    id: "parent",
    runtimeKind: "codex",
    externalSessionId: "parent",
    roleSnapshot: { id: "reviewer", name: "Parent", systemPrompt: "private instructions" },
    executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
    selectedModel: null,
    targetBranch: null,
    manualTitle: "Parent",
    generatedTitle: null,
    archivedAt: null,
    createdAt: 0,
    updatedAt: 0,
  };
  const owners = createSqliteWorkspaceSessionStore(db);
  const store = createSqliteSideChatStore(db.contextProvider);
  const turns = createSqliteAgentSessionTurnStore(db);
  await run(
    owners.create({
      workspaceId,
      session: record,
      ownershipScope: workspaceSessionOwnership(db.scope),
    }),
  );
  const caller: SubagentCaller = {
    workspaceId,
    owner: {
      kind: "workspace",
      externalSessionId: "parent",
      runtimeKind: "codex",
      runtimeProfileId: "codex",
      archived: false,
      sessionId: "parent",
      roleSnapshotId: "reviewer",
    },
  };
  const snapshots = new Map<string, AgentSessionLiveSnapshot>();
  const snapshot = (ref: AgentSessionLiveRef) => {
    let state = snapshots.get(ref.externalSessionId);
    if (!state) {
      state = {
        ref,
        title: "Session",
        startedAt: timestamp,
        activity: "idle",
        pendingQuestions: [],
        pendingApprovals: [],
        contextUsage: null,
      };
      snapshots.set(ref.externalSessionId, state);
    }
    return state;
  };
  snapshot(parent);
  const sent: AgentSessionControlSendInput[] = [];
  const notices: AgentSessionControlSendInput[] = [];
  const launches: Parameters<Dependencies["live"]["startSession"]>[0][] = [];
  const replies: Parameters<Dependencies["reply"]>[0][] = [];
  const stopped: string[] = [];
  const cleared: string[] = [];
  const published: AgentSessionLiveEnvelope[] = [];
  const works: SubagentWork[] = [];
  const history = new Map<string, AgentSessionHistoryMessage[]>();
  const background: Effect.Effect<void, HostError>[] = [];
  const flush = async () => {
    while (background.length) await Effect.runPromise(background.shift()!);
  };
  const firstSend = Deferred.makeUnsafe<void>();
  const queued: AgentSessionLiveRef[] = [];
  /** The released sessions, until something reopens them. */
  const released = new Set<string>();
  const read: Dependencies["live"]["read"] = (ref) =>
    released.has(ref.externalSessionId)
      ? Effect.succeed({ type: "missing", ref })
      : Effect.succeed({ type: "live", session: snapshot(ref) });
  const scheduled = new Set<string>();
  const stop: Dependencies["stopNative"] = (ref) =>
    Effect.gen(function* () {
      stopped.push(ref.externalSessionId);
      if (control.stopError)
        return yield* new HostValidationError({ field: "session", message: control.stopError });
      scheduled.delete(ref.externalSessionId);
      if (!control.keepRunning) snapshots.delete(ref.externalSessionId);
    });
  type LaunchControl = {
    targetRunnerId?: string;
    startedDirectory?: string;
    keepRunning?: boolean;
    stopError?: string;
    rpcFirst?: boolean;
    inbox?: "prompt" | "result";
    unknown: boolean;
    noticeUnknown: boolean;
    beforeNotice?: () => void;
    beforeNoticeReceipt?: (input: AgentSessionControlSendInput) => Promise<void>;
    missSteer?: boolean;
    answerFailure?: string;
    beforeAnswer?: Effect.Effect<void>;
    paused: boolean;
    revoke?: () => void;
    beforeRelease?: Effect.Effect<void, HostError>;
    afterRelease?: () => void;
    beforeSend?: Effect.Effect<void, HostError>;
    beforeStart: Effect.Effect<void, HostError>;
    ownerGate: Effect.Effect<void>;
  };
  const control: LaunchControl = {
    unknown: false,
    noticeUnknown: false,
    paused: false,
    beforeStart: Effect.void,
    ownerGate: Effect.void,
  };
  const receiptOf = (input: AgentSessionControlSendInput): AcceptedAgentUserMessage => ({
    type: "user_message",
    state: "read",
    messageId: "native-" + input.submissionId,
    message: input.parts[0]!.kind === "text" ? input.parts[0]!.text : "",
    timestamp,
    parts: [],
    submissionId: input.submissionId,
    externalSessionId: input.externalSessionId,
  });
  const accept = (input: AgentSessionControlSendInput, model?: AgentTranscriptModelSelection) =>
    Effect.gen(function* () {
      const receipt = receiptOf(input);
      const { message, messageId } = receipt;
      yield* turns.recordTurnStart({
        ...input,
        model,
        userMessageId: messageId,
        startedAt: timestamp,
        userMessageHash: agentSessionMessageFingerprint(message),
      });
      history.set(input.externalSessionId, [
        ...(history.get(input.externalSessionId) ?? []),
        {
          messageId,
          role: "user",
          timestamp,
          text: message,
          state: "read",
          displayParts: [],
          parts: [],
        },
      ]);
      return { ...receipt, model };
    });
  const acknowledge = (input: AgentSessionControlSendInput, kind: "prompt" | "result") =>
    Effect.gen(function* () {
      if (control.inbox === kind) return { ...receiptOf(input), state: "queued" as const };
      if (control.rpcFirst) return receiptOf(input);
      const receipt = yield* accept(input);
      server.observe([transcript({ ...receipt, sessionRef: input })]);
      return receipt;
    });
  const deps: Dependencies = {
    store,
    owners,
    tasks: db.store,
    turns,
    onRunner: (id, work) =>
      id === (control.targetRunnerId ?? runnerId)
        ? withRunner(createTestRunnerConnection(id), work)
        : Effect.die(new Error("Unexpected subagent runner.")),
    awaitJournal: () => Effect.void,
    persist: (write) => {
      background.push(write);
    },
    newId: randomUUID,
    now: () => timestamp,
    digest: (bytes) => createHash("sha256").update(bytes).digest("hex"),
    runBackground: (effect) => {
      background.push(effect);
    },
    publish: (event) => published.push(agentSessionLiveEnvelopeSchema.parse(event)),
    observeWork: (work) => works.push(work),
    discover: () => Effect.succeed({ models: [], remaining: 0 }),
    requireEffort: () => Effect.void,
    readHistory: (ref) => Effect.succeed(history.get(ref.externalSessionId) ?? []),
    admission: { admit: (_, action) => action },
    worktreeReads: { runWorktreeRead: (_, action) => action },
    policyFor: () => ({
      run: (_ref, _operation, work) => control.ownerGate.pipe(Effect.andThen(work)),
    }),
    hasPendingHandoff: () => false,
    resolveOwner: (chat) =>
      Effect.gen(function* () {
        if (chat.kind !== "workspace_session")
          return yield* new HostValidationError({ field: "chat", message: "Wrong owner." });
        const saved = yield* owners
          .get(chat)
          .pipe(Effect.mapError((cause) => toHostOperationError(cause, "test")));
        return {
          scope: { kind: "repository", workspaceId },
          links: saved.handoff?.links ?? [],
          record: saved,
          requireWritable: Effect.void,
          prepareSend: Effect.die("Parent context requested"),
          active: {
            runtimeKind: saved.runtimeKind,
            runtimeProfileId: saved.runtimeProfileId,
            externalSessionId: saved.externalSessionId!,
            workingDirectory: saved.executionTarget.workingDirectory,
          },
        };
      }),
    settings: {
      getWorkspaceCatalog: () => {
        const catalog = workspaceSessionCatalog(db.scope);
        if (control.targetRunnerId)
          catalog.openWorkspaces[0]!.checkouts[0]!.runnerId = control.targetRunnerId;
        return Effect.succeed(catalog);
      },
    },
    checkoutReads: {
      readCommonDirectories: () => Effect.succeed({ current: repoPath, peers: [] }),
    },
    live: {
      read,
      hasScheduledAutoResume: (ref: AgentSessionLiveRef) =>
        Effect.succeed(scheduled.has(ref.externalSessionId)),
      startSession: (input) =>
        control.beforeStart.pipe(
          Effect.andThen(() =>
            Effect.sync(() => {
              launches.push(input);
              const ref = {
                workspaceId,
                runnerId: input.runnerId,
                workingDirectory: control.startedDirectory ?? input.workingDirectory!,
                runtimeKind: input.runtimeKind,
                runtimeProfileId: input.runtimeProfileId,
                externalSessionId: input.delegation!.subagentId + "-native",
              };
              snapshot(ref);
              return {
                ...ref,
                startedAt: timestamp,
                status: "idle",
                delegation: {
                  rolePolicy: { tools: [], readOnly: true },
                  native: [{ kind: "claude", policy: {} }],
                  mcpTools: [],
                },
              };
            }),
          ),
        ),
    },
    runtime: {
      read,
      stopSession: stop,
      holdWorkflowLaunch: () => Effect.die("Unexpected hold"),
      reportLaunchFailure: () => Effect.succeed(null),
      sendUserMessage: (input, options) =>
        Effect.gen(function* () {
          const row = yield* store
            .findBySession(input)
            .pipe(Effect.mapError((cause) => toHostOperationError(cause, "test")));
          expect(row?.delegation?.firstRunId).toBe(input.submissionId);
          if (control.beforeSend) yield* control.beforeSend;
          yield* Effect.try({
            try: () => options?.assertCurrent?.(),
            catch: (cause) => toHostOperationError(cause, "test.send"),
          });
          options?.onSent?.();
          sent.push(input);
          yield* Deferred.succeed(firstSend, undefined);
          if (control.unknown)
            return yield* new AgentSessionAcceptanceUnknownError({
              message: "Lost prompt receipt.",
              messageId: "missing",
              cause: null,
            });
          return yield* acknowledge(input, "prompt");
        }),
    },
    messages: {
      listQueues: () =>
        queued.map((target) => ({
          target: { ...target, sessionScope: { kind: "repository", workspaceId } },
          revision: 1,
          pause: null,
          entries: [
            {
              submissionId: "queued",
              queuedAt: timestamp,
              state: "queued",
              parts: [],
              model: null,
            },
          ],
        })),
      noticePaused: () => control.paused,
      releaseQueue: () => {},
      cancelQueue: (ref) =>
        Effect.sync(() => {
          cleared.push(ref.externalSessionId);
        }),
      canSteerNotice: (ref) => Effect.succeed(ref.runtimeKind === "codex"),
      sendNotice: (input, options) =>
        Effect.gen(function* () {
          control.beforeNotice?.();
          if (input.delivery === "steer" && control.missSteer) {
            snapshot(input).activity = "idle";
            upsert(input);
            return {
              kind: "busy",
              error: new HostValidationError({ field: "send", message: "Turn ended." }),
            } as const;
          }
          const validation = yield* Effect.result(
            Effect.try({
              try: () => options.assertCurrent?.(),
              catch: (cause) => toHostOperationError(cause, "test.notice"),
            }),
          );
          if (validation._tag === "Failure")
            return { kind: "refused", error: validation.failure } as const;
          options.onSent?.();
          notices.push(input);
          if (control.noticeUnknown)
            return {
              kind: "unknown",
              error: new HostValidationError({ field: "send", message: "Lost result receipt." }),
            } as const;
          const acceptedMessage = yield* acknowledge(input, "result").pipe(Effect.orDie);
          const beforeReceipt = control.beforeNoticeReceipt;
          if (beforeReceipt) yield* Effect.promise(() => beforeReceipt(input));
          return { kind: "accepted", acceptedMessage } as const;
        }),
    },
    reply: (input) =>
      Effect.gen(function* () {
        if (control.beforeAnswer) yield* control.beforeAnswer;
        if (control.answerFailure)
          return yield* new HostValidationError({
            field: "answers",
            message: control.answerFailure,
          });
        replies.push(input);
      }),
    stopNative: stop,
    log: (message) => Effect.die(message),
    runSessionOperation: (_, work) =>
      Effect.gen(function* () {
        if (control.beforeRelease) yield* control.beforeRelease;
        yield* work;
        control.afterRelease?.();
      }),
    releaseSession: (ref) => Effect.sync(() => released.add(ref.externalSessionId)),
    reattachSession: (ref) => Effect.sync(() => released.delete(ref.externalSessionId)),
    revokeStaleWorkStarts: () => Effect.sync(() => control.revoke?.()),
  };
  const host = createSubagentCoordinator(deps);
  let server = host;
  /** Kills the server and starts a new one on the same database. Unfinished work is lost. */
  const restart = () => {
    background.length = 0;
    server = createSubagentCoordinator(deps);
    return server;
  };
  const start = (input: SubagentStartInput = request, from = caller) =>
    run(server.tools.odt_start_subagent(from, input));
  const get = (subagentId: string, from = caller) =>
    run(server.tools.odt_get_subagent(from, { subagentId }));
  const child = (id: string) => snapshot({ ...parent, externalSessionId: id + "-native" }).ref;
  const childCaller = (id: string): SubagentCaller => ({
    workspaceId,
    owner: {
      kind: "workspace",
      externalSessionId: id + "-native",
      sessionId: id,
      archived: false,
      roleSnapshotId: null,
      runtimeKind: child(id).runtimeKind,
      runtimeProfileId: child(id).runtimeProfileId!,
      delegated: true,
    },
  });
  const upsert = (ref: AgentSessionLiveRef) =>
    server.observe([{ type: "session_upsert", session: snapshot(ref) }]);
  const end = async (
    ref: AgentSessionLiveRef,
    text: string,
    reportedModelId?: string,
    completedAt = timestamp,
    outcome: "completed" | "interrupted" | "failed" = "completed",
  ) => {
    const base = {
      sessionRef: ref,
      timestamp: completedAt,
      externalSessionId: ref.externalSessionId,
    };
    const messageId = randomUUID();
    const seen = history.get(ref.externalSessionId)!;
    const userMessageId = seen.at(-1)!.messageId;
    await run(
      turns.recordTurnEnd(
        { ...ref, userMessageId },
        { completedAt, outcome, finalMessageId: outcome === "completed" ? messageId : undefined },
      ),
    );
    const metadata = { model: runtimeModel, reportedModelId };
    seen.push({
      role: "assistant",
      messageId,
      text,
      timestamp: completedAt,
      parts: [],
      ...metadata,
    });
    server.observe([
      transcript({ ...base, type: "assistant_message", messageId, message: text, ...metadata }),
      transcript({ ...base, type: "session_idle", turnOutcome: outcome }),
    ]);
  };
  /** Starts a run that the host must admit, then runs its background work. */
  const startAndFlush = async (...args: Parameters<typeof start>) => {
    const reply = await start(...args);
    if (reply.returned !== "started") throw new Error("Missing admission");
    await flush();
    return reply;
  };
  return {
    db,
    deps,
    owners,
    turns,
    parent,
    scope,
    caller,
    childCaller,
    child,
    host,
    restart,
    get,
    start,
    startAndFlush,
    upsert,
    end,
    flush,
    firstSend,
    control,
    snapshot,
    sent,
    notices,
    replies,
    launches,
    history,
    scheduled,
    queued,
    released,
    stopped,
    cleared,
    published,
    works,
    accept,
  };
}
