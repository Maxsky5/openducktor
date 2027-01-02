import "../test-support/dom-environment";
import { runnersForDisplay } from "@openducktor/core";
import { HostInvokeError } from "@openducktor/host-client";
import { checksQueryKeys } from "./checks";
import { gitQueryKeys } from "./git";
import { runnerForgetWarning, runnerRegistration } from "./runner-management";
import { connectionReconnectedEvent } from "../recovery/connection-control-events";
import { useRunnerTransfer } from "./runner-transfer";
import { taskQueryKeys } from "./tasks";
import { agentSessionQueryKeys } from "./agent-sessions";
import { sideChatQueryKeys } from "./side-chats";
import { subagentQueryKeys } from "./subagents";
import { workspaceSessionQueryKeys } from "./workspace-sessions";
import { workspaceSessionRecord } from "../test-support/workspace-session-fixtures";
import { expect, mock, onTestFinished, test } from "bun:test";
import { NO_PROJECT_WORKSPACE_ID } from "@openducktor/contracts";
import type {
  AgentSessionRecord,
  RunnersListResult,
  TransferMove,
  TransferOwner,
  TransferReview,
  TransferReviewInput,
} from "@openducktor/contracts";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { testRunnersList, TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { createMemoryClientStorage } from "../platform/client-storage";
import { runnerCaption, runnerBlockReason } from "../connection/runner-selection";
import type { RunnerChangeListener } from "../connection/host-connection";
import {
  rememberManualLaunch,
  runnersListQueryOptions,
  useRunnerIdentity,
  useRunnerSelection,
} from "./runners";
import { createRuntimeHookHarness } from "../test-support/runtime-hook-harness";
import { workflowQueryKeys } from "./workflows";
import { settingsSnapshotQueryOptions } from "./workspace";
import { createSettingsSnapshotFixture } from "../test-support/shared-test-fixtures";
import { QueryObserver } from "@tanstack/react-query";
import { waitForExpectation } from "../test-support/wait-for-expectation";
import { taskWorktreeCleanupImpactQueryOptions } from "./task-worktree-cleanup-impact";

const second = "a41b389f-0000-4000-8000-000000000002";
const offline = (runnerId: string) =>
  new HostInvokeError("Offline", {
    kind: "runner",
    runnerFailure: {
      kind: "runner_offline",
      runnerId,
      message: "Runner offline",
      nextAction: "Reconnect runner.",
    },
  });
const setup = () => {
  const list = testRunnersList();
  list.runners.push({
    ...list.runners[0]!,
    runnerId: second,
    displayName: "Second",
    kind: "remote",
    status: "offline",
    instanceId: null,
  });
  const workspace = {
    workspaceId: "repo",
    checkouts: list.runners.map(({ runnerId }) => ({
      runnerId,
      checkout: runnerId === second ? null : { repoPath: "/repo" },
    })),
  };
  return { list, workspace };
};

test("duplicate names identify each runner in choices and offline guidance without changing the registered name", () => {
  const { list } = setup();
  const first = list.runners[0]!;
  expect(runnerCaption(runnersForDisplay(list).runners[0]!)).toBe("This computer · Online");
  list.runners[1]!.displayName = first.displayName;
  const view = runnersForDisplay(list);
  expect(runnerCaption(view.runners[1]!)).toBe("This computer (a41b389f) · Offline");
  expect(runnerBlockReason(view, second)).toContain("Reconnect This computer (a41b389f)");
  expect(view.runners[1]!.registeredName).toBe("This computer");
  expect(list.runners[1]!.displayName).toBe("This computer");
});

test("a late list cannot replace the first subscribed event", async () => {
  const { list } = setup();
  const late = Promise.withResolvers<RunnersListResult>();
  const started = Promise.withResolvers<RunnerChangeListener>();
  const unsubscribe = mock(() => {});
  let receive: RunnerChangeListener;
  const host = createTestHostConnection({
    subscribeRunnerChanges: async (listener) => {
      receive = listener;
      return unsubscribe;
    },
    client: {
      runnersList: () => {
        started.resolve(receive);
        return late.promise;
      },
    },
  });
  const c = createTestClientConnection({ host });
  const options = runnersListQueryOptions();
  const read = c.queryClient.fetchQuery(options);
  const listener = await started.promise;
  await listener({ channel: "openducktor://runners-changed", payload: { ...list, revision: 1 } });
  late.resolve({ ...list, runners: [] });
  await read;
  expect(c.queryClient.getQueryData(options.queryKey)).toMatchObject({
    revision: 1,
    runners: list.runners,
  });
  await c.dispose();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

const taskOwner = { kind: "task", workspaceId: "repo", taskId: "task" } as const;

async function mountMove(
  list: RunnersListResult,
  review: (input: TransferReviewInput) => Promise<Partial<TransferReview>>,
  owner: TransferOwner = taskOwner,
  start?: () => Promise<TransferMove>,
) {
  const subscription = Promise.withResolvers<RunnerChangeListener>();
  const host = createTestHostConnection({
    subscribeRunnerChanges: async (listener) => {
      subscription.resolve(listener);
      return () => {};
    },
    client: {
      runnersList: async () => list,
      runnerTransfersRead: async () => ({ workspaceId: owner.workspaceId, revision: 0, moves: [] }),
      ...(start && { runnerTransferStart: start }),
      runnerTransferReview: async (input) => ({
        owner: taskOwner,
        title: "Checkout",
        sourceRunnerId: TEST_RUNNER_ID,
        targets: [{ runnerId: second, blockers: [] }],
        worktree: null,
        members: [],
        models: [],
        terminals: [],
        choices: [],
        blockers: [],
        warnings: [],
        reviewKey: null,
        ...(await review(input)),
      }),
    },
  });
  const connection = createTestClientConnection({ host });
  const harness = createRuntimeHookHarness(useRunnerTransfer, owner, { connection });
  onTestFinished(async () => {
    await harness.unmount();
    await connection.dispose();
  });
  await harness.mount();
  return { harness, subscription: subscription.promise };
}

test("a rejected move requires review again even after a successful automatic refresh", async () => {
  const { list } = setup();
  list.runners[1]!.status = "online";
  const { harness } = await mountMove(
    list,
    async ({ targetRunnerId }) => ({
      reviewKey: targetRunnerId ? "ready" : null,
    }),
    taskOwner,
    async () => {
      throw new Error("Move rejected");
    },
  );
  await harness.waitFor(({ actions }) => actions[0]?.disabled === false);
  await harness.run(({ act, actions }) => act(actions[0]!));
  await harness.waitFor(({ error, checking }) => error === "Move rejected" && !checking);
  expect(harness.getLatest().actions).toEqual([]);
  await harness.run(({ retry }) => retry());
  await harness.waitFor(({ actions }) => actions[0]?.disabled === false);
});

test("commit refreshes the moved task without matching unrelated task IDs", async () => {
  const connection = createTestClientConnection();
  onTestFinished(() => connection.dispose());
  const { queryClient, runnerChanges } = connection;
  const { workspaceId, taskId } = taskOwner;
  const board = taskQueryKeys.repoData(taskOwner);
  const sessions = agentSessionQueryKeys.list(taskOwner, taskId);
  const unrelated = agentSessionQueryKeys.list({ workspaceId: "other" }, workspaceId);
  const sibling = agentSessionQueryKeys.list(taskOwner, "sibling");
  for (const key of [board, sessions, unrelated, sibling]) queryClient.setQueryData(key, []);
  runnerChanges.transfers.apply({
    workspaceId,
    revision: 1,
    moves: [
      {
        ...taskOwner,
        moveId: crypto.randomUUID(),
        sourceRunnerId: TEST_RUNNER_ID,
        targetRunnerId: second,
        decision: "committed",
        phase: "moving",
        cleanup: [],
        held: [],
        active: [],
        problem: null,
      },
    ],
  });
  expect(queryClient.getQueryState(board)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(sessions)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(unrelated)?.isInvalidated).toBe(false);
  expect(queryClient.getQueryState(sibling)?.isInvalidated).toBe(false);
});

test("a side chat shows its offline task owner as a warning and runtime blockers as errors", async () => {
  const { list } = setup();
  const { harness } = await mountMove(
    list,
    async () => ({
      sourceRunnerId: second,
      targets: [{ runnerId: TEST_RUNNER_ID, blockers: [] }],
      blockers: [
        { runnerId: second, subject: "Second", cause: "Disconnected.", action: "Reconnect." },
        { subject: "Second", cause: "Unsupported runtime.", action: "Keep on source." },
      ],
    }),
    { kind: "workspace_session", workspaceId: "repo", sessionId: "side-chat" },
  );
  await harness.waitFor(({ review }) => !!review);
  const { subject, targets, summary, actions } = harness.getLatest();
  expect(subject).toEqual(taskOwner);
  expect(targets[0]).toMatchObject({ disabled: true, status: "online" });
  expect(summary.from?.statusLabel).toBe("Offline");
  expect(summary.notices).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ tone: "warning", message: "Reconnect." }),
      expect.objectContaining({
        tone: "destructive",
        message: expect.stringContaining("Unsupported runtime."),
      }),
    ]),
  );
  expect(actions).toHaveLength(0);
});

test("a move groups distinct models by profile and offers a replacement for an incompatible model", async () => {
  const { list } = setup();
  list.runners[1]!.status = "online";
  const model = (modelId: string) => ({ providerId: "provider", modelId });
  const row = (
    memberId: string,
    profileId: string,
    modelId: string,
    selectedModelName?: string,
  ) => ({
    memberId,
    sourceProfileId: profileId,
    targetProfileId: profileId === "client" ? "claude" : profileId,
    current: model(modelId),
    selected: model(modelId),
    ...(selectedModelName && { selectedModelName }),
    problem: null,
  });
  const { harness } = await mountMove(list, async ({ targetRunnerId }) => {
    if (!targetRunnerId) return {};
    return {
      members: ["spec", "build", "qa", "review", "fix"].map((id) => ({ id, title: id })),
      models: [
        row("spec", "claude", "claude-opus", "Claude Opus"),
        row("build", "claude", "claude-sonnet", "Claude Sonnet"),
        row("qa", "claude", "claude-opus", "Claude Opus"),
        row("review", "client", "unlisted-model"),
        {
          ...row("fix", "codex", "gpt-old"),
          selected: null,
          problem: { subject: "fix", cause: "Incompatible model.", action: "Select a model." },
        },
      ],
      choices: [
        {
          kind: "claude",
          sourceProfileId: "claude",
          sourceName: "Claude",
          usable: [{ id: "claude", name: "Claude" }],
          selectedId: "claude",
        },
        {
          kind: "claude",
          sourceProfileId: "client",
          sourceName: "Client",
          usable: [{ id: "claude", name: "Claude" }],
          selectedId: "claude",
        },
        {
          kind: "codex",
          sourceProfileId: "codex",
          sourceName: "Codex",
          usable: [
            { id: "codex", name: "Codex" },
            { id: "work", name: "Work" },
          ],
          selectedId: "codex",
        },
      ],
    };
  });
  await harness.waitFor(({ runtimes }) => runtimes.length === 3);
  const [claude, client, codex] = harness.getLatest().runtimes;
  expect(claude).toMatchObject({
    runtime: "Claude",
    models: ["Claude Opus", "Claude Sonnet"],
    profile: "Default profile",
    choice: null,
    editable: [],
  });
  expect(client).toMatchObject({
    models: ["unlisted-model"],
    profile: "Default profile · was Client",
  });
  expect(codex).toMatchObject({
    models: [],
    profile: "Profile on Second",
    choice: { selectedId: "codex", options: [{ label: "Default profile" }, { label: "Work" }] },
    editable: [{ memberId: "fix" }],
  });
  expect(harness.getLatest().actions[0]?.disabled).toBe(true);
});

test("a profile recheck keeps the folders visible and retry preserves the destination and profile", async () => {
  const { list } = setup();
  list.runners[1]!.status = "online";
  const third = crypto.randomUUID();
  list.runners.push({ ...list.runners[1]!, runnerId: third, displayName: "Third" });
  const targets = [second, third].map((runnerId) => ({ runnerId, blockers: [] }));
  const recheck = Promise.withResolvers<void>();
  const mapping = {
    kind: "opencode",
    sourceProfileId: "opencode",
    targetProfileId: "work",
  } as const;
  let fail = true;
  const { harness } = await mountMove(list, async ({ targetRunnerId, profiles }) => {
    if (!targetRunnerId) return { targets };
    if (profiles?.length && fail) {
      await recheck.promise;
      throw new Error("Cannot read the profile");
    }
    return {
      targets,
      worktree: {
        source: "task",
        sourceDirectory: "/Users/me/projects/mac/worktrees/checkout/odt-42",
        targetDirectory: String.raw`C:\work\studio\worktrees\checkout\odt-42`,
        removeSourceWorktree: true,
        sourceBranch: null,
        destinationBranch: null,
        comparison: null,
      },
      members: [{ id: "build", title: "Build" }],
      choices: [
        {
          kind: mapping.kind,
          sourceName: "OpenCode",
          sourceProfileId: mapping.sourceProfileId,
          usable: [
            { id: "opencode", name: "OpenCode" },
            { id: "work", name: "Work" },
          ],
          selectedId: profiles?.[0]?.targetProfileId ?? "opencode",
        },
      ],
      reviewKey: "ready",
    };
  });
  await harness.waitFor(({ targets }) => targets.length === 2);
  expect(harness.getLatest().summary.to).toBeNull();
  await harness.run(({ target }) => target(second));
  await harness.waitFor(({ actions }) => actions[0]?.disabled === false);
  await harness.run(({ profile }) => profile(mapping));
  await harness.waitFor(({ checking }) => checking);
  expect(harness.getLatest().summary.folders).toEqual([
    {
      side: "source",
      runner: "This computer",
      path: "/Users/me/projects/mac/worktrees/checkout/odt-42",
    },
    {
      side: "destination",
      runner: "Second",
      path: String.raw`C:\work\studio\worktrees\checkout\odt-42`,
    },
  ]);
  // A profile without a readable model still gets its choice.
  expect(harness.getLatest().runtimes).toMatchObject([
    { runtime: "OpenCode", models: [], profile: "Profile on Second" },
  ]);
  expect(harness.getLatest().summary.notices[0]?.tone).toBe("warning");
  expect(harness.getLatest().actions[0]?.disabled).toBe(true);
  recheck.resolve();
  await harness.waitFor(({ error }) => error === "Cannot read the profile");
  fail = false;
  await harness.run(({ retry }) => retry());
  await harness.waitFor(({ review, checking, error }) => !!review && !checking && !error);
  const retried = harness.getLatest();
  expect(retried.summary.to?.name).toBe("Second");
  expect(retried.runtimes[0]?.choice?.selectedId).toBe("work");
  expect(retried.actions[0]?.disabled).toBe(false);
  await harness.run(({ changeDestination }) => changeDestination());
  await harness.waitFor(({ summary }) => !summary.to);
  expect(harness.getLatest().actions).toHaveLength(0);
  expect(harness.getLatest().summary.folders).toHaveLength(0);
});

test.each([
  {
    users: "no other session",
    activeSessions: [],
    archivedSessions: ["Old notes"],
    titles: ["The source folder will be deleted", "Archived sessions lose their files"],
    text: "Old notes",
  },
  {
    users: "an active session",
    activeSessions: ["Fork of notes"],
    archivedSessions: ["Old notes"],
    titles: ["The source folder stays"],
    text: "Fork of notes",
  },
])(
  "the review of a No project move shows its folders and the fate of the source with $users",
  async ({ activeSessions, archivedSessions, titles, text }) => {
    const { list } = setup();
    list.runners[1]!.status = "online";
    const owner: TransferOwner = {
      workspaceId: NO_PROJECT_WORKSPACE_ID,
      kind: "workspace_session",
      sessionId: "notes",
    };
    const chats = (names: readonly string[]) =>
      names.map((title) => ({ workspaceId: owner.workspaceId, sessionId: title, title }));
    const { harness } = await mountMove(
      list,
      async () => ({
        owner,
        members: [{ id: "notes", title: "Notes" }],
        folder: {
          sourceDirectory: "/data/session-folders/notes",
          targetDirectory: "/studio/session-folders/a1",
          activeSessions: chats(activeSessions),
          archivedSessions: chats(archivedSessions),
        },
        reviewKey: "ready",
      }),
      owner,
    );
    await harness.waitFor(({ actions }) => actions[0]?.disabled === false);
    const { folders, notices } = harness.getLatest().summary;
    expect(folders.map(({ path }) => path)).toEqual([
      "/data/session-folders/notes",
      "/studio/session-folders/a1",
    ]);
    expect(notices.map(({ title }) => title)).toEqual([...titles]);
    expect(notices.at(-1)?.message).toContain(text);
  },
);

test("the sole destination opens for review but the return trip needs a new choice", async () => {
  const { list } = setup();
  list.runners[1]!.status = "online";
  const { workspaceId } = taskOwner;
  let sourceRunnerId = TEST_RUNNER_ID;
  let cleaning = false;
  const destinationReady = Promise.withResolvers<void>();
  const { harness, subscription } = await mountMove(list, async ({ targetRunnerId }) => {
    if (targetRunnerId === sourceRunnerId) throw new Error("Choose a different runner.");
    if (targetRunnerId) await destinationReady.promise;
    return {
      sourceRunnerId,
      reviewKey: targetRunnerId ? "ready" : null,
      targets: [
        {
          runnerId: sourceRunnerId === second ? TEST_RUNNER_ID : second,
          blockers: cleaning ? [{ subject: "Task", cause: "Cleanup pending", action: "Wait" }] : [],
        },
      ],
    };
  });
  await harness.waitFor(({ checking }) => checking);
  expect(harness.getLatest().actions[0]?.disabled).toBe(true);
  expect(harness.getLatest().summary).toMatchObject({
    from: { name: "This computer" },
    to: { name: "Second" },
  });
  destinationReady.resolve();
  await harness.waitFor(({ actions }) => actions[0]?.disabled === false);
  expect(harness.getLatest().runtimes).toHaveLength(0);
  expect(harness.getLatest().actions[0]?.label).toBe("Move task");
  const receive = await subscription;
  const channel = "openducktor://runner-transfers-updated";
  sourceRunnerId = second;
  cleaning = true;
  const committed = {
    ...taskOwner,
    moveId: crypto.randomUUID(),
    sourceRunnerId: TEST_RUNNER_ID,
    targetRunnerId: second,
    phase: "moving",
    decision: "committed",
    problem: null,
  } as const;
  const publishCleanup = (
    revision: number,
    problem: { subject: string; cause: string; action: string } | null,
  ) =>
    receive({
      channel,
      payload: {
        workspaceId,
        revision,
        moves: [
          {
            ...committed,
            active: [],
            held: [],
            cleanup: [
              { runnerId: TEST_RUNNER_ID, remaining: problem ? ["worktree"] : [], problem },
            ],
          },
        ],
      },
    });
  await harness.run(() => publishCleanup(1, null));
  await harness.waitFor(({ review }) => review?.sourceRunnerId === second);
  expect(harness.getLatest().completed).toBe(false);
  expect(harness.getLatest().summary).toMatchObject({
    from: { name: "This computer" },
    to: { name: "Second" },
    notices: [{ title: "Cleaning up" }],
  });
  expect(harness.getLatest().actions).toHaveLength(0);
  await harness.run(() =>
    publishCleanup(2, { subject: TEST_RUNNER_ID, cause: "Runner offline", action: "Reconnect" }),
  );
  await harness.waitFor(({ actions }) => actions[0]?.action === "retry_cleanup");
  expect(harness.getLatest().summary.notices).toContainEqual(
    expect.objectContaining({
      title: "This computer",
      tone: "warning",
      message: expect.stringContaining("Reconnect"),
    }),
  );
  cleaning = false;
  await harness.run(() => receive({ channel, payload: { workspaceId, revision: 3, moves: [] } }));
  await harness.waitFor(({ completed, targets }) => completed && targets[0]?.disabled === false);
  expect(harness.getLatest().targets[0]?.value).toBe(TEST_RUNNER_ID);
  expect(harness.getLatest().summary.to).toBeNull();
  expect(harness.getLatest().actions).toHaveLength(0);

  sourceRunnerId = TEST_RUNNER_ID;
  await harness.run(() =>
    receive(
      connectionReconnectedEvent(true, {
        hostChanged: false,
        missedEventNames: [channel],
      }),
    ),
  );
  await harness.waitFor(({ summary }) => summary.from?.name === "This computer");
});

test("returning online clears the offline failure of inactive reads and keeps their data and other failures", async () => {
  const { list } = setup();
  const subscription = Promise.withResolvers<RunnerChangeListener>();
  const host = createTestHostConnection({
    subscribeRunnerChanges: async (listener) => {
      subscription.resolve(listener);
      return () => {};
    },
    client: { runnersList: async () => list },
  });
  const c = createTestClientConnection({ host });
  const { queryClient: client } = c;
  const checkout = { runnerId: second, workspaceId: "repo", repoPath: "/repo" };
  const branch = gitQueryKeys.worktreeBranch(checkout, "/repo");
  const check = checksQueryKeys.git(second);
  const other = checksQueryKeys.git(TEST_RUNNER_ID);
  const failed = checksQueryKeys.path(second);
  await client.fetchQuery(runnersListQueryOptions());
  for (const [queryKey, error] of [
    [branch, offline(second)],
    [check, offline(second)],
    [other, offline(TEST_RUNNER_ID)],
    [failed, new Error("Missing Git")],
  ] as const) {
    client.setQueryData(queryKey, "last read");
    await client.prefetchQuery({
      queryKey,
      staleTime: 0,
      queryFn: async () => {
        throw error;
      },
    });
  }
  const receive = await subscription.promise;
  await receive({
    channel: "openducktor://runners-changed",
    payload: {
      ...list,
      revision: list.revision + 1,
      runners: list.runners.map((row) =>
        row.runnerId === second
          ? { ...row, status: "online", instanceId: crypto.randomUUID() }
          : row,
      ),
    },
  });
  for (const key of [branch, check])
    expect(client.getQueryState(key)).toMatchObject({
      data: "last read",
      status: "success",
      error: null,
      isInvalidated: true,
    });
  expect(client.getQueryState(other)?.error).toMatchObject({ message: "Offline" });
  expect(client.getQueryState(failed)?.error).toMatchObject({ message: "Missing Git" });
  await c.dispose();
});

test.each(["no data", "earlier data"])(
  "an open view with %s reads again when its runner returns, without a runner in its key",
  async (start) => {
    const { list } = setup();
    let online = false;
    let receive: RunnerChangeListener | undefined;
    const impact = {
      worktreePaths: ["/w"],
      branchNames: [],
      uncommittedFileCount: 0,
      mergeCandidate: false,
      branchOid: null,
    };
    const read = mock(async () => {
      if (!online) throw offline(second);
      return impact;
    });
    const host = createTestHostConnection({
      subscribeRunnerChanges: async (listener) => {
        receive = listener;
        return () => {};
      },
      client: { runnersList: async () => list, taskWorktreeCleanupImpactGet: read },
    });
    const c = createTestClientConnection({ host });
    await c.queryClient.fetchQuery(runnersListQueryOptions());
    const options = taskWorktreeCleanupImpactQueryOptions({ workspaceId: "repo", taskId: "task" });
    const earlier = { ...impact, uncommittedFileCount: 3 };
    if (start === "earlier data") c.queryClient.setQueryData(options.queryKey, earlier);
    const seen: unknown[] = [];
    const observer = new QueryObserver(c.queryClient, options);
    const stop = observer.subscribe(({ data }) => {
      seen.push(data);
    });
    await waitForExpectation(() => expect(observer.getCurrentResult().status).toBe("error"));
    online = true;
    await receive!({
      channel: "openducktor://runners-changed",
      payload: {
        ...list,
        revision: list.revision + 1,
        runners: list.runners.map((row) =>
          row.runnerId === second ? { ...row, status: "online", instanceId: "returned" } : row,
        ),
      },
    });
    await waitForExpectation(() => expect(observer.getCurrentResult().data).toEqual(impact));
    expect(read).toHaveBeenCalledTimes(2);
    if (start === "earlier data") expect(seen).not.toContain(undefined);
    stop();
    await c.dispose();
  },
);

test("a removed runner leaves no cached session, choice or machine read", async () => {
  const { list, workspace } = setup();
  const subscription = Promise.withResolvers<RunnerChangeListener>();
  const c = createTestClientConnection({
    host: createTestHostConnection({
      subscribeRunnerChanges: async (listener) => {
        subscription.resolve(listener);
        return () => {};
      },
      client: { runnersList: async () => list },
    }),
  });
  const { queryClient: client } = c;
  try {
    await client.fetchQuery(runnersListQueryOptions());
    const kept = workspaceSessionRecord("kept");
    const lost = workspaceSessionRecord("lost", { runnerId: second });
    const keys = {
      active: workspaceSessionQueryKeys.list("repo", false),
      archived: workspaceSessionQueryKeys.list("repo", true),
      other: workspaceSessionQueryKeys.list("other", false),
      task: agentSessionQueryKeys.list({ workspaceId: "repo" }, "task"),
      sideChats: [...sideChatQueryKeys.all, "repo"],
      subagents: [...subagentQueryKeys.all, "repo"],
    };
    client.setQueryData(keys.active, [kept, lost]);
    client.setQueryData(keys.archived, [lost]);
    client.setQueryData(keys.other, [kept]);
    const taskSession: AgentSessionRecord = {
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "codex",
      externalSessionId: "task-native",
      role: "build",
      startedAt: "2026-06-10T10:00:00.000Z",
      workingDirectory: "/repo",
      selectedModel: null,
    };
    client.setQueryData(keys.task, [{ ...taskSession, runnerId: second }]);
    client.setQueryData(keys.sideChats, [
      { kind: "workspace_session", id: "side", record: lost },
      { kind: "task_session", id: "task-side", records: [taskSession] },
    ]);
    client.setQueryData(keys.subagents, [
      { kind: "task_session", subagentId: "run", records: [{ ...taskSession, runnerId: second }] },
    ]);
    client.setQueryData(checksQueryKeys.git(second), "last read");
    client.setQueryData(checksQueryKeys.git(TEST_RUNNER_ID), "last read");
    c.runnerSelection.select("repo", second);
    expect(c.runnerSelection.chosen(list, workspace)).toBe(second);

    const next = { ...list, revision: list.revision + 1, runners: list.runners.slice(0, 1) };
    await (
      await subscription.promise
    )({
      channel: "openducktor://runners-changed",
      payload: { ...next, bindingsChanged: true },
    });

    expect(client.getQueryData(keys.active)).toEqual([kept]);
    expect(client.getQueryData(keys.archived)).toEqual([]);
    expect(client.getQueryData(keys.task)).toEqual([]);
    expect(client.getQueryData(keys.sideChats)).toMatchObject([{ id: "task-side" }]);
    expect(client.getQueryData(keys.subagents)).toEqual([]);
    // Each list reads again, because an older read can still bring the sessions back.
    expect(client.getQueryState(keys.active)?.isInvalidated).toBe(true);
    expect(client.getQueryState(checksQueryKeys.git(second))).toBeUndefined();
    expect(client.getQueryData(checksQueryKeys.git(TEST_RUNNER_ID))).toBe("last read");
    expect(c.runnerSelection.chosen(next, workspace)).toBe(TEST_RUNNER_ID);
    // An existing owner never moves silently.
    expect(c.runnerSelection.chosen(next, workspace, { runnerId: second })).toBe(second);
    expect(runnerBlockReason(next, second, workspace)).toContain("no longer registered");
  } finally {
    await c.dispose();
  }
});

test("names both ways out for a revoked runner and counts what a removal changes", () => {
  const { list, workspace } = setup();
  list.runners[1]!.status = "revoked";
  expect(runnerBlockReason(list, second, workspace)).toMatch(/recovery token, or forget it/);
  const text = runnerForgetWarning.affected({ workspaces: 1, tasks: 2, sessions: 0 });
  expect(text).toBe("This affects 1 workspace, 2 tasks and 0 saved sessions.");
});

test("revoked runners do not hide a sole choice or redirect an existing choice", async () => {
  const { list, workspace } = setup();
  list.runners[1]!.status = "revoked";
  const c = createTestClientConnection();
  try {
    const state = c.runnerSelection;
    expect(state.chosen(list)).toBe(TEST_RUNNER_ID);
    expect(state.chosen(list, workspace)).toBe(TEST_RUNNER_ID);
    expect(state.chosen(list, workspace, { runnerId: second })).toBe(second);
    expect(state.chosen(list, workspace, undefined, second)).toBe(second);
    const revoked = { ...workspace, checkouts: workspace.checkouts.slice(1) };
    expect(state.chosen(list, revoked)).toBeNull();
    expect(runnerBlockReason(list, null, revoked)).toContain("recovery token");
    state.launched(list.serverId, { workspaceId: workspace.workspaceId, runnerId: second });
    state.select(workspace.workspaceId, null);
    expect(state.chosen(list, workspace)).toBe(second);
    expect(runnerBlockReason(list, second, workspace)).toContain("revoked");
  } finally {
    await c.dispose();
  }
});

test("a fresh client selects a runner for diagnostics and a bound runner for new work", async () => {
  const { list, workspace } = setup();
  const c = createTestClientConnection();
  try {
    const { chosen } = c.runnerSelection;
    const [remote, local] = list.runners.reverse();
    remote!.status = "online";
    expect(chosen(list)).toBe(TEST_RUNNER_ID);
    expect(chosen(list, workspace)).toBe(TEST_RUNNER_ID);
    expect(chosen(list, { ...workspace, checkouts: workspace.checkouts.slice(1) })).toBe(second);
    local!.status = "offline";
    expect(chosen(list, workspace)).toBe(second);
    remote!.status = "offline";
    expect(chosen(list, workspace)).toBe(second);
    expect(chosen(list, { ...workspace, checkouts: [] })).toBeNull();
  } finally {
    await c.dispose();
  }
});

test("preserves offline choices and ownership and saves only manual launch success", async () => {
  const { list, workspace } = setup();
  const storage = createMemoryClientStorage();
  const c = createTestClientConnection({ storage });
  const state = c.runnerSelection;
  expect(state.chosen(list, workspace)).toBe(TEST_RUNNER_ID);
  state.select("repo", second);
  expect(state.chosen(list, workspace)).toBe(second);
  expect(runnerBlockReason(list, second, workspace)).toContain("Reconnect Second");
  expect(state.chosen(list, workspace, { runnerId: TEST_RUNNER_ID }, second)).toBe(TEST_RUNNER_ID);
  expect(
    state.chosen(list, workspace, { runnerId: null, pendingRunnerId: second }, TEST_RUNNER_ID),
  ).toBe(second);
  expect(storage.length).toBe(0);
  c.queryClient.setQueryData(runnersListQueryOptions().queryKey, list);
  rememberManualLaunch(c.queryClient, { runnerId: second, workspaceId: "repo" });
  const id = list.serverId!;
  expect(storage.getItem(JSON.stringify(["lastRunner", id, "repo"]))).toBe(
    JSON.stringify({ version: 1, runnerId: second }),
  );
  await c.dispose();
  const reopened = createTestClientConnection({ storage });
  expect(reopened.runnerSelection.chosen(list, workspace)).toBe(second);
  expect(
    reopened.runnerSelection.chosen({ ...list, serverId: crypto.randomUUID() }, workspace),
  ).toBe(TEST_RUNNER_ID);
  expect(reopened.runnerSelection.chosen(list)).toBe(TEST_RUNNER_ID);
  reopened.runnerSelection.prune(id, new Set(["repo"]));
  expect(reopened.runnerSelection.chosen(list, workspace)).toBe(second);
  const otherKey = JSON.stringify(["lastRunner", crypto.randomUUID(), "repo"]);
  storage.setItem(otherKey, "another server");
  reopened.runnerSelection.select("repo", second);
  reopened.runnerSelection.prune(id, new Set());
  expect(storage.getItem(otherKey)).toBe("another server");
  expect(storage.length).toBe(1);
  expect(reopened.runnerSelection.chosen(list, workspace)).toBe(TEST_RUNNER_ID);
  await reopened.dispose();
});

test("a damaged runner preference requires a choice but cannot override a task owner", async () => {
  const { list, workspace } = setup();
  const storage = createMemoryClientStorage();
  storage.setItem(
    JSON.stringify(["lastRunner", list.serverId, workspace.workspaceId]),
    "incomplete",
  );
  const c = createTestClientConnection({ storage });
  const state = c.runnerSelection;
  expect(() => state.chosen(list, workspace)).toThrow("Select a runner");
  expect(state.chosen(list, workspace, { runnerId: second })).toBe(second);
  state.select(workspace.workspaceId, TEST_RUNNER_ID);
  expect(state.chosen(list, workspace)).toBe(TEST_RUNNER_ID);
  await c.dispose();
});

test("registration guidance matches HTTP consent for this address", () => {
  expect(runnerRegistration("http://[::1]:4421", "npx").warning).toContain("only on the server");
  expect(runnerRegistration("http://127.0.0.2", "installed").command).toBe(
    "openducktor runner --server 'http://127.0.0.2'",
  );
  const endpoint = "http://127.example/odt";
  expect(runnerRegistration(endpoint, "npx").warning).toContain("HTTP exposes credentials");
  expect(runnerRegistration(endpoint, "npx").command).toBe(
    "npx @openducktor/web runner --server 'http://127.example/odt' --allow-http",
  );
  const secure = runnerRegistration("https://server.example/tools/it's-here", "installed");
  expect(secure.warning).toBeNull();
  expect(secure.command).toBe(
    "openducktor runner --server 'https://server.example/tools/it%27s-here'",
  );
});

test("runner events keep the settings of each runner without a needless read", async () => {
  const { list } = setup();
  const subscription = Promise.withResolvers<RunnerChangeListener>();
  const settingsRead = mock(async () => createSettingsSnapshotFixture());
  const c = createTestClientConnection({
    host: createTestHostConnection({
      subscribeRunnerChanges: async (listener) => {
        subscription.resolve(listener);
        return () => {};
      },
      client: { runnersList: async () => list, workspaceGetSettingsSnapshot: settingsRead },
    }),
  });
  const { queryClient: client } = c;
  const board = workflowQueryKeys.workspace({ workspaceId: "repo" });
  const observers = [undefined, TEST_RUNNER_ID, second].map((runnerId) =>
    new QueryObserver(client, settingsSnapshotQueryOptions(runnerId)).subscribe(() => {}),
  );
  const settled = async () => {
    while (client.isFetching()) await Bun.sleep(0);
  };
  try {
    await client.fetchQuery(runnersListQueryOptions());
    const receive = await subscription.promise;
    await settled();
    settingsRead.mockClear();

    const favorite = {
      runnerId: second,
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "gpt-5",
    } as const;
    await receive({
      channel: "openducktor://model-favorites-changed",
      payload: { runnerId: second, favorites: [favorite] },
    });
    for (const runnerId of [undefined, TEST_RUNNER_ID, second])
      expect(
        client.getQueryData(settingsSnapshotQueryOptions(runnerId).queryKey)?.agentModelFavorites,
      ).toEqual([favorite]);
    expect(settingsRead).not.toHaveBeenCalled();

    let { revision, runners } = list;
    const publish = async (next: RunnersListResult["runners"], bindingsChanged = false) => {
      runners = next;
      await receive({
        channel: "openducktor://runners-changed",
        payload: { ...list, revision: ++revision, runners, bindingsChanged },
      });
      await settled();
      const reads = settingsRead.mock.calls.length;
      settingsRead.mockClear();
      return reads;
    };
    const change = (row: Partial<RunnersListResult["runners"][number]>) =>
      publish(runners.map((entry) => (entry.runnerId === second ? { ...entry, ...row } : entry)));
    const instanceId = crypto.randomUUID();
    expect(await change({ displayName: "Renamed" })).toBe(0);
    expect(await change({ status: "recovering", instanceId })).toBe(0);
    expect(await change({ status: "online" })).toBe(3);
    client.setQueryData(board, "board of an only checkout");
    expect(await publish(runners)).toBe(0);
    expect(client.getQueryState(board)?.isInvalidated).toBe(false);
    expect(await publish(runners, true)).toBe(3);
    expect(client.getQueryState(board)?.isInvalidated).toBe(true);
    // A read of the settings of the offline runner itself can only fail, so it waits.
    expect(await change({ status: "offline", instanceId: null })).toBe(2);
    // The embedded checkout is then the only one, so the board gets its repository workflows.
    client.setQueryData(board, "board of two checkouts");
    expect(await change({ status: "revoked" })).toBe(2);
    expect(client.getQueryState(board)?.isInvalidated).toBe(true);
    expect(await change({ displayName: "Renamed again" })).toBe(0);
  } finally {
    for (const stop of observers) stop();
    await c.dispose();
  }
});

test("the default after a forgotten choice stays selected through an outage", async () => {
  const { list, workspace } = setup();
  const third = "a41b389f-0000-4000-8000-000000000003";
  const [local, other] = [list.runners[0]!, { ...list.runners[1]!, status: "online" as const }];
  const lost = { ...other, runnerId: third, status: "revoked" as const };
  const connection = createTestClientConnection();
  const before = {
    ...workspace,
    checkouts: [...workspace.checkouts, { runnerId: third, checkout: null }],
  };
  const harness = createRuntimeHookHarness<typeof before, ReturnType<typeof useRunnerSelection>>(
    useRunnerSelection,
    before,
    { connection },
  );
  let revision = 0;
  const publish = (runners: RunnersListResult["runners"]) => {
    revision += 1;
    connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, {
      ...list,
      revision,
      runners,
    });
  };
  const show = async (runners: RunnersListResult["runners"]) => {
    publish(runners);
    await harness.waitFor((choice) => choice.list?.revision === revision);
    return harness.getLatest().runnerId;
  };
  try {
    // The choice comes from a list that has the runner, so that list is there first.
    publish([local, other, lost]);
    connection.runnerSelection.select("repo", third);
    await harness.mount();
    expect(harness.getLatest().runnerId).toBe(third);

    await show([local, other]);
    await harness.update(workspace);
    expect(harness.getLatest().runnerId).toBe(TEST_RUNNER_ID);
    expect(await show([{ ...local, status: "offline" }, other])).toBe(TEST_RUNNER_ID);

    await harness.run(({ select }) => select(second));
    expect(harness.getLatest().runnerId).toBe(second);
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});

test("only work of the sole active runner hides its name", async () => {
  const { list } = setup();
  const connection = createTestClientConnection();
  const harness = createRuntimeHookHarness<string, ReturnType<typeof useRunnerIdentity>>(
    useRunnerIdentity,
    TEST_RUNNER_ID,
    { connection },
  );
  const labelOf = async (runnerId: string, rows: RunnersListResult["runners"]) => {
    await harness.run(() => {
      connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, (previous) => ({
        ...list,
        revision: (previous?.revision ?? 0) + 1,
        runners: rows,
      }));
    });
    await harness.update(runnerId);
    return harness.getLatest()?.label;
  };
  const [local, remote] = [list.runners[0]!, list.runners[1]!];
  const revoked = { ...remote, status: "revoked" as const };
  try {
    await harness.mount();
    expect(await labelOf(TEST_RUNNER_ID, [local, remote])).toBe("This computer");
    expect(await labelOf(TEST_RUNNER_ID, [local, revoked])).toBeUndefined();
    expect(await labelOf(second, [local, revoked])).toBe("Second · Revoked");
    expect(await labelOf(second, [{ ...remote, status: "online" }])).toBeUndefined();
    expect(await labelOf(second, [remote])).toBe("Second · Offline");
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});

test("the first start of a task keeps its online runner usable for the open chat", async () => {
  const { list, workspace } = setup();
  const connection = createTestClientConnection();
  connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, list);
  const starting = async (task: { pendingRunnerId: string; startUnconfirmed?: boolean }) => {
    const harness = createRuntimeHookHarness<null, ReturnType<typeof useRunnerSelection>>(
      () => useRunnerSelection(workspace, { runnerId: null, ...task }),
      null,
      { connection },
    );
    try {
      await harness.mount();
      return harness.getLatest().isStarting;
    } finally {
      await harness.unmount();
    }
  };
  try {
    expect(await starting({ pendingRunnerId: TEST_RUNNER_ID })).toBe(true);
    expect(await starting({ pendingRunnerId: TEST_RUNNER_ID, startUnconfirmed: true })).toBe(false);
    expect(await starting({ pendingRunnerId: second })).toBe(false);
  } finally {
    await connection.dispose();
  }
});
