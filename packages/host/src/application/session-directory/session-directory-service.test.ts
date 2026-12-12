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
import { createSessionDirectory } from "./session-directory-service";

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

  test("searches every workspace, the sessions of the own workspace first", async () => {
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
      ["other", "Other", "Login plan"],
      ["ws", "Main", "Fix login bug · Builder"],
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
});
