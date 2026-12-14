import { describe, expect, test } from "bun:test";
import type {
  AgentSessionLiveSnapshot,
  SideChat,
  AgentSessionRecord,
  WorkspaceSession,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createSessionDirectoryCommandHandlers } from "../../interface/commands/session-directory-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import {
  createSessionDirectory,
  type SessionDirectoryDependencies,
} from "./session-directory-service";

const createTestDirectory = (overrides: Partial<SessionDirectoryDependencies> = {}) =>
  createSessionDirectory({
    workspaceScope: (workspaceId) => Effect.succeed({ workspaceId, workspaceName: "Main" }),
    workspaceScopes: () => Effect.succeed([{ workspaceId: "ws", workspaceName: "Main" }]),
    listSideChats: () => Effect.succeed([]),
    listTaskReferences: () => Effect.succeed([]),
    listTaskSessions: () => Effect.succeed([]),
    listActiveChats: () => Effect.succeed([]),
    listArchivedChats: () => Effect.succeed([]),
    roleLabels: () => Effect.succeed(new Map()),
    liveSnapshots: () => Effect.succeed([]),
    ...overrides,
  });

const record = (
  externalSessionId: string,
  role: string,
  startedAt: string,
  handoff?: AgentSessionRecord["handoff"],
): AgentSessionRecord => {
  const value: AgentSessionRecord = {
    externalSessionId,
    role,
    startedAt,
    runtimeKind: "opencode",
    runnerId: TEST_RUNNER_ID,
    workingDirectory: "/repo/wt",
    selectedModel: null,
  };
  if (handoff) value.handoff = handoff;
  return value;
};

const chat = (id: string, overrides: Partial<WorkspaceSession> = {}): WorkspaceSession => ({
  id,
  runtimeKind: "codex",
  runnerId: TEST_RUNNER_ID,
  externalSessionId: `native-${id}`,
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1,
  updatedAt: Date.parse("2026-12-01T00:00:00Z"),
  archivedAt: null,
  ...overrides,
});

const native = (externalSessionId: string) => ({
  runtimeKind: "opencode" as const,
  externalSessionId,
  workingDirectory: "/repo/wt",
});

const directory = (
  snapshots: AgentSessionLiveSnapshot[] = [],
  reads: string[] = [],
  children: SideChat[] = [],
) =>
  createSessionDirectory({
    workspaceScope: (workspaceId) =>
      Effect.succeed({ workspaceId, workspaceName: `Name of ${workspaceId}` }),
    workspaceScopes: () =>
      Effect.succeed([
        { workspaceId: "other", workspaceName: "Other" },
        { workspaceId: "ws", workspaceName: "Main" },
      ]),
    listSideChats: (_, filter) => {
      if (filter?.chats) reads.push("workspace children");
      for (const id of filter?.taskIds ?? []) reads.push("children of " + id);
      return Effect.succeed(children);
    },
    listTaskReferences: () =>
      Effect.succeed([
        { id: "odt-42", title: "Fix login bug" },
        { id: "odt-7", title: "Café menu" },
      ]),
    listTaskSessions: () =>
      Effect.succeed([
        {
          taskId: "odt-42",
          agentSessions: [
            record("old", "build", "2026-11-01T00:00:00Z", {
              links: [
                {
                  runnerId: TEST_RUNNER_ID,
                  from: native("old"),
                  to: native("new"),
                  firstMessageId: "m1",
                  partialHistory: false,
                },
              ],
            }),
            record("new", "build", "2026-11-02T00:00:00Z"),
          ],
        },
        { taskId: "odt-7", agentSessions: [record("spec-1", "spec", "2026-11-03T00:00:00Z")] },
      ]),
    listActiveChats: () => {
      reads.push("active chats");
      return Effect.succeed([
        chat("c1", {
          manualTitle: "Login plan",
          selectedModel: {
            runtimeKind: "codex",
            providerId: "openai",
            modelId: "gpt-6",
            variant: "high",
            profileId: "work",
          },
        }),
        chat("draft", { externalSessionId: null }),
        chat("c3"),
      ]);
    },
    listArchivedChats: () => {
      reads.push("archived chats");
      return Effect.succeed([chat("c2", { generatedTitle: "Old idea", archivedAt: 5 })]);
    },
    roleLabels: () => {
      reads.push("role labels");
      return Effect.succeed(
        new Map([
          ["build", "Builder"],
          ["spec", "Spec"],
        ]),
      );
    },
    liveSnapshots: () => Effect.succeed(snapshots),
  });

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);

describe("session directory", () => {
  test("only opted-in searches include used side chats, but direct lookups can open empty children", async () => {
    const parent = {
      kind: "workspace_session" as const,
      workspaceId: "ws",
      sessionId: "c1",
    };
    const d = directory(
      [],
      [],
      [
        {
          kind: "workspace_session",
          id: "empty",
          parent,
          record: chat("empty"),
          used: false,
          readOnly: false,
        },
        {
          kind: "workspace_session",
          id: "used",
          parent,
          record: chat("used", { manualTitle: "Ask about login" }),
          used: true,
          readOnly: false,
        },
      ],
    );
    const input = { workspaceId: "ws", query: "Ask", order: "relevance" as const, limit: 1 };
    expect((await run(d.search(input))).total).toBe(0);
    const page = await run(d.search({ ...input, includeSideChats: true }));
    expect(page.entries[0]).toMatchObject({
      displayName: "Ask about login",
      sideChat: { id: "used", parentTitle: "Login plan", parent: { workspaceSessionId: "c1" } },
    });
    const ids = ["chat:empty"];
    expect((await run(d.lookup("ws", ids))).entryOf("chat:empty")).toBeUndefined();
    expect((await run(d.lookup("ws", ids, true))).entryOf("chat:empty")?.sideChat?.id).toBe(
      "empty",
    );
    const all = await run(d.search({ ...input, query: "", limit: 100, includeSideChats: true }));
    expect(all.entries.some((entry) => entry.sideChat?.id === "empty")).toBe(false);
  });

  test("resolves both ends of a side chat after separate task handoffs", async () => {
    const d = directory(
      [],
      [],
      [
        {
          kind: "task_session",
          id: "child",
          used: true,
          readOnly: false,
          title: "Check cookies",
          parent: {
            kind: "task_session",
            workspaceId: "ws",
            taskId: "odt-42",
            role: "build",
            first: native("old"),
          },
          records: [
            record("a", "build", "2026-11-02T00:00:00Z", {
              links: [
                {
                  runnerId: TEST_RUNNER_ID,
                  from: native("a"),
                  to: native("b"),
                  firstMessageId: "m",
                  partialHistory: false,
                },
              ],
            }),
            record("b", "build", "2026-11-03T00:00:00Z"),
          ],
        },
      ],
    );
    const old = "task:odt-42:a";
    const lookup = await run(d.lookup("ws", [old], true));
    expect(lookup.entryOf(old)).toMatchObject({
      displayName: "Check cookies",
      externalSessionId: "b",
      sideChat: { parentTitle: "Fix login bug · Builder", parent: { externalSessionId: "new" } },
    });
  });

  test("lists one entry for each handoff chain and chat, without drafts or archived chats", async () => {
    const result = await run(directory().search({ workspaceId: "ws", order: "recent", limit: 10 }));
    expect(result.entries.map(({ displayName }) => displayName)).toEqual([
      "Login plan",
      "Untitled session",
      "Café menu · Spec",
      "Fix login bug · Builder",
    ]);
    expect(result.entries.at(-1)).toMatchObject({
      sessionId: "task:odt-42:new",
      link: "openducktor://session?workspace=ws&kind=task&task=odt-42&session=new&agent=build",
      status: "not_attached",
      archived: false,
    });
  });

  test("looks up an earlier handoff member as the active session", async () => {
    const { entryOf } = await run(
      directory().lookup("ws", ["task:odt-42:old", "chat:c2", "chat:missing"]),
    );
    expect(entryOf("task:odt-42:old")?.sessionId).toBe("task:odt-42:new");
    expect(entryOf("chat:c2")?.archived).toBe(true);
    expect(entryOf("chat:missing")).toBeUndefined();
  });

  test("answers a sessionIds command with each found entry once and its matches", async () => {
    const handlers = createSessionDirectoryCommandHandlers(directory());
    const result = await run(
      handlers.session_directory_list({
        workspaceId: "ws",
        sessionIds: ["task:odt-42:old", "task:odt-42:new", "chat:missing"],
        order: "recent",
        limit: 10,
      }),
    );
    expect(result.entries.map(({ sessionId }) => sessionId)).toEqual(["task:odt-42:new"]);
    expect(result.matches).toEqual({
      "task:odt-42:old": "task:odt-42:new",
      "task:odt-42:new": "task:odt-42:new",
    });
  });

  test("searches every workspace, ranking active workspace direct matches ahead of other workspaces", async () => {
    const result = await run(
      directory().search({
        workspaceId: "ws",
        query: "login",
        allWorkspaces: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(
      result.entries.map(({ address, workspaceName, displayName }) => [
        address.workspaceId,
        workspaceName,
        displayName,
      ]),
    ).toEqual([
      ["ws", "Main", "Login plan"],
      ["ws", "Main", "Fix login bug · Builder"],
      ["other", "Other", "Login plan"],
      ["other", "Other", "Fix login bug · Builder"],
    ]);
  });

  test("limits side chat reads to the requested tasks and workspace chats", async () => {
    const reads: string[] = [];
    const d = directory([], reads);
    await run(
      d.search({
        workspaceId: "ws",
        taskId: "odt-42",
        order: "recent",
        limit: 10,
        includeSideChats: true,
      }),
    );
    expect(reads).toEqual(["role labels", "children of odt-42"]);
    reads.length = 0;
    await run(d.lookup("ws", ["task:odt-7:spec-1", "chat:c1"], true));
    expect(reads).toEqual([
      "active chats",
      "archived chats",
      "role labels",
      "workspace children",
      "children of odt-7",
    ]);
  });

  test("reads archived chats only when the request needs them", async () => {
    const reads: string[] = [];
    await run(directory([], reads).search({ workspaceId: "ws", order: "recent", limit: 10 }));
    expect(reads).toEqual(["active chats", "role labels"]);
    reads.length = 0;
    await run(directory([], reads).lookup("ws", ["task:odt-42:new"]));
    expect(reads).toEqual(["role labels"]);
  });

  test("reads role labels only when the request reads task sessions", async () => {
    const reads: string[] = [];
    const { entryOf } = await run(directory([], reads).lookup("ws", ["chat:c1"]));
    expect(entryOf("chat:c1")?.displayName).toBe("Login plan");
    expect(reads).toEqual(["active chats", "archived chats"]);
  });

  test("matches title and task ID without case or accents, best match first", async () => {
    const result = await run(
      directory().search({
        workspaceId: "ws",
        query: "CAFE",
        order: "relevance",
        limit: 10,
        includeArchived: true,
      }),
    );
    expect(result.entries.map(({ sessionId }) => sessionId)).toEqual(["task:odt-7:spec-1"]);
    const byTask = await run(
      directory().search({ workspaceId: "ws", query: "odt-4", order: "relevance", limit: 10 }),
    );
    expect(byTask.entries.map(({ sessionId }) => sessionId)).toEqual(["task:odt-42:new"]);
  });

  test("pages with a cursor", async () => {
    const first = await run(directory().search({ workspaceId: "ws", order: "recent", limit: 3 }));
    expect(first).toMatchObject({ nextCursor: "3", total: 4 });
    const second = await run(
      directory().search({ workspaceId: "ws", order: "recent", limit: 3, cursor: "3" }),
    );
    expect(second.entries).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
  });

  test("names the model of a session that has one, without its profile", async () => {
    const { entryOf } = await run(directory().lookup("ws", ["chat:c1", "chat:c3"]));
    expect(entryOf("chat:c1")?.model).toEqual({
      providerId: "openai",
      modelId: "gpt-6",
      variant: "high",
    });
    expect(entryOf("chat:c3")?.model).toBeUndefined();
  });

  test("reads the status from the live snapshot", async () => {
    const snapshot = {
      ref: { runnerId: TEST_RUNNER_ID, workspaceId: "ws", ...native("new") },
      activity: "running",
      title: "x",
      startedAt: "2026-11-02T00:00:00Z",
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    } satisfies AgentSessionLiveSnapshot;
    const { entryOf } = await run(directory([snapshot]).lookup("ws", ["task:odt-42:new"]));
    expect(entryOf("task:odt-42:new")?.status).toBe("running");
  });

  test("ranks current task and used side chats in Tier 0 and excludes current session including handoff members", async () => {
    const parentRef = {
      kind: "task_session" as const,
      workspaceId: "ws",
      taskId: "odt-42",
      role: "build",
      first: native("old"),
    };
    const taskSideChatUsed: SideChat = {
      kind: "task_session",
      id: "task-side-used",
      used: true,
      readOnly: false,
      title: "Login follow-up",
      parent: parentRef,
      records: [record("side-1", "build", "2026-11-04T00:00:00Z")],
    };
    const taskSideChatUnused: SideChat = {
      kind: "task_session",
      id: "task-side-unused",
      used: false,
      readOnly: false,
      title: "Login draft side chat",
      parent: parentRef,
      records: [record("side-unused", "build", "2026-11-05T00:00:00Z")],
    };
    const d = createTestDirectory({
      workspaceScope: (workspaceId) =>
        Effect.succeed({ workspaceId, workspaceName: `Name of ${workspaceId}` }),
      workspaceScopes: () =>
        Effect.succeed([
          { workspaceId: "other", workspaceName: "Other" },
          { workspaceId: "ws", workspaceName: "Main" },
        ]),
      listSideChats: (scope) =>
        Effect.succeed(scope.workspaceId === "ws" ? [taskSideChatUsed, taskSideChatUnused] : []),
      listTaskReferences: () =>
        Effect.succeed([
          { id: "odt-42", title: "Fix login bug" },
          { id: "odt-99", title: "Login polish" },
        ]),
      listTaskSessions: () =>
        Effect.succeed([
          {
            taskId: "odt-42",
            agentSessions: [
              record("old", "build", "2026-11-01T00:00:00Z", {
                links: [
                  {
                    runnerId: TEST_RUNNER_ID,
                    from: native("old"),
                    to: native("new"),
                    firstMessageId: "m1",
                    partialHistory: false,
                  },
                ],
              }),
              record("new", "build", "2026-11-02T00:00:00Z"),
              record("plan-1", "planner", "2026-11-03T00:00:00Z"),
            ],
          },
          {
            taskId: "odt-99",
            agentSessions: [record("other-task-1", "spec", "2026-11-06T00:00:00Z")],
          },
        ]),
      listActiveChats: () =>
        Effect.succeed([
          chat("c1", { manualTitle: "Login", updatedAt: Date.parse("2026-12-01T00:00:00Z") }),
        ]),
      roleLabels: () =>
        Effect.succeed(
          new Map([
            ["build", "Builder"],
            ["planner", "Planner"],
            ["spec", "Spec"],
          ]),
        ),
    });

    // Active task session passed via earlier handoff ID: excludes active handoff target in `ws`,
    // keeps same ID in `other`, ranks remaining Tier 0 task sessions & used side chats ahead of
    // exact-match Tier 1 workspace chat `"Login"`.
    const fromHandedOff = await run(
      d.search({
        workspaceId: "ws",
        query: "login",
        context: { kind: "task", taskId: "odt-42", externalSessionId: "old" },
        includeSideChats: true,
        allWorkspaces: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(
      fromHandedOff.entries.map(({ address, sessionId }) => [address.workspaceId, sessionId]),
    ).toEqual([
      ["ws", "task:odt-42:side-1"],
      ["ws", "task:odt-42:plan-1"],
      ["ws", "chat:c1"],
      ["ws", "task:odt-99:other-task-1"],
      ["other", "chat:c1"],
      ["other", "task:odt-99:other-task-1"],
      ["other", "task:odt-42:plan-1"],
      ["other", "task:odt-42:new"],
    ]);

    // Unstarted task tab: ranks all sessions & used side chats of task in Tier 0 without excluding any.
    const unstarted = await run(
      d.search({
        workspaceId: "ws",
        query: "login",
        context: { kind: "task", taskId: "odt-42" },
        includeSideChats: true,
        allWorkspaces: false,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(unstarted.entries.map(({ sessionId }) => sessionId)).toEqual([
      "task:odt-42:side-1",
      "task:odt-42:plan-1",
      "task:odt-42:new",
      "chat:c1",
      "task:odt-99:other-task-1",
    ]);

    // Unused task side chat still gets Tier 0 for its task family while unused side chats stay hidden.
    const fromUnusedSideChat = await run(
      d.search({
        workspaceId: "ws",
        query: "login",
        context: { kind: "task", taskId: "odt-42", externalSessionId: "side-unused" },
        includeSideChats: true,
        allWorkspaces: false,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(fromUnusedSideChat.entries.map(({ sessionId }) => sessionId)).toEqual([
      "task:odt-42:side-1",
      "task:odt-42:plan-1",
      "task:odt-42:new",
      "chat:c1",
      "task:odt-99:other-task-1",
    ]);
  });

  test("resolves workspace chat family from unfiltered side chats including unused workspace side chats", async () => {
    const parent = {
      kind: "workspace_session" as const,
      workspaceId: "ws",
      sessionId: "root-a",
    };
    const otherParent = {
      kind: "workspace_session" as const,
      workspaceId: "ws",
      sessionId: "root-b",
    };
    const sideChats: SideChat[] = [
      {
        kind: "workspace_session",
        id: "side-a-used",
        parent,
        record: chat("side-a-used", {
          manualTitle: "Auth follow-up",
          updatedAt: Date.parse("2026-12-03T00:00:00Z"),
        }),
        used: true,
        readOnly: false,
      },
      {
        kind: "workspace_session",
        id: "side-a-unused",
        parent,
        record: chat("side-a-unused", {
          manualTitle: "Auth unused",
          updatedAt: Date.parse("2026-12-05T00:00:00Z"),
        }),
        used: false,
        readOnly: false,
      },
      {
        kind: "workspace_session",
        id: "side-b-used",
        parent: otherParent,
        record: chat("side-b-used", {
          manualTitle: "Auth other branch",
          updatedAt: Date.parse("2026-12-04T00:00:00Z"),
        }),
        used: true,
        readOnly: false,
      },
    ];
    const d = createTestDirectory({
      listSideChats: () => Effect.succeed(sideChats),
      listActiveChats: () =>
        Effect.succeed([
          chat("root-a", {
            manualTitle: "Discuss auth flow",
            updatedAt: Date.parse("2026-12-01T00:00:00Z"),
          }),
          chat("root-b", {
            manualTitle: "Auth",
            updatedAt: Date.parse("2026-12-02T00:00:00Z"),
          }),
        ]),
    });

    // Root workspace chat: excludes self, ranks its own used side chat in Tier 0 ahead of exact Tier 1.
    const fromRoot = await run(
      d.search({
        workspaceId: "ws",
        query: "auth",
        context: { kind: "workspace", workspaceSessionId: "root-a" },
        includeSideChats: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(fromRoot.entries.map(({ sessionId }) => sessionId)).toEqual([
      "chat:side-a-used",
      "chat:root-b",
      "chat:side-b-used",
    ]);

    // Unused workspace side chat: resolves family root from unfiltered sideChats so parent + used
    // sibling rank in Tier 0 ahead of exact Tier 1, while unused side chat stays excluded.
    const fromUnused = await run(
      d.search({
        workspaceId: "ws",
        query: "auth",
        context: { kind: "workspace", workspaceSessionId: "side-a-unused" },
        includeSideChats: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(fromUnused.entries.map(({ sessionId }) => sessionId)).toEqual([
      "chat:side-a-used",
      "chat:root-a",
      "chat:root-b",
      "chat:side-b-used",
    ]);

    // Used workspace side chat: excludes self, ranks parent in Tier 0 ahead of exact Tier 1.
    const fromUsed = await run(
      d.search({
        workspaceId: "ws",
        query: "auth",
        context: { kind: "workspace", workspaceSessionId: "side-a-used" },
        includeSideChats: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(fromUsed.entries.map(({ sessionId }) => sessionId)).toEqual([
      "chat:root-a",
      "chat:root-b",
      "chat:side-b-used",
    ]);

    // Without `includeSideChats`, workspace side-chat context still resolves its parent to Tier 0
    // while keeping side chats excluded from results.
    const withoutSideChats = await run(
      d.search({
        workspaceId: "ws",
        query: "auth",
        context: { kind: "workspace", workspaceSessionId: "side-a-used" },
        order: "relevance",
        limit: 10,
      }),
    );
    expect(withoutSideChats.entries.map(({ sessionId }) => sessionId)).toEqual([
      "chat:root-a",
      "chat:root-b",
    ]);
  });

  test("ranks all six direct match levels, multi-occurrence hits, camelCase/acronym/Unicode boundaries, and recency ties", async () => {
    const sameTime = Date.parse("2026-12-01T00:00:00Z");
    const d = createTestDirectory({
      workspaceScope: (workspaceId) =>
        Effect.succeed({ workspaceId, workspaceName: "AlphaWorkspace" }),
      workspaceScopes: () =>
        Effect.succeed([{ workspaceId: "ws", workspaceName: "AlphaWorkspace" }]),
      listTaskReferences: () =>
        Effect.succeed([
          { id: "odt-1", title: "Auth" },
          { id: "odt-2", title: "Unplanned plan" },
        ]),
      listTaskSessions: () =>
        Effect.succeed([
          { taskId: "odt-1", agentSessions: [record("t1", "build", "2026-12-01T00:00:00Z")] },
          { taskId: "odt-2", agentSessions: [record("t2", "build", "2026-12-01T00:00:00Z")] },
        ]),
      listActiveChats: () =>
        Effect.succeed([
          chat("mid", { manualTitle: "Unauthenticated", updatedAt: sameTime + 9000 }),
          chat("word-start", { manualTitle: "Fix authentication bug", updatedAt: sameTime + 8000 }),
          chat("camel", { manualTitle: "Fix useAuth hook", updatedAt: sameTime + 7000 }),
          chat("acronym", { manualTitle: "OAuth setup", updatedAt: sameTime + 6000 }),
          chat("emoji", { manualTitle: "🚀 Auth", updatedAt: sameTime + 5000 }),
          chat("prefix-partial", {
            manualTitle: "Authentication flow",
            updatedAt: sameTime + 4000,
          }),
          chat("prefix-whole-old", { manualTitle: "Auth service", updatedAt: sameTime + 1000 }),
          chat("prefix-whole-new", {
            manualTitle: "Auth service with a much longer title",
            updatedAt: sameTime + 3000,
          }),
          chat("http", { manualTitle: "HTTPServer", updatedAt: sameTime }),
          chat("accent-camel", { manualTitle: "ÉclairÉditor", updatedAt: sameTime }),
          chat("plan-mid", { manualTitle: "Unplanned", updatedAt: sameTime + 10_000 }),
          chat("server-mid", { manualTitle: "Observer", updatedAt: sameTime + 10_000 }),
          chat("editor-mid", { manualTitle: "Creditor", updatedAt: sameTime + 10_000 }),
        ]),
      roleLabels: () => Effect.succeed(new Map([["build", "Builder"]])),
    });

    // Exact task title ("Auth" in "Auth · Builder") -> Prefix whole (recency breaks tie, NOT length)
    // -> Prefix partial -> Whole word by earliest code-point position ("OAuth" pos 1, "🚀 Auth" pos 2,
    // "Fix useAuth" pos 7) -> Word start -> Mid-word.
    const auth = await run(
      d.search({ workspaceId: "ws", query: "auth", order: "relevance", limit: 20 }),
    );
    expect(auth.entries.map(({ sessionId }) => sessionId)).toEqual([
      "task:odt-1:t1",
      "chat:prefix-whole-new",
      "chat:prefix-whole-old",
      "chat:prefix-partial",
      "chat:acronym",
      "chat:emoji",
      "chat:camel",
      "chat:word-start",
      "chat:mid",
    ]);

    // Multi-occurrence: "Unplanned plan" matches whole word "plan" at pos 10, beating newer mid-word "Unplanned".
    const plan = await run(
      d.search({ workspaceId: "ws", query: "plan", order: "relevance", limit: 10 }),
    );
    expect(plan.entries.map(({ sessionId }) => sessionId)).toEqual([
      "task:odt-2:t2",
      "chat:plan-mid",
    ]);

    // Acronym-to-word ("Server" in "HTTPServer") and accented camelCase ("Éditor" in "ÉclairÉditor")
    // outrank newer mid-word matches ("Observer", "Creditor").
    const server = await run(
      d.search({ workspaceId: "ws", query: "server", order: "relevance", limit: 10 }),
    );
    expect(server.entries.map(({ sessionId }) => sessionId)).toEqual([
      "chat:http",
      "chat:server-mid",
    ]);
    const editor = await run(
      d.search({ workspaceId: "ws", query: "editor", order: "relevance", limit: 10 }),
    );
    expect(editor.entries.map(({ sessionId }) => sessionId)).toEqual([
      "chat:accent-camel",
      "chat:editor-mid",
    ]);

    // Workspace name is never searched.
    const workspaceName = await run(
      d.search({ workspaceId: "ws", query: "AlphaWorkspace", order: "relevance", limit: 10 }),
    );
    expect(workspaceName.entries).toEqual([]);
  });

  test("prioritizes primary fields over secondary fields and direct matches over closer-tier fuzzy matches", async () => {
    const parentRef = {
      kind: "task_session" as const,
      workspaceId: "ws",
      taskId: "odt-1",
      role: "planner",
      first: native("root-1"),
    };
    const d = createTestDirectory({
      workspaceScope: (workspaceId) => Effect.succeed({ workspaceId, workspaceName: workspaceId }),
      workspaceScopes: () =>
        Effect.succeed([
          { workspaceId: "ws", workspaceName: "Main" },
          { workspaceId: "other", workspaceName: "Other" },
        ]),
      listSideChats: (scope) =>
        Effect.succeed(
          scope.workspaceId === "ws"
            ? [
                {
                  kind: "task_session",
                  id: "side-1",
                  used: true,
                  readOnly: false,
                  title: "Check edge cases",
                  parent: parentRef,
                  records: [record("side-ext", "planner", "2026-12-05T00:00:00Z")],
                },
              ]
            : [],
        ),
      listTaskReferences: (scope) =>
        Effect.succeed(
          scope.workspaceId === "ws"
            ? [{ id: "odt-1", title: "Fix login bug" }]
            : [{ id: "odt-2", title: "FLB telemetry" }],
        ),
      listTaskSessions: (scope) =>
        Effect.succeed(
          scope.workspaceId === "ws"
            ? [
                {
                  taskId: "odt-1",
                  agentSessions: [record("root-1", "planner", "2026-12-01T00:00:00Z")],
                },
              ]
            : [
                {
                  taskId: "odt-2",
                  agentSessions: [record("root-2", "spec", "2026-12-01T00:00:00Z")],
                },
              ],
        ),
      roleLabels: () =>
        Effect.succeed(
          new Map([
            ["planner", "Planner"],
            ["spec", "Spec"],
          ]),
        ),
    });

    // Primary field ("Fix login bug · Planner") beats secondary field (side chat role + parentTitle)
    // even when the side chat is newer.
    const roleQuery = await run(
      d.search({
        workspaceId: "ws",
        query: "planner",
        context: { kind: "task", taskId: "odt-1" },
        includeSideChats: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(roleQuery.entries.map(({ sessionId }) => sessionId)).toEqual([
      "task:odt-1:root-1",
      "task:odt-1:side-ext",
    ]);

    // Tier 2 direct match ("FLB telemetry") outranks Tier 0 fuzzy acronym ("Fix login bug").
    const directOverFuzzy = await run(
      d.search({
        workspaceId: "ws",
        query: "flb",
        context: { kind: "task", taskId: "odt-1" },
        includeSideChats: true,
        allWorkspaces: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(
      directOverFuzzy.entries.map(({ address, sessionId }) => [address.workspaceId, sessionId]),
    ).toEqual([
      ["other", "task:odt-2:root-2"],
      ["ws", "task:odt-1:root-1"],
      ["ws", "task:odt-1:side-ext"],
    ]);
  });

  test("handles fuzzy acronyms, joined words on long titles, separator-less IDs, guards, and scatter rejection", async () => {
    const t = Date.parse("2026-12-01T00:00:00Z");
    const d = createTestDirectory({
      listTaskReferences: () =>
        Effect.succeed([
          { id: "odt-42", title: "Fix login bug" },
          {
            id: "odt-88",
            title: "Investigate intermittent authentication timeout regression",
          },
        ]),
      listTaskSessions: () =>
        Effect.succeed([
          { taskId: "odt-42", agentSessions: [record("p1", "planner", "2026-12-01T00:00:00Z")] },
          { taskId: "odt-88", agentSessions: [record("p2", "planner", "2026-12-01T00:00:00Z")] },
        ]),
      listActiveChats: () =>
        Effect.succeed([
          chat("scatter-mid", {
            manualTitle: "Improve performance of long async runs",
            updatedAt: t,
          }),
          chat("scatter-far", {
            manualTitle: "Improve performance of long async nodes",
            updatedAt: t,
          }),
          chat("camel-chat", { manualTitle: "useCallback helper", updatedAt: t }),
        ]),
      roleLabels: () => Effect.succeed(new Map([["planner", "Planner"]])),
    });

    // Acronym `flb` matches "Fix login bug · Planner".
    const flb = await run(
      d.search({ workspaceId: "ws", query: "flb", order: "relevance", limit: 10 }),
    );
    expect(flb.entries.map(({ sessionId }) => sessionId)).toEqual(["task:odt-42:p1"]);

    // Joined words on long `<task title> · <role label>` succeed.
    const authplan = await run(
      d.search({ workspaceId: "ws", query: "authplan", order: "relevance", limit: 10 }),
    );
    expect(authplan.entries.map(({ sessionId }) => sessionId)).toEqual(["task:odt-88:p2"]);

    // Separator-less task ID `odt42` matches `odt-42`.
    const odt42 = await run(
      d.search({ workspaceId: "ws", query: "odt42", order: "relevance", limit: 10 }),
    );
    expect(odt42.entries.map(({ sessionId }) => sessionId)).toEqual(["task:odt-42:p1"]);

    // Literal punctuation does NOT act as space: `fix-plan` does not match `Fix login bug · Planner`.
    const literalDash = await run(
      d.search({ workspaceId: "ws", query: "fix-plan", order: "relevance", limit: 10 }),
    );
    expect(literalDash.entries).toEqual([]);

    // Punctuation-only query with no literal substring returns no sessions.
    const punctOnly = await run(
      d.search({ workspaceId: "ws", query: "--", order: "relevance", limit: 10 }),
    );
    expect(punctOnly.entries).toEqual([]);

    // Single-character query produces only direct matches, never fuzzy.
    const singleChar = await run(
      d.search({ workspaceId: "ws", query: "z", order: "relevance", limit: 10 }),
    );
    expect(singleChar.entries).toEqual([]);

    // Scattered subsequence `plan` does NOT match "Improve performance of long async runs" or
    // "Improve performance of long async nodes"; only direct "Planner" sessions match.
    const plan = await run(
      d.search({ workspaceId: "ws", query: "plan", order: "relevance", limit: 10 }),
    );
    expect(plan.entries.map(({ sessionId }) => sessionId)).toEqual([
      "task:odt-42:p1",
      "task:odt-88:p2",
    ]);

    // CamelCase acronym `uc` matches `useCallback helper`.
    const camelAcronym = await run(
      d.search({ workspaceId: "ws", query: "uc", order: "relevance", limit: 10 }),
    );
    expect(camelAcronym.entries.map(({ sessionId }) => sessionId)).toEqual(["chat:camel-chat"]);
  });

  test("applies relative fuzzy cutoff only against non-self candidates and rescues via strong secondary match", async () => {
    const t = Date.parse("2026-12-01T00:00:00Z");
    const d = createTestDirectory({
      listSideChats: () =>
        Effect.succeed([
          {
            kind: "workspace_session",
            id: "side-weak",
            parent: { kind: "workspace_session", workspaceId: "ws", sessionId: "strong" },
            record: chat("side-weak", { manualTitle: "Fix the bug", updatedAt: t + 1000 }),
            used: true,
            readOnly: false,
          },
        ]),
      listActiveChats: () =>
        Effect.succeed([
          chat("strong", { manualTitle: "Fix bug", updatedAt: t }),
          chat("weaker", { manualTitle: "Fix the bug", updatedAt: t }),
        ]),
    });

    // Without self-exclusion, strong fuzzy match ("Fix bug") prunes weaker straggler ("Fix the bug").
    const withoutContext = await run(
      d.search({ workspaceId: "ws", query: "fb", order: "relevance", limit: 10 }),
    );
    expect(withoutContext.entries.map(({ sessionId }) => sessionId)).toEqual(["chat:strong"]);

    // Side chat whose primary title ("Fix the bug") falls below the relative cutoff survives via
    // its strong secondary `parentTitle` ("Fix bug"), while unrelated `"weaker"` stays pruned.
    const withSideChats = await run(
      d.search({
        workspaceId: "ws",
        query: "fb",
        includeSideChats: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(withSideChats.entries.map(({ sessionId }) => sessionId)).toEqual([
      "chat:strong",
      "chat:side-weak",
    ]);

    // When "Fix bug" is excluded as self, it does not skew relative pruning so "Fix the bug" stays.
    const fromStrong = await run(
      d.search({
        workspaceId: "ws",
        query: "fb",
        context: { kind: "workspace", workspaceSessionId: "strong" },
        order: "relevance",
        limit: 10,
      }),
    );
    expect(fromStrong.entries.map(({ sessionId }) => sessionId)).toEqual(["chat:weaker"]);
  });

  test("keeps order recent unchanged, ignores context on recent/sessionIds, and rejects invalid context schemas", async () => {
    const handlers = createSessionDirectoryCommandHandlers(directory());

    // `order: "recent"` ignores `context` (does not exclude self) and does not fuzzy-match.
    const recentSelf = await run(
      handlers.session_directory_list({
        workspaceId: "ws",
        query: "login",
        context: { kind: "workspace", workspaceSessionId: "c1" },
        order: "recent",
        limit: 10,
      }),
    );
    expect(recentSelf.entries.map(({ sessionId }) => sessionId)).toEqual([
      "chat:c1",
      "task:odt-42:new",
    ]);
    const recentNoFuzzy = await run(
      handlers.session_directory_list({
        workspaceId: "ws",
        query: "flb",
        order: "recent",
        limit: 10,
      }),
    );
    expect(recentNoFuzzy.entries).toEqual([]);

    // `sessionIds` lookup ignores `context`.
    const lookup = await run(
      handlers.session_directory_list({
        workspaceId: "ws",
        sessionIds: ["chat:c1"],
        context: { kind: "workspace", workspaceSessionId: "c1" },
        order: "relevance",
        limit: 10,
      }),
    );
    expect(lookup.entries.map(({ sessionId }) => sessionId)).toEqual(["chat:c1"]);

    // Invalid `context` fails strict command validation.
    expect(() =>
      handlers.session_directory_list({
        workspaceId: "ws",
        context: { kind: "task", taskId: "odt-42", extra: "bad" },
        order: "relevance",
        limit: 5,
      }),
    ).toThrow();
    expect(() =>
      handlers.session_directory_list({
        workspaceId: "ws",
        context: { kind: "task", taskId: "   " },
        order: "relevance",
        limit: 5,
      }),
    ).toThrow();
  });

  test("orders empty relevance queries by scope tier, recency, and deterministic workspace+session identity", async () => {
    const sameTime = Date.parse("2026-12-01T00:00:00Z");
    const d = createTestDirectory({
      workspaceScope: (workspaceId) => Effect.succeed({ workspaceId, workspaceName: workspaceId }),
      workspaceScopes: () =>
        Effect.succeed([
          { workspaceId: "ws-b", workspaceName: "B" },
          { workspaceId: "ws-a", workspaceName: "A" },
          { workspaceId: "ws-main", workspaceName: "Main" },
        ]),
      listActiveChats: () =>
        Effect.succeed([chat("same", { manualTitle: "Shared", updatedAt: sameTime })]),
    });

    const result = await run(
      d.search({
        workspaceId: "ws-main",
        query: "",
        context: { kind: "workspace", workspaceSessionId: "same" },
        allWorkspaces: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(
      result.entries.map(({ address, sessionId }) => [address.workspaceId, sessionId]),
    ).toEqual([
      ["ws-a", "chat:same"],
      ["ws-b", "chat:same"],
    ]);
  });

  test("preserves spacing punctuation (`·`, `^`, backtick) for boundaries and literal matching, and rejects combining-mark-only queries", async () => {
    const t = Date.parse("2026-12-01T00:00:00Z");
    const d = createTestDirectory({
      listTaskReferences: () =>
        Effect.succeed([
          { id: "odt-1", title: "Fix·auth" },
          { id: "odt-2", title: "Fix login bug" },
        ]),
      listTaskSessions: () =>
        Effect.succeed([
          { taskId: "odt-1", agentSessions: [record("b1", "build", "2026-12-01T00:00:00Z")] },
          { taskId: "odt-2", agentSessions: [record("p1", "planner", "2026-12-01T00:00:00Z")] },
        ]),
      listActiveChats: () =>
        Effect.succeed([
          chat("mid", { manualTitle: "Unauthenticated", updatedAt: t + 5000 }),
          chat("caret", { manualTitle: "fix^plan literal", updatedAt: t + 3000 }),
          chat("backtick", { manualTitle: "fix`plan literal", updatedAt: t + 2000 }),
          chat("accents", { manualTitle: "Résumé naïve façade Ångström", updatedAt: t + 1000 }),
          chat("greek-final-sigma", { manualTitle: "ος", updatedAt: t }),
        ]),
      roleLabels: () =>
        Effect.succeed(
          new Map([
            ["build", "Builder"],
            ["planner", "Planner"],
          ]),
        ),
    });

    // `·` without spaces acts as a word boundary: `Fix·auth` (whole word) outranks `Unauthenticated` (mid-word pos 2).
    const middotBoundary = await run(
      d.search({ workspaceId: "ws", query: "auth", order: "relevance", limit: 10 }),
    );
    expect(middotBoundary.entries.map(({ sessionId }) => sessionId)).toEqual([
      "task:odt-1:b1",
      "chat:mid",
    ]);

    // `^` and backtick match literally and do not strip into `fixplan` to fuzzy-match `Fix login bug · Planner`.
    const caretQuery = await run(
      d.search({ workspaceId: "ws", query: "fix^plan", order: "relevance", limit: 10 }),
    );
    expect(caretQuery.entries.map(({ sessionId }) => sessionId)).toEqual(["chat:caret"]);

    const backtickQuery = await run(
      d.search({ workspaceId: "ws", query: "fix`plan", order: "relevance", limit: 10 }),
    );
    expect(backtickQuery.entries.map(({ sessionId }) => sessionId)).toEqual(["chat:backtick"]);

    // Punctuation-only queries match only literal substrings and never return unrelated sessions.
    const onlyCaret = await run(
      d.search({ workspaceId: "ws", query: "^", order: "relevance", limit: 10 }),
    );
    expect(onlyCaret.entries.map(({ sessionId }) => sessionId)).toEqual(["chat:caret"]);

    const onlyBacktick = await run(
      d.search({ workspaceId: "ws", query: "`", order: "relevance", limit: 10 }),
    );
    expect(onlyBacktick.entries.map(({ sessionId }) => sessionId)).toEqual(["chat:backtick"]);

    const onlyMiddot = await run(
      d.search({ workspaceId: "ws", query: "·", order: "relevance", limit: 10 }),
    );
    expect(onlyMiddot.entries.map(({ sessionId }) => sessionId)).toEqual([
      "task:odt-1:b1",
      "task:odt-2:p1",
    ]);

    // Non-empty punctuation-only query with no literal match returns no sessions.
    const unmatchedCaret = await run(
      d.search({ workspaceId: "ws", query: "^^", order: "relevance", limit: 10 }),
    );
    expect(unmatchedCaret.entries).toEqual([]);

    // Non-empty query composed solely of combining marks folds to empty and returns no sessions.
    const combiningOnly = await run(
      d.search({ workspaceId: "ws", query: "\u0301", order: "relevance", limit: 10 }),
    );
    expect(combiningOnly.entries).toEqual([]);

    // Combining diacritics on accented characters still strip cleanly for matching.
    for (const query of ["resume", "naive", "facade", "angstrom"]) {
      const accented = await run(
        d.search({ workspaceId: "ws", query, order: "relevance", limit: 10 }),
      );
      expect(accented.entries.map(({ sessionId }) => sessionId)).toEqual(["chat:accents"]);
    }

    // Greek final sigma folds to sigma so uppercase `ΟΣ` matches `ος`.
    const greekSigma = await run(
      d.search({ workspaceId: "ws", query: "ΟΣ", order: "relevance", limit: 10 }),
    );
    expect(greekSigma.entries.map(({ sessionId }) => sessionId)).toEqual([
      "chat:greek-final-sigma",
    ]);
  });

  test("assigns chronological roleSessionNumber, parentShortTitle, and inCurrentContext only on Tier 0 entries", async () => {
    const parentRef = {
      kind: "task_session" as const,
      workspaceId: "ws",
      taskId: "odt-1",
      role: "spec",
      first: native("spec-2"),
    };
    const d = createTestDirectory({
      listTaskReferences: () =>
        Effect.succeed([
          { id: "odt-1", title: "Add Facebook login" },
          { id: "odt-2", title: "Add Github login" },
        ]),
      listTaskSessions: () =>
        Effect.succeed([
          {
            taskId: "odt-1",
            agentSessions: [
              record("spec-2", "spec", "2026-11-02T00:00:00Z"),
              record("spec-1", "spec", "2026-11-01T00:00:00Z"),
              record("plan-1", "planner", "2026-11-03T00:00:00Z"),
              record("build-1", "build", "2026-11-04T00:00:00Z"),
            ],
          },
          {
            taskId: "odt-2",
            agentSessions: [record("other-spec", "spec", "2026-11-05T00:00:00Z")],
          },
        ]),
      listSideChats: () =>
        Effect.succeed([
          {
            kind: "task_session",
            id: "side-spec-2",
            used: true,
            readOnly: false,
            title: "Check OAuth scopes",
            parent: parentRef,
            records: [record("side-ext", "spec", "2026-11-06T00:00:00Z")],
          },
        ]),
      roleLabels: () =>
        Effect.succeed(
          new Map([
            ["spec", "Spec"],
            ["planner", "Planner"],
            ["build", "Builder"],
          ]),
        ),
    });

    // Empty relevance query with task context marks only Tier 0 entries with `inCurrentContext: true`
    // and numbers multiple Spec sessions chronologically (`Spec #1`, `Spec #2`) plus `parentShortTitle`.
    const result = await run(
      d.search({
        workspaceId: "ws",
        query: "",
        context: { kind: "task", taskId: "odt-1", externalSessionId: "build-1" },
        includeSideChats: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(
      result.entries.map((entry) => ({
        sessionId: entry.sessionId,
        roleLabel: entry.roleLabel,
        roleSessionNumber: entry.roleSessionNumber,
        parentShortTitle: entry.sideChat?.parentShortTitle,
        inCurrentContext: entry.inCurrentContext,
      })),
    ).toEqual([
      {
        sessionId: "task:odt-1:side-ext",
        roleLabel: "Spec",
        roleSessionNumber: undefined,
        parentShortTitle: "Spec #2",
        inCurrentContext: true,
      },
      {
        sessionId: "task:odt-1:plan-1",
        roleLabel: "Planner",
        roleSessionNumber: 1,
        parentShortTitle: undefined,
        inCurrentContext: true,
      },
      {
        sessionId: "task:odt-1:spec-2",
        roleLabel: "Spec",
        roleSessionNumber: 2,
        parentShortTitle: undefined,
        inCurrentContext: true,
      },
      {
        sessionId: "task:odt-1:spec-1",
        roleLabel: "Spec",
        roleSessionNumber: 1,
        parentShortTitle: undefined,
        inCurrentContext: true,
      },
      {
        sessionId: "task:odt-2:other-spec",
        roleLabel: "Spec",
        roleSessionNumber: 1,
        parentShortTitle: undefined,
        inCurrentContext: undefined,
      },
    ]);

    // Typing `spec #2` matches `Spec #2` directly.
    const byNumber = await run(
      d.search({
        workspaceId: "ws",
        query: "spec #2",
        context: { kind: "task", taskId: "odt-1", externalSessionId: "build-1" },
        includeSideChats: true,
        order: "relevance",
        limit: 10,
      }),
    );
    expect(byNumber.entries.map(({ sessionId }) => sessionId)).toEqual(["task:odt-1:spec-2"]);
  });

  test("keeps role session numbers aligned with task lists across handoff chains", async () => {
    const specA = record("spec-a", "spec", "2026-11-01T00:00:00Z");
    const specB = record("spec-b", "spec", "2026-11-02T00:00:00Z");
    const specC = record("spec-c", "spec", "2026-11-03T00:00:00Z", {
      links: [
        {
          runnerId: TEST_RUNNER_ID,
          from: native("spec-a"),
          to: native("spec-c"),
          firstMessageId: "m-1",
          partialHistory: false,
        },
      ],
    });
    const d = createTestDirectory({
      listTaskReferences: () => Effect.succeed([{ id: "odt-1", title: "Add login" }]),
      listTaskSessions: () =>
        Effect.succeed([{ taskId: "odt-1", agentSessions: [specA, specB, specC] }]),
      listActiveChats: () => Effect.succeed([]),
      roleLabels: () => Effect.succeed(new Map([["spec", "Spec"]])),
    });

    const all = await run(
      d.search({
        workspaceId: "ws",
        query: "",
        context: { kind: "task", taskId: "odt-1" },
        order: "relevance",
        limit: 10,
      }),
    );
    expect(
      all.entries.map(({ sessionId, roleSessionNumber }) => ({ sessionId, roleSessionNumber })),
    ).toEqual([
      { sessionId: "task:odt-1:spec-c", roleSessionNumber: 3 },
      { sessionId: "task:odt-1:spec-b", roleSessionNumber: 2 },
    ]);

    const searchSpec2 = await run(
      d.search({
        workspaceId: "ws",
        query: "spec #2",
        context: { kind: "task", taskId: "odt-1" },
        order: "relevance",
        limit: 10,
      }),
    );
    expect(searchSpec2.entries.map(({ sessionId }) => sessionId)).toEqual(["task:odt-1:spec-b"]);
  });
});
