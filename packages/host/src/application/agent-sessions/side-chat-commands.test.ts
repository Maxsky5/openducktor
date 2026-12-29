import { UncommittedReceiptError } from "./agent-message-send-outcome";
import { agentSessionMessageFingerprint } from "../../domain/agent-session-message-fingerprint";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  type AgentSessionHistoryMessage,
  type AgentMessageQueueSnapshot,
  type AgentMessageSubmitInput,
  type AgentSessionControlSendInput,
  type SideChat,
  type WorkspaceSession,
  GOAL_SLASH_COMMAND,
  sideChatStartResultSchema,
  hostInvokeFailureSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { GOAL_COMMAND_ACCEPTED } from "@openducktor/core";
import { allowAllGoalCommands } from "../../test-support/service-test-doubles";
import type { AgentSessionOperationPolicy } from "./agent-session-operation-policy";
import { createSessionGoalCommands } from "./session-goal-commands";
import { createSessionOperationOwner } from "./session-operation-owner";
import { createSessionCommandReadiness } from "./session-command-readiness";
import { commandPreparationFixture } from "./test-support/command-preparation-fixture";
import type { SideChatForkSource } from "../../ports/agent-session-live-adapter-port";
import { AgentSessionAcceptanceUnknownError } from "../../ports/agent-session-send-error";
import {
  createSqliteTaskStoreHarness,
  insertRawTask,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../adapters/sqlite/sqlite-workspace-session-store";
import { createSqliteSideChatStore } from "../../adapters/sqlite/sqlite-side-chat-store";
import { createSqliteRuntimeHandoffStore } from "../../adapters/sqlite/sqlite-runtime-handoffs";
import { nativeHandoffAdmission } from "../../composition/node/server/native-handoff-admission";
import { digestHandoffPrefix } from "../../composition/node/shared/handoff-prefix-digest";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import { passthroughSessionMcpService } from "../../test-support/agent-asset-test-doubles";
import {
  createModelNamingService,
  disabledNamingService,
} from "../../test-support/naming-test-doubles";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { projectSavedHandoffHistory, prepareRuntimeHandoffSource } from "./runtime-handoff-history";
import { createRuntimeHistoryInput } from "../runtimes/session-runtime-policy";
import { createAgentRuntimeQueryService } from "../runtimes/agent-runtime-query-service";
import { unexpectedRuntimeQueries } from "../../test-support/runtime-query-test-doubles";
import {
  createSideChatCommands,
  type SideChatCommands,
  type SideChatCommandDependencies,
} from "./side-chat-commands";
import { runOnTestRunner, serviceOnTestRunner } from "../../test-support/test-runner";

const timestamp = "2026-01-01T00:00:00.000Z";
const user = (messageId: string, text: string): AgentSessionHistoryMessage => ({
  role: "user",
  messageId,
  timestamp,
  text,
  displayParts: [],
  parts: [],
  state: "read",
});
const question = {
  submissionId: "question",
  parts: [{ kind: "text" as const, text: "What did you see?" }],
};
let db: SqliteTaskStoreTestHarness;
beforeEach(async () => {
  db = await createSqliteTaskStoreHarness();
});
afterEach(async () => {
  await db.cleanup();
});

const setup = async (
  mode: "normal" | "refused" | "queued" | "fork" | "fork-failure" | "receipt-failure" = "normal",
  namingDeps?: Pick<SideChatCommandDependencies, "naming" | "runBackground" | "report">,
  runtimeKind: "antigravity" | "codex" = "antigravity",
) => {
  const { workspaceId, repoPath } = db;
  const runnerId = TEST_RUNNER_ID;
  const parent = { ...db.scope, kind: "workspace_session" as const, sessionId: "parent" };
  const expectedActive = {
    workingDirectory: repoPath,
    runtimeKind,
    runtimeProfileId: runtimeKind,
    externalSessionId: "parent-native",
  };
  const model = {
    runtimeKind: expectedActive.runtimeKind,
    providerId: "gemini",
    modelId: "gemini",
    variant: "high",
  };
  const session: WorkspaceSession = {
    id: parent.sessionId,
    runnerId,
    runtimeKind: expectedActive.runtimeKind,
    runtimeProfileId: expectedActive.runtimeProfileId,
    externalSessionId: expectedActive.externalSessionId,
    executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
    roleSnapshot: { id: "reviewer", name: "Reviewer", systemPrompt: "Review only." },
    selectedModel: model,
    generatedTitle: "Parent",
    manualTitle: null,
    targetBranch: null,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
  };
  const owners = createSqliteWorkspaceSessionStore(db);
  await Effect.runPromise(
    owners.create({
      ...db.scope,
      session,
      ownershipScope: { catalogRevision: 0, workspaces: [db.scope] },
    }),
  );
  const events: (SideChat | null)[] = [];
  const store = createSqliteSideChatStore(db.contextProvider, (_scope, _id, chat) =>
    events.push(chat),
  );
  const current = { ...expectedActive, externalSessionId: "child-native" };
  const source: AgentSessionHistoryMessage[] = [
    user("first", "Read the project."),
    {
      role: "assistant",
      messageId: "streaming",
      text: "A café",
      timestamp,
      parts: [],
    },
  ];
  const sent: AgentSessionControlSendInput[] = [];
  const releases: string[] = [];
  const native: AgentSessionHistoryMessage[] = [];
  const queues: AgentMessageQueueSnapshot[] = [];
  const starts: string[] = [];
  const forkRequests: SideChatForkSource[] = [];
  const staged: SideChat[][] = [];
  const send = (input: AgentMessageSubmitInput) =>
    commands.send({ ...input, delivery: "new_turn" }, (prepared) =>
      Effect.sync(() => {
        sent.push(prepared);
        const message = (prepared.handoff?.historyPrefix ?? "") + "What did you see?";
        const messageId = prepared.handoff?.admissionId ?? "direct";
        native.push(user(messageId, message));
        return {
          type: "user_message",
          externalSessionId: current.externalSessionId,
          timestamp,
          messageId,
          message,
          state: "read",
          parts: [{ kind: "text" as const, text: message }],
        };
      }),
    );
  const acknowledgements: unknown[] = [];
  const receipt = createSqliteRuntimeHandoffStore(db.contextProvider);
  const historyReads: string[] = [];
  const histories = new Map([
    [expectedActive.externalSessionId, source],
    ["task-native", source],
    [current.externalSessionId, native],
  ]);
  const historyInput = createRuntimeHistoryInput({
    settingsConfig: { readGlobalConfig: () => Effect.succeed(createDefaultGlobalConfig()) },
    readWorkflowRolePolicy: () => Effect.die("unexpected Codex policy"),
  });
  const queries = createAgentRuntimeQueryService({
    reads: {
      ...unexpectedRuntimeQueries,
      loadSessionHistory: (ref) =>
        Effect.sync(() => {
          historyReads.push(ref.externalSessionId);
          return {
            history: histories.get(ref.externalSessionId)!,
            exposesCompletionState: true,
          };
        }),
    },
    settingsConfig: { readRepoConfig: () => Effect.succeed(repoConfigFixture(db.scope)) },
    taskReader: db.store,
    sessionTurns: { listTurns: () => Effect.succeed([]) },
    projectHandoffHistory: (ref, messages) =>
      projectSavedHandoffHistory(
        messages,
        (candidate) => receipt.prefix({ ...ref, candidate }),
        digestHandoffPrefix,
      ).pipe(Effect.mapError((cause) => toHostOperationError(cause, "test"))),
  });
  const deps: SideChatCommandDependencies = {
    store,
    readVerificationHistory: (ref) => Effect.succeed(histories.get(ref.externalSessionId) ?? []),
    turns: { listTurns: () => Effect.succeed([]) },
    naming: {
      settings: savedRepoSettingsReads(repoConfigFixture(db.scope)),
      service: disabledNamingService,
    },
    settings: {
      getWorkspaceCatalog: () =>
        Effect.succeed({
          catalogRevision: 0,
          openWorkspaces: [
            {
              ...db.scope,
              workspaceName: "Repo",
              abbreviation: null,
              tileColor: null,
              isActive: true,
              checkouts: [
                {
                  runnerId,
                  checkout: {
                    repoPath,
                    hasConfig: true,
                    configuredWorktreeBasePath: null,
                    defaultWorktreeBasePath: null,
                    effectiveWorktreeBasePath: null,
                  },
                },
              ],
            },
          ],
          closedWorkspaces: [],
          incompleteRemovals: [],
        }),
    },
    checkoutReads: {
      readCommonDirectories: () => Effect.succeed({ current: repoPath, peers: [] }),
    },
    report: () => Effect.void,
    runBackground: (work) => Effect.runSync(work),
    ...namingDeps,
    admissionGate: { admit: (_profile, work) => work },
    sessionMcp: passthroughSessionMcpService(),
    delivery: {
      submit: (input) =>
        Effect.gen(function* () {
          staged.push(
            yield* store
              .list(db.scope)
              .pipe(Effect.mapError((c) => toHostOperationError(c, "test"))),
          );
          if (mode === "refused")
            return yield* new HostValidationError({ message: "Refused by child." });
          if (mode === "queued") {
            const queue: AgentMessageQueueSnapshot = {
              target: input,
              revision: 1,
              entries: [{ ...question, queuedAt: timestamp, state: "acceptance_unknown" }],
              pause: null,
            };
            queues.push(queue);
            return { kind: "queued" as const, queue };
          }
          return { kind: "accepted" as const, acceptedMessage: yield* send(input) };
        }),
      listQueues: () => queues,
      recordReceipt: (_target, _accepted, effect) =>
        mode === "receipt-failure"
          ? Effect.fail(new HostValidationError({ message: "Cannot write receipt." }))
          : effect,
      matchingSubmission: () => undefined,
    },
    sideChatFork: (input) => {
      forkRequests.push(input);
      return Effect.succeed(input.active ? null : {});
    },
    tryGuard: () => Effect.succeed(true),
    newId: () => "child",
    withRootLock: (_target, work) => work,
    policyFor: () => ({ run: (_ref, _operation, work) => work }),
    resolveOwner: (chat) =>
      Effect.succeed({
        active:
          chat.kind === "workspace_session" && chat.sessionId === "parent"
            ? expectedActive
            : current,
        links: [],
        scope: { kind: "repository", workspaceId },
        record: session,
        requireWritable: Effect.void,
        prepareSend: Effect.succeed("Review only."),
      }),
    worktreeReads: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
    runtime: {
      read: (ref) =>
        Effect.succeed({
          type: "live",
          session: {
            ref,
            activity:
              mode !== "fork" &&
              mode !== "fork-failure" &&
              ref.externalSessionId === "parent-native"
                ? "running"
                : "idle",
            title: "Parent",
            startedAt: timestamp,
            pendingApprovals: [],
            pendingQuestions: [],
            contextUsage: null,
          },
        }),
      list: () => Effect.succeed([]),
      sendUserMessage: () => Effect.die("unexpected"),
      releaseSession: (ref) =>
        Effect.sync(() => {
          releases.push(ref.externalSessionId);
        }),
      publishOperation: (envelope) =>
        Effect.sync(() => {
          acknowledgements.push(envelope);
        }),
      retainOperation: () => Effect.void,
    },
    readHistory: (ref) => historyInput(ref).pipe(Effect.flatMap(queries.loadSessionHistory)),
    readInheritedHistory: (ref, copy) =>
      historyInput(ref).pipe(Effect.flatMap((input) => queries.loadInheritedHistory(input, copy))),
    queries: { loadRuntimeCatalog: () => Effect.succeed({}) },
    digestPrefix: digestHandoffPrefix,
    admission: nativeHandoffAdmission,
    readDestinationBudget: (_target, model) =>
      Effect.succeed({
        contextWindow:
          model.modelId === "unlisted" ? undefined : model.modelId === "tiny" ? 300 : 64000,
        usedTokens: 0,
      }),
    creation: {
      startSession: (request) =>
        Effect.sync(() => {
          starts.push(request.systemPrompt);
          return { ...current, runnerId, startedAt: timestamp, status: "idle" as const };
        }),
      forkSession: () =>
        mode === "fork"
          ? Effect.succeed({ ...current, runnerId, startedAt: timestamp, status: "idle" as const })
          : Effect.fail(new HostValidationError({ message: "Fork failed." })),
    },
    readWorkflowRolePolicy: () => Effect.die("unexpected"),
    hasPendingHandoff: () => false,
  };
  const commands: SideChatCommands = serviceOnTestRunner(createSideChatCommands(deps));
  const child = { ...parent, sessionId: "child" };
  const target = {
    ...current,
    workspaceId,
    runnerId,
    sessionScope: { kind: "repository" as const, workspaceId },
  };
  return {
    commands,
    acknowledgements,
    historyReads,
    histories,
    deps,
    events,
    queues,
    starts,
    staged,
    source,
    native,
    sent,
    model,
    releases,
    target,
    send,
    child,
    childRuntime: current,
    forkRequests,
    parent,
    start: (draft?: typeof question, sideChatId?: string) =>
      Effect.runPromise(commands.start({ parent, expectedActive, question: draft, sideChatId })),
  };
};

test("a first-turn copy hides the prefix and reuses only the frozen context at handoff", async () => {
  const h = await setup();
  const result = sideChatStartResultSchema.parse(await h.start(question));
  expect(h.staged).toEqual([[]]);
  expect(h.starts).toEqual(["Review only."]);
  expect(h.sent[0]?.handoff?.historyPrefix).toContain('Assistant: "A café"');
  expect(result.sideChat).toMatchObject({
    used: true,
    record: {
      generatedTitle: "What did you see?",
      selectedModel: { variant: "high" },
      roleSnapshot: { id: "reviewer" },
    },
  });
  expect(result.delivery).toMatchObject({
    kind: "accepted",
    acceptedMessage: { message: "What did you see?" },
  });
  h.source.push(user("later", "Parent changes"));
  h.historyReads.length = 0;
  const owner = await Effect.runPromise(h.deps.resolveOwner(h.child));
  const { side, readSegments } = await runOnTestRunner(
    prepareRuntimeHandoffSource({ ...h.deps, sideChats: h.commands }, h.child, owner),
  );
  const segments = await Effect.runPromise(readSegments);
  expect(h.historyReads).toEqual(["child-native"]);
  expect(segments[0]?.messages[0]?.text).toBe("What did you see?");
  expect(side?.inherited?.items.map((i) => i.text)).toEqual(["Read the project.", "A café"]);
  h.native[0]!.text = "Changed";
  await expect(Effect.runPromise(h.commands.inheritance(h.child, [h.target]))).rejects.toThrow(
    "source messages",
  );
});

const setupNaming = async (mode: "normal" | "fork", title: string) => {
  const namingModel = { runtimeKind: "codex", providerId: "openai", modelId: "mini" } as const;
  const { service, requests } = createModelNamingService(() => Effect.succeed({ title }));
  const background: Parameters<SideChatCommandDependencies["runBackground"]>[0][] = [];
  const notices: Parameters<SideChatCommandDependencies["report"]>[] = [];
  const h = await setup(mode, {
    naming: {
      service,
      settings: savedRepoSettingsReads(repoConfigFixture({ ...db.scope, namingModel })),
    },
    runBackground: (work) => background.push(work),
    report: (...args) =>
      Effect.sync(() => {
        notices.push(args);
      }),
  });

  return { h, background, notices, requests, namingModel };
};

test.each(["generated", "failed"])(
  "a side chat uses the workspace naming model once on the visible question (%s)",
  async (outcome) => {
    const title = "Project review findings";
    const { h, background, notices, requests, namingModel } = await setupNaming(
      "normal",
      outcome === "generated" ? title : "",
    );
    const result = await h.start(question);
    expect(result.sideChat).toMatchObject({ record: { generatedTitle: "What did you see?" } });
    await Effect.runPromise(
      h.send({ ...h.target, ...question, submissionId: "next", mode: "default" }),
    );
    expect(background).toHaveLength(1);
    await Effect.runPromise(background[0]!);
    expect(requests).toMatchObject([{ model: namingModel, workspaceId: db.workspaceId }]);
    expect(requests[0]?.prompt).toContain("First message:\nWhat did you see?");
    expect(requests[0]?.prompt).not.toContain("Read the project.");

    const generatedTitle = outcome === "generated" ? title : "What did you see?";
    expect(h.events.at(-1)).toMatchObject({ record: { generatedTitle } });
    expect(await Effect.runPromise(h.commands.list(db.scope))).toMatchObject([
      { record: { generatedTitle } },
    ]);
    if (outcome === "generated") expect(notices).toEqual([]);
    else
      expect(notices).toMatchObject([
        [
          { externalSessionId: "child-native" },
          expect.stringContaining("The naming model returned an empty title."),
          "workspaceSession.naming",
        ],
      ]);
  },
);

test("manual rename needs a used chat but no model, and missing settings keep the name", async () => {
  const h = await setup();
  await h.start();
  const ref = { ...db.scope, id: "child" };
  const rename = h.commands.updateTitle({ ...ref, action: "rename", title: "My review" });
  await expect(Effect.runPromise(rename)).rejects.toThrow("editable");
  await Effect.runPromise(h.send({ ...h.target, ...question, mode: "default" }));
  await Effect.runPromise(rename);
  h.historyReads.length = 0;
  await expect(
    Effect.runPromise(h.commands.updateTitle({ ...ref, action: "regenerate" })),
  ).rejects.toThrow("Select a naming model");
  expect(h.historyReads).toEqual([]);
  expect(await Effect.runPromise(h.deps.store.get(ref))).toMatchObject({
    record: { manualTitle: "My review" },
  });
});

test.each(["normal", "fork"] as const)(
  "regeneration uses the first child question after runtime replay (%s)",
  async (mode) => {
    const title = "Review findings";
    const { h, background, requests } = await setupNaming(mode, title);
    const ref = { ...db.scope, id: "child" };
    await h.start(question);
    await Effect.runPromise(
      h.commands.updateTitle({ ...ref, action: "rename", title: "My notes" }),
    );
    await Effect.runPromise(background[0]!);
    expect(h.events.at(-1)).toMatchObject({
      record: { manualTitle: "My notes", generatedTitle: "What did you see?" },
    });
    h.native[0]!.messageId = "replayed";
    h.native.push(user("later", "Follow-up"));
    if (mode === "fork") {
      h.native.unshift(...h.source);
      h.deps.turns = {
        listTurns: () =>
          Effect.succeed([
            {
              runnerId: TEST_RUNNER_ID,
              userMessageId: "direct",
              userMessageHash: agentSessionMessageFingerprint("What did you see?"),
              startedAt: timestamp,
              runtimeKind: "antigravity",
              externalSessionId: "child-native",
            },
          ]),
      };
    }
    h.historyReads.length = 0;
    await Effect.runPromise(h.commands.updateTitle({ ...ref, action: "regenerate" }));
    expect(h.historyReads).toEqual(["child-native"]);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.prompt).toContain("First message:\nWhat did you see?");
    expect(requests[1]?.prompt).not.toContain("Read the project.");
    expect(requests[1]?.prompt).not.toContain("Follow-up");
    expect(h.events.at(-1)).toMatchObject({ record: { manualTitle: null, generatedTitle: title } });
    expect(h.events.at(-1)).toEqual(await Effect.runPromise(h.deps.store.get(ref)));
  },
);

test("generation errors and missing child history preserve the current name", async () => {
  const { h, requests } = await setupNaming("fork", "");
  await h.start(question);
  const ref = { ...db.scope, id: "child" };
  const regenerate = h.commands.updateTitle({ ...ref, action: "regenerate" });
  await expect(Effect.runPromise(regenerate)).rejects.toThrow("empty title");
  h.native.splice(0, 1, ...h.source);
  await expect(Effect.runPromise(regenerate)).rejects.toThrow("first side chat message");
  expect(requests).toHaveLength(1);
  expect(await Effect.runPromise(h.deps.store.get(ref))).toMatchObject({
    record: { generatedTitle: "What did you see?" },
  });
});

const goalFixture = (h: Awaited<ReturnType<typeof setup>>) => {
  const commands: string[] = [];
  const unexpected = () => Effect.die("Unexpected operation");
  const policy: AgentSessionOperationPolicy = {
    run: (_ref, _op, work) => work,
    runSend: (_ref, work) => work,
    validateRef: unexpected,
    prepareForkSource: unexpected,
    prepareDelivery: unexpected,
    prepareSend: unexpected,
    prepareResume: unexpected,
    prepareModelUpdate: unexpected,
    recordAcceptedMessage: () => Effect.void,
    recordAcceptedGoal: () => Effect.void,
  };
  const owner = createSessionOperationOwner({
    resolveRoot: () => Effect.succeed(h.target),
    policyFor: () => policy,
    publish: h.deps.runtime.publishOperation,
    retain: h.deps.runtime.retainOperation,
  });
  const goals = createSessionGoalCommands({
    goalRules: allowAllGoalCommands,
    sideChats: h.commands,
    owner,
    turnPreparation: commandPreparationFixture,
    checkPending: createSessionCommandReadiness(h.deps.runtime).checkPending,
    policyFor: () => policy,
    runtime: {
      controlGoal: ({ command }) => {
        commands.push(command.kind);
        return Effect.succeed(GOAL_COMMAND_ACCEPTED);
      },
      sendUserMessage: (input) => {
        h.sent.push(input);
        if (input.submissionId === "refused")
          return Effect.fail(new HostValidationError({ message: "Goal refused." }));
        const message = (input.handoff?.historyPrefix ?? "") + "/goal Summarize it";
        return Effect.succeed({
          type: "user_message",
          externalSessionId: input.externalSessionId,
          timestamp,
          messageId: input.handoff?.admissionId ?? "direct",
          message,
          state: "read",
          parts: [{ kind: "text", text: message }],
        });
      },
    },
  });
  const parts = [
    { kind: "slash_command" as const, command: GOAL_SLASH_COMMAND },
    { kind: "text" as const, text: "Summarize it" },
  ];
  const send = (submissionId: string) =>
    Effect.runPromise(
      goals.send(
        { ...h.target, submissionId, parts },
        { kind: "set", objective: "Summarize it" },
        false,
      ),
    );
  return { goals, parts, send, commands };
};

test.each(["normal", "fork"] as const)(
  "a Codex goal needs a first side chat message before it starts work (%s)",
  async (mode) => {
    const h = await setup(mode, undefined, "codex");
    await h.start();
    const { send, commands } = goalFixture(h);
    await expect(send("first")).rejects.toThrow("Send a message before setting a goal");
    expect(commands).toEqual([]);
    expect(h.sent).toEqual([]);
    await Effect.runPromise(h.send({ ...h.target, ...question, mode: "default" }));
    expect(await send("later")).toEqual(GOAL_COMMAND_ACCEPTED);
    expect(commands).toEqual(["set"]);
  },
);

test.each(["normal", "fork"] as const)(
  "a first Antigravity goal keeps the child only after prompt acceptance (%s)",
  async (mode) => {
    const h = await setup(mode);
    await h.start();
    const { goals, parts, send } = goalFixture(h);
    const clear = {
      ...h.target,
      submissionId: "clear",
      parts: [parts[0]!, { kind: "text" as const, text: "clear" }],
    };
    expect(await Effect.runPromise(goals.send(clear, { kind: "clear" }, false))).toEqual(
      GOAL_COMMAND_ACCEPTED,
    );
    expect((await Effect.runPromise(h.commands.list(db.scope)))[0]?.used).toBe(false);
    await expect(send("refused")).rejects.toThrow("Goal refused.");
    expect((await Effect.runPromise(h.commands.list(db.scope)))[0]?.used).toBe(false);
    expect(await send("first")).toMatchObject({
      type: "user_message",
      message: "/goal Summarize it",
    });
    expect(h.sent[1]?.parts).toEqual(parts);
    if (mode === "fork") expect(h.sent[1]?.handoff).toBeUndefined();
    else expect(h.sent[1]?.handoff?.historyPrefix).toContain("A café");
    expect(await send("later")).toEqual(GOAL_COMMAND_ACCEPTED);
    await Effect.runPromise(h.commands.discard({ ...db.scope, id: "child" }));
    expect(await Effect.runPromise(h.commands.list(db.scope))).toMatchObject([
      { used: true, record: { generatedTitle: "Summarize it" } },
    ]);
  },
);

test("a later handoff reads the original copy and each subsequent session once", async () => {
  const h = await setup();
  await h.start(question);
  const owner = await Effect.runPromise(h.deps.resolveOwner(h.child));
  const active = {
    ...owner.active,
    externalSessionId: "later",
    runtimeKind: "claude" as const,
    runtimeProfileId: "claude",
  };
  h.histories.set(active.externalSessionId, [user("later-first", "Keep reviewing.")]);
  h.historyReads.length = 0;
  const { side, readSegments } = await runOnTestRunner(
    prepareRuntimeHandoffSource({ ...h.deps, sideChats: h.commands }, h.child, {
      ...owner,
      links: [
        {
          runnerId: TEST_RUNNER_ID,
          from: owner.active,
          to: active,
          firstMessageId: "later-first",
          partialHistory: true,
        },
      ],
      active,
    }),
  );
  expect(h.historyReads).toEqual(["child-native"]);
  const segments = await Effect.runPromise(readSegments);
  expect(h.historyReads).toEqual(["child-native", "later"]);
  expect(segments).toMatchObject([
    { messages: [{ text: "What did you see?" }], knownOmissions: false },
    { messages: [{ text: "Keep reviewing." }], knownOmissions: true },
  ]);
  expect(side?.inherited?.items.map((item) => item.text)).toEqual(["Read the project.", "A café"]);
});

test("an empty chat keeps a UTF-8 cutoff while the parent streams", async () => {
  const h = await setup();
  const result = await h.start();
  expect(result.delivery).toBeNull();
  h.source[1]!.text += " on a later street";
  expect(
    (await Effect.runPromise(h.commands.inheritance(h.child, [h.target])))?.inherited?.items.at(-1)
      ?.text,
  ).toBe("A café");
  h.source[0]!.text = "Changed";
  await expect(
    Effect.runPromise(h.send({ ...h.target, ...question, mode: "default" })),
  ).rejects.toThrow("source messages");
  expect(h.sent).toHaveLength(0);
  await Effect.runPromise(h.commands.discard({ ...db.scope, id: "child" }));
  expect(h.releases).toEqual(["child-native"]);
  expect(await Effect.runPromise(h.commands.list(db.scope))).toEqual([]);
});

test("a refused question removes the staged child and never publishes it", async () => {
  const h = await setup("refused");
  await expect(h.start(question)).rejects.toThrow("Refused by child");
  expect(h.releases).toEqual(["child-native"]);
  expect(h.events).toEqual([]);
  expect(await Effect.runPromise(h.commands.list(db.scope))).toEqual([]);
});

test("a queued question blocks a duplicate start and discard until the queue settles", async () => {
  const h = await setup("queued");
  const result = await h.start(question);
  expect(result.sideChat.used).toBe(false);
  await expect(h.start(question, crypto.randomUUID())).rejects.toThrow(
    "pending side chat delivery",
  );
  await expect(Effect.runPromise(h.commands.discard({ ...db.scope, id: "child" }))).rejects.toThrow(
    "outstanding",
  );
  h.queues.length = 0;
  await Effect.runPromise(h.commands.discard({ ...db.scope, id: "child" }));
  expect(h.events.at(-1)).toBeNull();
});

test("a failed native fork never starts a copy", async () => {
  const h = await setup("fork-failure");
  await expect(h.start()).rejects.toThrow("Fork failed");
  expect(h.starts).toEqual([]);
  expect(h.releases).toEqual([]);
});

test("a side chat in the wrong checkout is released before it can receive context", async () => {
  const h = await setup();
  h.childRuntime.workingDirectory = "/other";
  await expect(h.start(question)).rejects.toThrow("selected checkout");
  expect(h.releases).toEqual(["child-native"]);
  expect(h.sent).toHaveLength(0);
  expect(h.events).toHaveLength(0);
});

test("a side chat starts on a model with an unknown context window", async () => {
  const h = await setup();
  h.model.modelId = "unlisted";
  await h.start();
  expect(h.releases).toEqual([]);
});

test("an empty start releases a child that cannot fit the context", async () => {
  const h = await setup();
  h.model.modelId = "tiny";
  await expect(h.start()).rejects.toThrow("Earlier messages do not fit");
  expect(h.releases).toEqual(["child-native"]);
  expect(h.events).toEqual([]);
});

test("the first send checks the current model after an empty start", async () => {
  const h = await setup();
  await h.start();
  h.model.modelId = "tiny";
  await expect(
    Effect.runPromise(h.send({ ...h.target, ...question, mode: "default" })),
  ).rejects.toThrow("Earlier messages do not fit");
  expect(h.sent).toHaveLength(0);
  expect((await Effect.runPromise(h.commands.list(db.scope)))[0]?.used).toBe(false);
  h.model.modelId = "gemini";
  await Effect.runPromise(h.send({ ...h.target, ...question, mode: "default" }));
  expect(h.sent[0]?.handoff?.historyPrefix).toContain("Read the project.");
});

test("a failed side chat receipt returns the visible acceptance with a valid session reference", async () => {
  const h = await setup("receipt-failure");
  await h.start();
  const error = await Effect.runPromise(
    Effect.flip(h.send({ ...h.target, ...question, mode: "default" })),
  );
  expect(error).toBeInstanceOf(UncommittedReceiptError);
  if (!(error instanceof UncommittedReceiptError)) throw error;
  expect(hostInvokeFailureSchema.parse(error.failure)).toMatchObject({
    kind: "agent_session_message_accepted",
    sessionRef: { runnerId: TEST_RUNNER_ID, externalSessionId: "child-native" },
    acceptedMessage: { message: "What did you see?", parts: question.parts },
    stage: "record_message",
  });
});

const startWithUnknownAcceptance = async () => {
  const h = await setup();
  await h.start();
  await Effect.runPromise(
    Effect.flip(
      h.commands.send({ ...h.target, ...question, delivery: "new_turn" }, (prepared) => {
        h.sent.push(prepared);
        return Effect.fail(
          new AgentSessionAcceptanceUnknownError({
            message: "Lost connection",
            messageId: prepared.handoff!.admissionId,
            cause: null,
          }),
        );
      }),
    ),
  );
  const handoff = h.sent[0]!.handoff!;
  return { h, handoff, raw: handoff.historyPrefix + "What did you see?" };
};

test.each(["before queue insertion", "after recovery"])(
  "a late receipt by message ID %s",
  async (phase) => {
    const { h, handoff, raw } = await startWithUnknownAcceptance();
    const recovered = phase === "after recovery";

    const commands = recovered
      ? serviceOnTestRunner(
          createSideChatCommands({
            ...h.deps,
            delivery: {
              ...h.deps.delivery,
              matchingSubmission: (_ref, event) =>
                event.messageId === handoff.admissionId ? { ...h.target, ...question } : undefined,
            },
          }),
        )
      : h.commands;
    // The runner strips a pending transfer, but has no receipt after a server restart.
    const message = recovered ? raw : "What did you see?";
    const confirm = (messageId: string) =>
      Effect.runPromise(
        commands.confirmQueued({
          type: "transcript_event",
          event: {
            type: "user_message",
            sessionRef: h.target,
            externalSessionId: h.target.externalSessionId,
            messageId,
            timestamp,
            message,
            parts: [{ kind: "text", text: message }],
            state: "read",
          },
        }),
      );
    await confirm("unrelated");
    expect((await Effect.runPromise(h.commands.list(db.scope)))[0]?.used).toBe(false);
    expect(await confirm(handoff.admissionId)).toMatchObject({
      event: {
        submissionId: question.submissionId,
        message: "What did you see?",
        parts: question.parts,
      },
    });
    expect(h.acknowledgements).toMatchObject([
      {
        type: "submission_acknowledged",
        acknowledgement: { submissionId: question.submissionId, messageId: handoff.admissionId },
      },
    ]);
    expect((await Effect.runPromise(h.commands.list(db.scope)))[0]).toMatchObject({
      used: true,
      record: { generatedTitle: "What did you see?" },
    });
    h.native.push(user(handoff.admissionId, raw));
    expect(
      (await Effect.runPromise(h.commands.inheritance(h.child, [h.target])))?.inherited?.items.at(
        -1,
      )?.text,
    ).toBe("A café");
  },
);

test.each(["fork point", "stop marker"])(
  "an active copy keeps completed tool output after the previous %s",
  async (boundary) => {
    const h = await setup();
    h.source.splice(
      1,
      0,
      {
        ...h.source[1]!,
        role: "assistant",
        messageId: "done",
        text: "First answer",
        ...(boundary === "fork point"
          ? { forkPoint: { messageId: "done" }, parts: [] }
          : {
              parts: [
                {
                  kind: "step" as const,
                  messageId: "done",
                  partId: "end",
                  phase: "finish" as const,
                  reason: "stop",
                },
              ],
            }),
      },
      {
        role: "assistant",
        messageId: "tool",
        text: "",
        timestamp,
        parts: [
          {
            kind: "tool",
            messageId: "tool",
            partId: "result",
            callId: "check",
            tool: "bash",
            toolType: "bash",
            status: "completed",
            input: { command: "cat color" },
            output: "blue",
          },
        ],
      },
      user("active", "Start another turn"),
      user("steer", "Do this first"),
    );
    await h.start(question);
    expect(h.forkRequests[0]).toMatchObject({
      lastCompleted: boundary === "fork point" ? { messageId: "done" } : undefined,
      completedTurnEndId: "tool",
      acceptedMessageId: "steer",
    });
    const prefix = h.sent[0]?.handoff?.historyPrefix;
    expect(prefix).toContain('Assistant: "First answer"');
    expect(prefix).toContain("Command: cat color");
    expect(prefix).toContain("blue");
    expect(prefix).not.toContain("Start another turn");
    expect(prefix).not.toContain("Do this first");
    expect(prefix).not.toContain("A café");
  },
);

test("queued input stays with the parent and rules out a native fork", async () => {
  const h = await setup();
  h.source.push({
    ...user("queued", "Exclude me"),
    role: "user",
    displayParts: [],
    state: "queued",
  });
  await h.start(question);
  expect(h.forkRequests).toEqual([]);
  expect(h.sent[0]?.handoff?.historyPrefix).not.toContain("Exclude me");
});

test.each(["copy", "fork"])(
  "a task %s uses the exact live parent policy on its runner",
  async (path) => {
    const h = await setup();
    const scope = { ...db.scope, taskId: "task", role: "editor" };
    const first = {
      runtimeKind: "antigravity" as const,
      runtimeProfileId: "antigravity",
      externalSessionId: "task-native",
      workingDirectory: db.repoPath,
    };
    const record = {
      ...first,
      runnerId: TEST_RUNNER_ID,
      role: scope.role,
      startedAt: timestamp,
      selectedModel: h.model,
    };
    insertRawTask({
      databasePath: db.databasePath,
      taskId: scope.taskId,
      agentSessionsJson: JSON.stringify([record]),
    });
    const rolePolicy = { readOnly: true, tools: [] };
    const launch: SideChatCommandDependencies["creation"]["startSession"] = (request) => {
      expect(request).toMatchObject({
        runnerId: TEST_RUNNER_ID,
        rolePolicy,
        sessionScope: { kind: "workflow", ...scope },
      });
      return h.deps.creation.startSession(request);
    };
    const commands = serviceOnTestRunner(
      createSideChatCommands({
        ...h.deps,
        resolveOwner: () =>
          Effect.succeed({
            active: first,
            links: [],
            scope: { kind: "workflow", ...scope },
            record,
            requireWritable: Effect.void,
            prepareSend: Effect.succeed("Read only."),
          }),
        readWorkflowRolePolicy: (session) => {
          expect(session).toMatchObject({ ...scope, externalSessionId: first.externalSessionId });
          return Effect.succeed(rolePolicy);
        },
        sideChatFork: () => Effect.succeed(path === "fork" ? {} : null),
        creation: {
          startSession: path === "copy" ? launch : () => Effect.die("unexpected copy"),
          forkSession: path === "fork" ? launch : () => Effect.die("unexpected fork"),
        },
      }),
    );
    const result = await Effect.runPromise(
      commands.start({ parent: { kind: "task_session", ...scope, first }, expectedActive: first }),
    );
    expect(result.sideChat).toMatchObject({
      kind: "task_session",
      records: [{ runnerId: TEST_RUNNER_ID, role: scope.role }],
    });
  },
);

test("replays the first side chat acceptance only with the original copy and native proof", async () => {
  const { h, handoff, raw } = await startWithUnknownAcceptance();
  const commands = serviceOnTestRunner(createSideChatCommands(h.deps));
  const fact = {
    kind: "user_message_accepted" as const,
    ref: h.target,
    userMessageId: handoff.admissionId,
    startedAtMs: Date.parse(timestamp),
    titleText: "",
    userMessageHash: agentSessionMessageFingerprint(raw),
    model: null,
    submissionId: question.submissionId,
  };
  await expect(Effect.runPromise(commands.prepareAcceptance(fact))).rejects.toThrow(
    "Cannot verify",
  );
  const changed = raw.replace("A café", "A later answer");
  h.native.push(user(fact.userMessageId, changed));
  await expect(
    Effect.runPromise(
      commands.prepareAcceptance({
        ...fact,
        userMessageHash: agentSessionMessageFingerprint(changed),
      }),
    ),
  ).rejects.toThrow("Cannot verify");
  expect((await Effect.runPromise(commands.list(db.scope)))[0]?.used).toBeFalse();
  h.native[0] = user(fact.userMessageId, raw);
  h.source.push(user("later", "Do not copy this"));
  await expect(
    Effect.runPromise(commands.prepareAcceptance({ ...fact, submissionId: "other" })),
  ).rejects.toThrow("Cannot verify");
  const write = await Effect.runPromise(commands.prepareAcceptance(fact));
  await Effect.runPromise(write);
  await Effect.runPromise(write);
  expect((await Effect.runPromise(commands.list(db.scope)))[0]).toMatchObject({
    used: true,
    record: { generatedTitle: "What did you see?" },
  });
  const result = await Effect.runPromise(commands.inheritance(h.child, [h.target]));
  expect(result?.inherited?.items.at(-1)?.text).toBe("A café");
});

test("reconciles an empty child by client ID without repeating its start", async () => {
  const h = await setup();
  const id = crypto.randomUUID();
  const saved = await h.start(undefined, id);
  expect(saved.sideChat.id).toBe(id);
  await expect(h.start(undefined, id)).rejects.toThrow("already in use");
  const root = { ...h.target, sideChat: { id, parent: h.parent } };
  await Effect.runPromise(h.commands.reconcileStarts(h.target, [root]));
  expect(h.releases).toEqual([]);
  expect(h.starts).toHaveLength(1);
  const provisional = {
    ...root,
    externalSessionId: "unsaved",
    sideChat: { id: crypto.randomUUID(), parent: h.parent },
  };
  await Effect.runPromise(h.commands.reconcileStarts(h.target, [provisional]));
  expect(h.releases).toEqual(["unsaved"]);
});
