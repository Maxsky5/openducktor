import { describe, expect, test } from "bun:test";
import type {
  AgentChatRef,
  AgentSessionRecord,
  SessionSnooze,
  SideChat,
  WorkspaceSession,
} from "@openducktor/contracts";
import type {
  WorkspaceSessionFault,
  WorkspaceSessionLiveFacts,
  WorkspaceLiveStates,
  WorkspaceSessionLiveState,
} from "../../workspace-activity/workspace-activity-state";
import { agentSessionIdentityKey, handoffNativeSessionOf } from "../../lib/agent-session-identity";
import { createTaskCardFixture } from "../../test-support/shared-test-fixtures";
import {
  readySessionNavigationRead as ready,
  sessionLiveFacts as facts,
} from "../../test-support/session-navigation-fixtures";
import {
  buildSessionNavigationModel,
  isSessionGroupFolded,
  scopeSessionNavigationModel,
  type SessionNavigationEntry,
  type SessionNavigationRead,
  type SessionNavigationWorkspace,
  type SessionNavigationWorkspaceSources,
} from "./session-navigation-read-model";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixtures";
import { agentSessionRecordFixture } from "../../test-support/agent-session-record-fixture";
import {
  TEST_RUNNER_ID,
  testTwoRunnerWorkspace,
  testWorkspaceRecordCheckouts,
} from "../../test-support/runner-fixture";

const workspace = (workspaceId = "alpha"): SessionNavigationWorkspace => ({
  workspaceId,
  workspaceName: `Workspace ${workspaceId}`,
  checkouts: testWorkspaceRecordCheckouts(`/repos/${workspaceId}`),
  abbreviation: null,
  tileColor: null,
  iconDataUrl: null,
});

const record = (
  externalSessionId: string,
  overrides: Partial<AgentSessionRecord> = {},
): AgentSessionRecord =>
  agentSessionRecordFixture(externalSessionId, {
    runtimeKind: "codex",
    workingDirectory: "/repos/alpha",
    startedAt: "2026-09-30T08:00:00.000Z",
    ...overrides,
  });

const chat = (id: string, overrides: Partial<WorkspaceSession> = {}): WorkspaceSession =>
  workspaceSessionRecord(id, {
    createdAt: Date.parse("2026-09-30T07:00:00.000Z"),
    updatedAt: Date.parse("2026-09-30T07:00:00.000Z"),
    ...overrides,
  });

const key = (externalSessionId: string, workingDirectory = "/repos/alpha") =>
  agentSessionIdentityKey({
    runnerId: TEST_RUNNER_ID,
    externalSessionId,
    runtimeKind: "codex",
    workingDirectory,
  });

const liveReady = (
  entries: [string, WorkspaceSessionLiveFacts][] = [],
  faults: [string, WorkspaceSessionFault][] = [],
): Extract<WorkspaceSessionLiveState, { kind: "ready" }> => ({
  kind: "ready",
  sessions: new Map(entries),
  faults: new Map(faults),
});

/** The live states of a workspace whose sessions all belong to the test runner. */
const ownLive = (live: WorkspaceSessionLiveState): WorkspaceLiveStates =>
  new Map([[TEST_RUNNER_ID, live]]);

const statusReadFailure = (message: string): WorkspaceSessionFault => ({
  message,
  statusUnavailable: true,
});

const sources = ({
  tasks = [],
  sessionsByTask = {},
  chats = [],
  live = liveReady(),
  owner = workspace(),
  snoozes,
}: {
  tasks?: TaskCard[];
  sessionsByTask?: Record<string, SessionNavigationRead<AgentSessionRecord[]>>;
  chats?: WorkspaceSession[];
  live?: WorkspaceSessionLiveState;
  owner?: SessionNavigationWorkspace;
  snoozes?: SessionSnooze[];
}): SessionNavigationWorkspaceSources => {
  const input: SessionNavigationWorkspaceSources = {
    workspace: owner,
    tasks: ready(tasks),
    taskSessions: new Map(Object.entries(sessionsByTask)),
    workspaceSessions: ready(chats),
    live: ownLive(live),
  };
  if (snoozes) input.snoozes = ready(snoozes);
  return input;
};

const chatRef = (sessionId: string): AgentChatRef => ({
  kind: "workspace_session",
  workspaceId: "alpha",
  sessionId,
});

const taskChatRef = (first: AgentSessionRecord, taskId = "task-1"): AgentChatRef => ({
  kind: "task_session",
  workspaceId: "alpha",
  taskId,
  role: first.role,
  first: handoffNativeSessionOf(first),
});

const snooze = (chat: AgentChatRef, wakeAt: number | null, snoozedAt = 1): SessionSnooze => ({
  chat,
  snoozedAt,
  wakeAt,
});

const groupKeys = (entries: readonly SessionNavigationEntry[]) => entries.map((entry) => entry.key);

/** The group keys of a model. Snoozed shows only when a case has a snoozed entry. */
const groupsOf = (model: ReturnType<typeof buildSessionNavigationModel>) =>
  Object.fromEntries(
    model.groups
      .filter((group) => group.id !== "snoozed" || group.entries.length > 0)
      .map((group) => [group.id, groupKeys(group.entries)]),
  );

describe("Task grouping", () => {
  test.each([
    { activityState: "running", needs: [], running: ["older"] },
    { activityState: "waiting_input", needs: ["older"], running: [] },
    { activityState: "idle", needs: ["latest"], running: [] },
    { activityState: "error", needs: ["latest"], running: [] },
  ] as const)(
    "shows blocked attention only without active task sessions: $activityState",
    ({ activityState, needs, running }) => {
      const input = sources({
        tasks: [createTaskCardFixture({ id: "task-1", status: "blocked" })],
        sessionsByTask: {
          "task-1": ready([
            record("older", { startedAt: "2026-09-29T08:00:00.000Z" }),
            record("latest", { role: "qa" }),
          ]),
        },
        live: liveReady([
          [
            key("older"),
            facts({ activityState, pendingQuestion: activityState === "waiting_input" }),
          ],
        ]),
      });
      const model = buildSessionNavigationModel([input], "task");
      expect(groupsOf(model)).toEqual({
        needs_you: needs.map((id) => `task_session:alpha:${key(id)}`),
        running: running.map((id) => `task_session:alpha:${key(id)}`),
        recent: [],
      });
      expect(model.entryCount).toBe(1);
    },
  );

  test("marks the most recently active role session of a blocked task", () => {
    const input = sources({
      tasks: [createTaskCardFixture({ id: "task-1", status: "blocked" })],
      sessionsByTask: {
        "task-1": ready([
          record("builder", {
            role: "build",
            startedAt: "2026-09-29T08:00:00.000Z",
            lastActivityAt: Date.parse("2026-09-30T12:00:00.000Z"),
          }),
          record("spec", {
            role: "spec",
            startedAt: "2026-09-30T10:00:00.000Z",
            lastActivityAt: Date.parse("2026-09-30T09:00:00.000Z"),
          }),
        ]),
      },
    });
    expect(groupsOf(buildSessionNavigationModel([input], "task"))).toEqual({
      needs_you: [`task_session:alpha:${key("builder")}`],
      running: [],
      recent: [],
    });
  });

  test.each([
    { kind: "unknown" },
    {
      ...liveReady([[key("older"), facts({ activityState: "running" })]]),
      kind: "unavailable",
      reason: "Live stream closed.",
    },
    liveReady([
      [
        key("older"),
        facts({ activityState: "running", statusUnavailableReason: "Session refresh failed." }),
      ],
    ]),
    liveReady(
      [[key("older"), facts({ activityState: "running" })]],
      [[key("older"), statusReadFailure("Session refresh failed.")]],
    ),
  ] satisfies WorkspaceSessionLiveState[])(
    "keeps blocked attention when active status is unconfirmed: %j",
    (live) => {
      const model = buildSessionNavigationModel(
        [
          sources({
            tasks: [createTaskCardFixture({ id: "task-1", status: "blocked" })],
            sessionsByTask: {
              "task-1": ready([
                record("older", { startedAt: "2026-09-29T08:00:00.000Z" }),
                record("latest", { role: "qa" }),
              ]),
            },
            live,
          }),
        ],
        "task",
      );
      expect(groupsOf(model)).toEqual({
        needs_you: [`task_session:alpha:${key("latest")}`],
        running: [],
        recent: [],
      });
    },
  );

  test("restores confirmed activity after a status fault clears", () => {
    const input = sources({
      tasks: [createTaskCardFixture({ id: "task-1", status: "blocked" })],
      sessionsByTask: { "task-1": ready([record("busy")]) },
      live: liveReady(
        [[key("busy"), facts({ activityState: "running" })]],
        [[key("busy"), statusReadFailure("Session refresh failed.")]],
      ),
    });
    const failed = buildSessionNavigationModel([input], "task");
    expect(groupsOf(failed)).toEqual({
      needs_you: [`task_session:alpha:${key("busy")}`],
      running: [],
      recent: [],
    });
    expect(failed.groups[0]?.entries[0]?.status).toEqual({
      kind: "unavailable",
      reason: "Session refresh failed.",
    });

    for (const faults of [
      [],
      [[key("busy"), { message: "Title update failed.", statusUnavailable: false }]],
    ] satisfies [string, WorkspaceSessionFault][][]) {
      const recovered = buildSessionNavigationModel(
        [
          {
            ...input,
            live: ownLive(liveReady([[key("busy"), facts({ activityState: "running" })]], faults)),
          },
        ],
        "task",
      );
      expect(groupsOf(recovered)).toEqual({
        needs_you: [],
        running: [`task_session:alpha:${key("busy")}`],
        recent: [],
      });
      expect(recovered.groups[1]?.entries[0]?.status).toEqual({ kind: "running" });
    }
  });

  test("uses stored activity to pick an older role session after restart", () => {
    const input = sources({
      tasks: [createTaskCardFixture({ id: "task-1", status: "human_review" })],
      sessionsByTask: {
        "task-1": ready([
          record("builder", {
            startedAt: "2026-09-30T08:00:00.000Z",
            lastActivityAt: Date.parse("2026-09-30T13:00:00.000Z"),
          }),
          record("qa", { role: "qa", startedAt: "2026-09-30T10:00:00.000Z" }),
        ]),
      },
    });
    const grouped = buildSessionNavigationModel([input], "task");
    expect(groupsOf(grouped)).toEqual({
      needs_you: [],
      running: [],
      recent: [`task_session:alpha:${key("builder")}`],
    });
  });

  test.each([
    {
      ids: ["old-idle", "new-idle"],
      asking: [],
      running: [],
      needs: [],
      working: [],
      recent: ["old-idle"],
    },
    {
      ids: ["old-running", "new-running", "new-idle"],
      asking: [],
      running: ["old-running", "new-running"],
      needs: [],
      working: ["new-running"],
      recent: [],
    },
    {
      ids: ["question", "old-idle", "new-idle"],
      asking: ["question"],
      running: [],
      needs: ["question"],
      working: [],
      recent: [],
    },
    {
      ids: ["question", "permission", "old-running", "new-running", "new-idle"],
      asking: ["question", "permission"],
      running: ["old-running", "new-running"],
      needs: ["question", "permission"],
      working: ["new-running"],
      recent: [],
    },
  ] as const)(
    "keeps input requests and one current session: $ids",
    ({ ids, asking, running, needs, working, recent }) => {
      const records = {
        "old-idle": record("old-idle", {
          startedAt: "2026-09-30T06:00:00.000Z",
          lastActivityAt: Date.parse("2026-09-30T13:00:00.000Z"),
        }),
        "new-idle": record("new-idle", { startedAt: "2026-09-30T10:00:00.000Z" }),
        "old-running": record("old-running", {
          startedAt: "2026-09-30T08:00:00.000Z",
          lastActivityAt: Date.parse("2026-09-30T13:00:00.000Z"),
        }),
        "new-running": record("new-running", { startedAt: "2026-09-30T09:00:00.000Z" }),
        question: record("question", { startedAt: "2026-09-30T11:00:00.000Z" }),
        permission: record("permission", { startedAt: "2026-09-30T12:00:00.000Z" }),
      };
      const input = sources({
        tasks: [createTaskCardFixture({ id: "task-1", status: "in_progress" })],
        sessionsByTask: { "task-1": ready(ids.map((id) => records[id])) },
        live: liveReady([
          ...asking.map((id): [string, WorkspaceSessionLiveFacts] => [
            key(id),
            facts({
              activityState: "running",
              pendingQuestion: id === "question",
              pendingPermission: id === "permission",
            }),
          ]),
          ...running.map((id): [string, WorkspaceSessionLiveFacts] => [
            key(id),
            facts({
              activityState: "running",
            }),
          ]),
          [key("old-idle"), facts()],
        ]),
      });
      const model = buildSessionNavigationModel([input], "task");
      const sessionIds = (group: string) =>
        model.groups
          .find((candidate) => candidate.id === group)
          ?.entries.map((entry) =>
            entry.target.kind === "task_session" ? entry.target.identity.externalSessionId : null,
          )
          .sort();
      expect(sessionIds("needs_you")).toEqual([...needs].sort());
      expect(sessionIds("running")).toEqual([...working]);
      expect(sessionIds("recent")).toEqual([...recent]);
      expect(model.entryCount).toBe(needs.length + working.length + recent.length);
    },
  );

  test("groups by task within each workspace, keeps workspace chats separate, and uses task grouping by default", () => {
    const inputs = ["alpha", "beta"].map((id) =>
      sources({
        owner: workspace(id),
        tasks: [createTaskCardFixture({ id: "same-task" })],
        sessionsByTask: {
          "same-task": ready([
            record("first", {
              workingDirectory: `/repos/${id}`,
              startedAt: "2026-09-30T07:00:00.000Z",
            }),
            record("last", {
              workingDirectory: `/repos/${id}`,
              startedAt: "2026-09-30T08:00:00.000Z",
            }),
          ]),
        },
        chats: [chat("one"), chat("two")],
      }),
    );
    const model = buildSessionNavigationModel(inputs);
    const entries = model.groups.flatMap((group) => group.entries);
    expect(model.entryCount).toBe(6);
    expect(
      entries
        .filter((entry) => entry.target.kind === "task_session")
        .map((entry) => [
          entry.workspace.workspaceId,
          entry.target.kind === "task_session" && entry.target.identity.externalSessionId,
        ])
        .sort(),
    ).toEqual([
      ["alpha", "last"],
      ["beta", "last"],
    ]);
    expect(entries.filter((entry) => entry.target.kind === "workspace_session")).toHaveLength(4);
  });
});

test("Snoozed starts folded and the other groups start open, until the user toggles them", () => {
  expect(isSessionGroupFolded("snoozed", false)).toBe(true);
  expect(isSessionGroupFolded("snoozed", true)).toBe(false);
  expect(isSessionGroupFolded("recent", false)).toBe(false);
  expect(isSessionGroupFolded("recent", true)).toBe(true);
});

describe("scopeSessionNavigationModel", () => {
  test("keeps the entries of one workspace in their groups, order, and objects", () => {
    const beta = workspace("beta");
    const model = buildSessionNavigationModel(
      [
        sources({
          chats: [chat("alpha-running"), chat("alpha-idle")],
          live: liveReady([[key("native-alpha-running"), facts({ activityState: "running" })]]),
        }),
        {
          ...sources({ owner: beta, chats: [chat("beta-idle")] }),
          tasks: { status: "loading" },
        },
      ],
      "none",
    );

    const alpha = scopeSessionNavigationModel(model, "alpha");
    expect(groupsOf(alpha)).toEqual({
      needs_you: [],
      running: ["workspace_session:alpha:alpha-running"],
      recent: ["workspace_session:alpha:alpha-idle"],
    });
    expect(alpha.groups[1]?.entries[0]).toBe(model.groups[1]?.entries[0]);
    expect(alpha.entryCount).toBe(2);
    expect(alpha.isLoading).toBe(false);
    expect(scopeSessionNavigationModel(model, "beta").isLoading).toBe(true);
    expect(scopeSessionNavigationModel(model, null)).toMatchObject({
      entryCount: 0,
      isLoading: false,
    });
  });
});

describe("live status readiness", () => {
  test("names the workspaces whose live status has not arrived yet", () => {
    const beta = workspace("beta");
    const model = buildSessionNavigationModel(
      [
        sources({ chats: [chat("alpha-idle")], live: { kind: "unknown" } }),
        sources({ owner: beta, chats: [chat("beta-idle")] }),
      ],
      "none",
    );

    expect(model.liveLoadingWorkspaceIds).toEqual(["alpha"]);
    expect(model.isLoading).toBe(false);
    expect(scopeSessionNavigationModel(model, "alpha").liveLoadingWorkspaceIds).toEqual(["alpha"]);
    expect(scopeSessionNavigationModel(model, "beta").liveLoadingWorkspaceIds).toEqual([]);
  });

  test("waits for each online runner of a workspace, and not for an offline one", () => {
    const loading = (other: WorkspaceSessionLiveState) =>
      buildSessionNavigationModel(
        [{ ...sources({}), live: new Map([...ownLive(liveReady()), ["other", other]]) }],
        "none",
      ).liveLoadingWorkspaceIds;
    const offline: WorkspaceSessionLiveState = {
      kind: "unavailable",
      reason: "Runner offline.",
      offline: true,
      sessions: new Map(),
      faults: new Map(),
    };

    expect(loading({ kind: "unknown" })).toEqual(["alpha"]);
    expect(loading(offline)).toEqual([]);
  });
});

describe("buildSessionNavigationModel", () => {
  test.each(["task", "none"] as const)(
    "keeps running task and workspace sessions in start order as activity changes: %s",
    (grouping) => {
      const dayStart = Date.parse("2026-09-30T00:00:00.000Z");
      const at = (hours: number) => dayStart + hours * 60 * 60 * 1000;
      const taskKey = `task_session:alpha:${key("working")}`;
      const alphaKey = "workspace_session:alpha:chat";
      const betaKey = "workspace_session:beta:chat";
      const snapshots = [
        { task: 8, alpha: 7, beta: 7, recent: [taskKey, alphaKey, betaKey] },
        { task: 9, alpha: 10, beta: 11, recent: [betaKey, alphaKey, taskKey] },
        { task: 12, alpha: 10, beta: 11, recent: [taskKey, betaKey, alphaKey] },
      ];
      for (const activity of snapshots) {
        const inputs = [
          sources({
            tasks: [createTaskCardFixture({ id: "task-1", status: "in_progress" })],
            sessionsByTask: {
              "task-1": ready([record("working", { lastActivityAt: at(activity.task) })]),
            },
            chats: [chat("chat", { lastActivityAt: at(activity.alpha) })],
            live: liveReady([
              [key("working"), facts({ activityState: "running" })],
              [key("native-chat"), facts({ activityState: "running" })],
            ]),
          }),
          sources({
            owner: workspace("beta"),
            chats: [chat("chat", { lastActivityAt: at(activity.beta) })],
            live: liveReady([[key("native-chat"), facts({ activityState: "starting" })]]),
          }),
        ];
        for (const ordered of [inputs, [...inputs].reverse()]) {
          const running = buildSessionNavigationModel(ordered, grouping).groups[1]?.entries ?? [];
          expect(groupKeys(running)).toEqual([taskKey, alphaKey, betaKey]);
          expect(running.map((entry) => entry.time)).toEqual([
            { kind: "activity", at: at(activity.task) },
            { kind: "activity", at: at(activity.alpha) },
            { kind: "activity", at: at(activity.beta) },
          ]);
        }
        const settled = inputs.map((input) => ({ ...input, live: ownLive(liveReady()) }));
        const recent = buildSessionNavigationModel(settled, grouping).groups[2]?.entries ?? [];
        expect(groupKeys(recent)).toEqual(activity.recent);
      }
    },
  );

  test("keeps the same running task session selected when another running role reports activity", () => {
    const olderSession = record("older", { startedAt: "2026-09-30T07:00:00.000Z" });
    const newerSession = record("newer", { role: "qa" });
    const input = sources({
      tasks: [createTaskCardFixture({ id: "task-1", status: "in_progress" })],
      sessionsByTask: { "task-1": ready([olderSession, newerSession]) },
      live: liveReady([
        [key("older"), facts({ activityState: "running" })],
        [key("newer"), facts({ activityState: "running" })],
      ]),
    });
    expect(groupsOf(buildSessionNavigationModel([input], "task")).running).toEqual([
      `task_session:alpha:${key("newer")}`,
    ]);
    const updated = {
      ...input,
      taskSessions: new Map([
        [
          "task-1",
          ready([
            {
              ...olderSession,
              lastActivityAt: Date.parse("2026-09-30T10:00:00.000Z"),
            },
            { ...newerSession, lastActivityAt: Date.parse("2026-09-30T09:00:00.000Z") },
          ]),
        ],
      ]),
    };
    expect(groupsOf(buildSessionNavigationModel([updated], "task")).running).toEqual([
      `task_session:alpha:${key("newer")}`,
    ]);
    const settled = buildSessionNavigationModel(
      [{ ...updated, live: ownLive(liveReady()) }],
      "task",
    );
    expect(groupsOf(settled).recent).toEqual([`task_session:alpha:${key("older")}`]);
  });

  test("removes all sessions of a closed task from every group and restores them when reopened", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress" });
    const input = sources({
      tasks: [task],
      sessionsByTask: {
        "task-1": ready([record("asking"), record("working"), record("idle")]),
      },
      chats: [chat("keep")],
      live: liveReady([
        [key("asking"), facts({ activityState: "waiting_input", pendingQuestion: true })],
        [key("working"), facts({ activityState: "running" })],
      ]),
    });
    const before = buildSessionNavigationModel([input], "none");
    expect(before.groups.map((group) => group.entries.length)).toEqual([1, 1, 2, 0]);

    const closed = buildSessionNavigationModel(
      [{ ...input, tasks: ready([createTaskCardFixture({ ...task, status: "closed" })]) }],
      "none",
    );
    expect(groupsOf(closed)).toEqual({
      needs_you: [],
      running: [],
      recent: ["workspace_session:alpha:keep"],
    });
    expect(closed.entryCount).toBe(1);
    expect(groupsOf(buildSessionNavigationModel([input], "none"))).toEqual(groupsOf(before));
  });

  test("puts each entry in one group with Needs you before Running before Recent", () => {
    const task = createTaskCardFixture({
      id: "task-1",
      title: "Import tasks",
      status: "in_progress",
    });
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: {
            "task-1": ready([
              record("asking"),
              record("working", { role: "qa" }),
              record("done", { role: "planner" }),
            ]),
          },
          chats: [chat("permission"), chat("running"), chat("idle")],
          live: liveReady([
            [key("asking"), facts({ activityState: "waiting_input", pendingQuestion: true })],
            [key("working"), facts({ activityState: "running" })],
            [
              key("native-permission"),
              facts({ activityState: "waiting_input", pendingPermission: true }),
            ],
            [key("native-running"), facts({ activityState: "starting" })],
          ]),
        }),
      ],
      "none",
    );

    expect(model.groups.map((group) => group.id)).toEqual([
      "needs_you",
      "running",
      "recent",
      "snoozed",
    ]);
    expect(groupsOf(model)).toEqual({
      needs_you: [`task_session:alpha:${key("asking")}`, "workspace_session:alpha:permission"],
      running: [`task_session:alpha:${key("working")}`, "workspace_session:alpha:running"],
      recent: [`task_session:alpha:${key("done")}`, "workspace_session:alpha:idle"],
    });
    expect(model.entryCount).toBe(6);
    const [asking] = model.groups[0]?.entries ?? [];
    expect(asking).toMatchObject({
      target: { kind: "task_session", workspaceId: "alpha", role: "build" },
      title: "Import tasks",
      runtimeKind: "codex",
      workflowTone: "waiting_input",
      attention: ["question"],
    });
  });

  test("keeps a chat that waits on background tasks in Running, in the Background style", () => {
    const model = buildSessionNavigationModel(
      [
        sources({
          chats: [chat("waiting")],
          live: liveReady([
            [key("native-waiting"), facts({ activityState: "running", waitingOnBackground: true })],
          ]),
        }),
      ],
      "none",
    );

    expect(groupsOf(model).running).toEqual(["workspace_session:alpha:waiting"]);
    expect(model.groups[1]?.entries[0]?.status).toEqual({
      kind: "running",
      waitingOnBackground: true,
    });
  });

  test("keeps saved runtimes and role completion when live status is unavailable", () => {
    const completed = { required: true, canSkip: false, available: true, completed: true };
    const task = createTaskCardFixture({
      id: "finished",
      status: "human_review",
      agentWorkflows: {
        spec: { ...completed },
        planner: { ...completed },
        build: { ...completed },
        qa: { ...completed },
      },
    });
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: {
            finished: ready([
              record("spec", { role: "spec", runtimeKind: "opencode" }),
              record("plan", { role: "planner", runtimeKind: "codex" }),
              record("build", { role: "build", runtimeKind: "claude" }),
              record("qa", { role: "qa", runtimeKind: "opencode" }),
            ]),
          },
          chats: [chat("claude", { runtimeKind: "claude" })],
          live: {
            kind: "unavailable",
            reason: "Stream closed.",
            sessions: new Map(),
            faults: new Map(),
          },
        }),
      ],
      "none",
    );

    const entries = model.groups.flatMap((group) => group.entries);
    for (const [role, runtimeKind] of [
      ["spec", "opencode"],
      ["planner", "codex"],
      ["build", "claude"],
      ["qa", "opencode"],
    ] as const) {
      expect(entries).toContainEqual(
        expect.objectContaining({
          target: expect.objectContaining({ kind: "task_session", role }),
          runtimeKind,
          workflowTone: "done",
          status: { kind: "unavailable", reason: "Stream closed." },
        }),
      );
    }
    expect(entries).toContainEqual(
      expect.objectContaining({
        target: { kind: "workspace_session", workspaceId: "alpha", sessionId: "claude" },
        runtimeKind: "claude",
        workflowTone: null,
      }),
    );
  });

  test("keeps permission attention without blocked attention while a task session is active", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "blocked" });
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: {
            "task-1": ready([
              record("older", { startedAt: "2026-09-29T08:00:00.000Z" }),
              record("latest", { role: "qa", startedAt: "2026-09-30T08:00:00.000Z" }),
            ]),
          },
          live: liveReady([
            [key("latest"), facts({ activityState: "waiting_input", pendingPermission: true })],
          ]),
        }),
      ],
      "none",
    );

    expect(model.groups[0]?.entries).toEqual([
      expect.objectContaining({
        key: `task_session:alpha:${key("latest")}`,
        attention: ["permission"],
      }),
    ]);
    expect(groupsOf(model).recent).toEqual([`task_session:alpha:${key("older")}`]);
  });

  test("adds a sessionless blocked task only after its session read succeeds empty", () => {
    const blocked = createTaskCardFixture({
      id: "blocked",
      title: "Resolve CI",
      status: "blocked",
    });
    const loading = createTaskCardFixture({ id: "loading", status: "blocked" });
    const failed = createTaskCardFixture({ id: "failed", status: "blocked" });
    const open = createTaskCardFixture({ id: "open", status: "open" });
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [blocked, loading, failed, open],
          sessionsByTask: {
            blocked: ready([]),
            loading: { status: "loading" },
            failed: { status: "error", message: "Session records are unavailable." },
            open: ready([]),
          },
        }),
      ],
      "none",
    );

    expect(model.groups[0]?.entries).toEqual([
      expect.objectContaining({
        target: { kind: "task", workspaceId: "alpha", taskId: "blocked", role: null },
        key: "task:alpha:blocked",
        title: "Resolve CI",
        runtimeKind: null,
        workflowTone: null,
        attention: ["blocked"],
        time: { kind: "none" },
        chat: null,
        snooze: null,
      }),
    ]);
    expect(model.entryCount).toBe(1);
    expect(model.isLoading).toBe(true);
    expect(model.issues).toEqual([
      {
        workspace: workspace(),
        source: "task_sessions",
        message: "Session records are unavailable.",
      },
    ]);
  });

  test("does not add a sessionless blocked task from an empty list whose refresh failed", () => {
    const blocked = createTaskCardFixture({ id: "blocked", status: "blocked" });
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [blocked],
          sessionsByTask: {
            blocked: { status: "ready", data: [], refreshError: "Session records are locked." },
          },
        }),
      ],
      "none",
    );

    expect(model.entryCount).toBe(0);
    expect(model.issues).toEqual([
      { workspace: workspace(), source: "task_sessions", message: "Session records are locked." },
    ]);
  });

  test("orders by saved activity and uses creation dates for legacy records", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "human_review" });
    const savedTime = Date.parse("2026-09-30T09:00:00.000Z");
    const recentTime = Date.parse("2026-09-30T11:00:00.000Z");
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: {
            "task-1": ready([
              record("native", {
                startedAt: "2026-09-01T08:00:00.000Z",
                lastActivityAt: savedTime,
              }),
              record("observed", {
                startedAt: "2026-09-01T08:00:00.000Z",
                lastActivityAt: recentTime,
              }),
              record("start-only", { startedAt: "2026-09-30T10:00:00.000Z" }),
            ]),
          },
          chats: [
            chat("chat", { lastActivityAt: Date.parse("2026-09-30T10:30:00.000Z") }),
            chat("legacy", { updatedAt: Date.parse("2026-10-01T12:00:00.000Z") }),
          ],
          live: liveReady([[key("observed"), facts()]]),
        }),
      ],
      "none",
    );

    const recent = model.groups[2]?.entries ?? [];
    expect(groupKeys(recent)).toEqual([
      `task_session:alpha:${key("observed")}`,
      "workspace_session:alpha:chat",
      `task_session:alpha:${key("start-only")}`,
      `task_session:alpha:${key("native")}`,
      "workspace_session:alpha:legacy",
    ]);
    expect(recent[0]?.time).toEqual({ kind: "activity", at: recentTime });
    expect(recent[2]?.time).toEqual({
      kind: "started",
      at: Date.parse("2026-09-30T10:00:00.000Z"),
    });
    expect(recent[4]?.time).toEqual({ kind: "started", at: chat("legacy").createdAt });
  });

  test("keeps known attention but no confirmed running or idle state when live status is lost", () => {
    const model = buildSessionNavigationModel(
      [
        sources({
          chats: [chat("asking"), chat("was-running")],
          live: {
            kind: "unavailable",
            reason: "Live stream closed.",
            faults: new Map(),
            sessions: new Map([
              [
                key("native-asking"),
                facts({ activityState: "waiting_input", pendingQuestion: true }),
              ],
              [key("native-was-running"), facts({ activityState: "running" })],
            ]),
          },
        }),
      ],
      "none",
    );

    expect(groupsOf(model)).toEqual({
      needs_you: ["workspace_session:alpha:asking"],
      running: [],
      recent: ["workspace_session:alpha:was-running"],
    });
    expect(model.groups[2]?.entries[0]?.status).toEqual({
      kind: "unavailable",
      reason: "Live stream closed.",
    });
    expect(model.issues).toEqual([
      { workspace: workspace(), source: "live_status", message: "Live stream closed." },
    ]);
  });

  test("reads the status of each session from its own runner", () => {
    const studio = "00000000-0000-4000-8000-000000000002";
    const chats = [chat("here"), chat("there", { runnerId: studio })];
    const statusesWith = (remote: WorkspaceSessionLiveState) => {
      const owner = { ...workspace(), checkouts: testTwoRunnerWorkspace().checkouts };
      const input = sources({
        chats,
        owner,
        live: liveReady([[key("native-here"), facts({ activityState: "running" })]]),
      });
      input.live = new Map([...input.live!, [studio, remote]]);
      const model = buildSessionNavigationModel([input], "none");
      const statuses = new Map(
        model.groups.flatMap(({ entries }) => entries.map((entry) => [entry.title, entry.status])),
      );
      expect(statuses.get("Chat here")).toEqual({ kind: "running" });
      return { status: statuses.get("Chat there"), issues: model.issues.map((row) => row.message) };
    };
    const lost = { kind: "unavailable" as const, sessions: new Map(), faults: new Map() };
    const reason = "Runner offline. Reconnect Studio to continue.";
    expect(statusesWith({ ...lost, reason, offline: true })).toEqual({
      status: { kind: "unavailable", reason },
      issues: [],
    });
    expect(statusesWith({ kind: "unknown" })).toEqual({ status: { kind: "checking" }, issues: [] });
    expect(statusesWith({ ...lost, reason: "Stream closed." })).toEqual({
      status: { kind: "unavailable", reason: "Stream closed." },
      issues: ["Stream closed."],
    });
  });

  test("keeps a session fault on its entry when the session has no live facts", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress" });
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: { "task-1": ready([record("faulted")]) },
          chats: [chat("faulted-chat")],
          live: liveReady(
            [],
            [
              [key("faulted"), statusReadFailure("Session refresh failed.")],
              [key("native-faulted-chat"), statusReadFailure("Chat refresh failed.")],
            ],
          ),
        }),
      ],
      "none",
    );

    expect(
      model.groups[2]?.entries.map((entry) => [entry.title, entry.status, entry.fault]),
    ).toEqual([
      [
        task.title,
        { kind: "unavailable", reason: "Session refresh failed." },
        "Session refresh failed.",
      ],
      [
        "Chat faulted-chat",
        { kind: "unavailable", reason: "Chat refresh failed." },
        "Chat refresh failed.",
      ],
    ]);
  });

  test("reports unknown status after a failed status read even when an older snapshot stays", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress" });
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: { "task-1": ready([record("stale"), record("asking")]) },
          live: liveReady([
            [
              key("stale"),
              facts({
                activityState: "running",
                statusUnavailableReason: "Session refresh failed.",
              }),
            ],
            [
              key("asking"),
              facts({
                activityState: "waiting_input",
                pendingQuestion: true,
                statusUnavailableReason: "Session refresh failed.",
              }),
            ],
          ]),
        }),
      ],
      "none",
    );

    expect(groupsOf(model)).toEqual({
      needs_you: [`task_session:alpha:${key("asking")}`],
      running: [],
      recent: [`task_session:alpha:${key("stale")}`],
    });
    expect(model.groups[2]?.entries[0]).toMatchObject({
      status: { kind: "unavailable", reason: "Session refresh failed." },
    });
  });

  test("keeps the live status when a session fault does not affect it", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress" });
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: { "task-1": ready([record("busy"), record("idle")]) },
          live: liveReady(
            [[key("busy"), facts({ activityState: "running", fault: "Title update failed." })]],
            [
              [key("busy"), { message: "Title update failed.", statusUnavailable: false }],
              [key("idle"), { message: "Session save failed.", statusUnavailable: false }],
            ],
          ),
        }),
      ],
      "none",
    );

    expect(model.groups[1]?.entries[0]).toMatchObject({
      status: { kind: "running" },
      fault: "Title update failed.",
    });
    expect(model.groups[2]?.entries[0]).toMatchObject({
      status: { kind: "settled", failed: false },
      fault: "Session save failed.",
    });
  });

  test("reports loading live status as a status check", () => {
    const model = buildSessionNavigationModel(
      [sources({ chats: [chat("chat")], live: { kind: "unknown" } })],
      "none",
    );

    expect(model.groups[2]?.entries[0]?.status).toEqual({ kind: "checking" });
    expect(model.issues).toEqual([]);
  });

  test("keeps entries from separate workspaces apart and excludes archived chats", () => {
    const beta = workspace("beta");
    const model = buildSessionNavigationModel(
      [
        sources({ chats: [chat("same"), chat("archived", { archivedAt: 1 })] }),
        sources({ owner: beta, chats: [chat("same")] }),
      ],
      "none",
    );

    expect(groupsOf(model).recent).toEqual([
      "workspace_session:alpha:same",
      "workspace_session:beta:same",
    ]);
  });

  test("keeps the last chats when their refresh fails and reports the failure", () => {
    const model = buildSessionNavigationModel(
      [
        {
          ...sources({}),
          workspaceSessions: {
            status: "ready",
            data: [chat("kept")],
            refreshError: "Chat refresh failed.",
          },
        },
      ],
      "none",
    );

    expect(groupsOf(model).recent).toEqual(["workspace_session:alpha:kept"]);
    expect(model.issues).toEqual([
      { workspace: workspace(), source: "workspace_sessions", message: "Chat refresh failed." },
    ]);
  });

  test("reports failed sources per workspace and keeps the other results", () => {
    const failing: SessionNavigationWorkspaceSources = {
      ...sources({ owner: workspace("beta") }),
      tasks: { status: "error", message: "Task store is locked." },
      workspaceSessions: { status: "error", message: "Chats are unavailable." },
    };
    const model = buildSessionNavigationModel(
      [sources({ chats: [chat("kept")] }), failing],
      "none",
    );

    expect(groupsOf(model).recent).toEqual(["workspace_session:alpha:kept"]);
    expect(model.issues).toEqual([
      { workspace: workspace("beta"), source: "tasks", message: "Task store is locked." },
      {
        workspace: workspace("beta"),
        source: "workspace_sessions",
        message: "Chats are unavailable.",
      },
    ]);
    expect(model.isLoading).toBe(false);
  });

  test("keeps starting drafts and saved starting workspace sessions in Running without idle or untitled flicker", () => {
    const draftKey = "workspace_session_draft:draft-1";
    const startingDraft = {
      id: "draft-1",
      workspaceId: "alpha",
      createdAt: 100,
      updatedAt: 200,
      lifecycle: "retained" as const,
      composer: {
        segments: [{ id: "seg-1", kind: "text" as const, text: "Hello sidebar" }],
        attachments: [],
      },
      options: {
        location: "local_repo_root" as const,
        targetBranch: null,
        worktree: { mode: "from_name" as const, name: "", branchName: null },
        existingWorktreeDirectory: null,
        customAgentRoleId: null,
        selectedModel: null,
      },
    };
    const draftModel = buildSessionNavigationModel(
      [
        {
          ...sources({}),
          workspaceDrafts: [startingDraft],
          workspaceDraftStartups: new Map([
            [
              "draft-1",
              {
                isStarting: true,
                failed: false,
                submittedComposer: null,
              },
            ],
          ]),
        },
      ],
      "none",
    );
    expect(groupsOf(draftModel)).toEqual({
      needs_you: [],
      running: [draftKey],
      recent: [],
    });

    const unboundSaved = chat("saved-1", {
      externalSessionId: null,
      generatedTitle: null,
      manualTitle: null,
    });
    const handedOffModel = buildSessionNavigationModel(
      [
        {
          ...sources({ chats: [unboundSaved] }),
          workspaceStartupSessions: new Map([
            ["saved-1", { title: "Hello sidebar", isStarting: true, originDraftKey: draftKey }],
          ]),
        },
      ],
      "none",
    );
    expect(groupsOf(handedOffModel)).toEqual({
      needs_you: [],
      running: ["workspace_session:alpha:saved-1"],
      recent: [],
    });
    expect(handedOffModel.groups[1]?.entries[0]).toMatchObject({
      title: "Hello sidebar",
      listKey: draftKey,
      status: { kind: "running" },
      context: { kind: "workspace", isStarting: true },
    });
  });
});

test("shows a nested subagent request once on its snoozed root and opens the owner", () => {
  const parent = { kind: "workspace_session", workspaceId: "alpha", sessionId: "parent" } as const;
  const child = { ...parent, sessionId: "child" };
  const input = sources({
    chats: [chat("parent")],
    snoozes: [snooze(parent, null)],
    live: liveReady([[key("native-nested"), facts({ pendingQuestion: true })]]),
  });
  input.subagents = ready([
    {
      kind: "workspace_session",
      title: "A",
      subagentId: "first",
      parent,
      child,
      record: chat("child"),
    },
    {
      kind: "workspace_session",
      title: "B",
      subagentId: "second",
      parent: child,
      child: { ...parent, sessionId: "nested" },
      record: chat("nested"),
    },
  ]);
  const run = {
    runId: "one",
    subagentId: "second",
    title: "B",
    status: "waiting",
    startedAt: "2026-12-01T10:00:00Z",
    waitingFor: ["question"],
    pendingInput: [{ kind: "question", blocking: true, parentCanAnswer: true }],
    model: {
      runtimeKind: "codex",
      runtimeProfileId: "codex",
      providerId: "openai",
      modelId: "gpt",
    },
  } as const;
  input.runs = [
    {
      runnerId: TEST_RUNNER_ID,
      parent: child,
      run: { ...run, waitingFor: [...run.waitingFor], pendingInput: [...run.pendingInput] },
    },
  ];
  const model = buildSessionNavigationModel([input], "none");
  expect(model.entryCount).toBe(1);
  expect(model.groups.find((group) => group.id === "needs_you")?.entries).toMatchObject([
    {
      attention: ["question"],
      attentionChildId: "second",
      snooze: { wakeAt: null },
      title: "Chat parent",
      status: { kind: "running", waitingOnBackground: true },
    },
  ]);
  const failed = {
    ...run,
    status: "failed" as const,
    pendingInput: [],
    waitingFor: [],
    problem: { reason: "Missing model", correction: "Select a different model." },
  };
  const parentEntry = () =>
    buildSessionNavigationModel([input], "none").groups.flatMap((group) => group.entries)[0]!;
  input.live = ownLive(liveReady([[key("native-nested"), facts({ activityState: "error" })]]));
  input.runs = [
    { runnerId: TEST_RUNNER_ID, parent: child, run: { ...failed, delivery: "pending" } },
  ];
  expect(parentEntry()).toMatchObject({ attention: [], fault: "B · Missing model" });
  for (const delivery of ["delivered", "suppressed"] as const) {
    input.runs = [{ runnerId: TEST_RUNNER_ID, parent: child, run: { ...failed, delivery } }];
    expect(parentEntry()).toMatchObject({
      attention: [],
      fault: null,
      status: { kind: "settled", failed: false },
    });
  }
  input.runs = [
    {
      runnerId: TEST_RUNNER_ID,
      parent: child,
      run: { ...failed, subagentId: "unlinked", delivery: "failed" },
    },
  ];
  expect(parentEntry().fault).toBe("B · Delivery failed");
  input.runs = [
    {
      runnerId: TEST_RUNNER_ID,
      parent: child,
      run: { ...failed, subagentId: "unlinked", delivery: "delivered" },
    },
  ];
  expect(parentEntry().fault).toBeNull();
});

test.each(["unknown", "failed", "sending"] as const)(
  "a later run leaves an earlier %s delivery visible until it settles",
  (delivery) => {
    const parent = {
      kind: "workspace_session",
      workspaceId: "alpha",
      sessionId: "parent",
    } as const;
    const input = sources({ chats: [chat("parent")], live: liveReady() });
    const common = {
      subagentId: "worker",
      title: "Review",
      status: "succeeded" as const,
      model: {
        runtimeKind: "codex" as const,
        runtimeProfileId: "codex",
        providerId: "openai",
        modelId: "gpt",
      },
      pendingInput: [],
      waitingFor: [],
    };
    const first = { ...common, runId: "first", startedAt: "2026-12-01T10:00:00Z" };
    const second = {
      ...common,
      runId: "second",
      startedAt: "2026-12-01T10:01:00Z",
      delivery: "delivered" as const,
    };
    input.runs = [
      {
        runnerId: TEST_RUNNER_ID,
        parent,
        run: {
          ...first,
          delivery,
          ...(delivery === "unknown" && {
            deliveryProblem: { reason: "Lost receipt.", correction: "Inspect." },
          }),
        },
      },
      { runnerId: TEST_RUNNER_ID, parent, run: second },
    ];
    const read = () =>
      buildSessionNavigationModel([input], "none").groups.flatMap((group) => group.entries)[0]!;
    if (delivery === "unknown") expect(read().fault).toBe("Review · Lost receipt.");
    else if (delivery === "failed") expect(read().fault).toBe("Review · Delivery failed");
    else expect(read().status.kind).toBe("running");
    input.runs = [
      { runnerId: TEST_RUNNER_ID, parent, run: { ...first, delivery: "delivered" } },
      { runnerId: TEST_RUNNER_ID, parent, run: second },
    ];
    expect(read().status.kind).toBe("settled");
    expect(read().fault).toBeNull();
  },
);

test("a side chat adds only input and failure indicators to its running parent", () => {
  const input = sources({
    chats: [chat("parent")],
    live: liveReady([
      [key("native-parent"), facts({ activityState: "running" })],
      [key("native-child"), facts({ activityState: "waiting_input", pendingPermission: true })],
      [key("native-other"), facts({ activityState: "error" })],
    ]),
  });
  input.sideChats = ready<SideChat[]>(
    ["child", "other"].map((id) => ({
      kind: "workspace_session",
      id,
      readOnly: false,
      used: true,
      record: chat(id),
      parent: {
        kind: "workspace_session",
        workspaceId: "alpha",
        sessionId: "parent",
      },
    })),
  );
  const model = buildSessionNavigationModel([input], "none");
  expect(model.entryCount).toBe(1);
  expect(model.groups.flatMap((group) => group.entries)).toMatchObject([
    {
      title: "Chat parent",
      attention: ["permission"],
      status: { kind: "running" },
      fault: "A side chat failed.",
    },
  ]);
});

test("a task side chat draws attention to the active parent after a handoff on its runner", () => {
  const first = record("first");
  const active = record("active", { runtimeKind: "claude" });
  const from = handoffNativeSessionOf(first);
  const to = handoffNativeSessionOf(active);
  first.handoff = {
    links: [{ runnerId: TEST_RUNNER_ID, from, to, firstMessageId: "m1", partialHistory: false }],
  };
  const input = sources({
    tasks: [createTaskCardFixture({ id: "one" })],
    sessionsByTask: { one: ready([first, active]) },
    live: liveReady([
      [key("child"), facts({ activityState: "waiting_input", pendingQuestion: true })],
    ]),
  });
  input.sideChats = ready<SideChat[]>([
    {
      id: "side",
      kind: "task_session",
      title: "Question",
      used: true,
      readOnly: false,
      records: [record("child")],
      parent: {
        kind: "task_session",
        workspaceId: "alpha",
        taskId: "one",
        role: first.role,
        first: from,
      },
    },
  ]);
  expect(groupsOf(buildSessionNavigationModel([input], "none"))).toEqual({
    needs_you: [`task_session:alpha:${agentSessionIdentityKey(active)}`],
    running: [],
    recent: [],
  });
});

describe("Snoozed group", () => {
  test("orders snoozed rows by wake time, then indefinite snoozes by latest snooze", () => {
    const chats = ["later", "sooner", "open-old", "open-new", "awake"].map((id) => chat(id));
    const model = buildSessionNavigationModel([
      sources({
        chats,
        live: liveReady([[key("native-later"), facts({ activityState: "running" })]]),
        snoozes: [
          snooze(chatRef("open-old"), null, 10),
          snooze(chatRef("later"), 2_000),
          snooze(chatRef("open-new"), null, 20),
          snooze(chatRef("sooner"), 1_000),
        ],
      }),
    ]);

    expect(groupsOf(model)).toEqual({
      needs_you: [],
      running: [],
      recent: ["workspace_session:alpha:awake"],
      snoozed: [
        "workspace_session:alpha:sooner",
        "workspace_session:alpha:later",
        "workspace_session:alpha:open-new",
        "workspace_session:alpha:open-old",
      ],
    });
    // A snoozed agent keeps working; only its group changes.
    const later = model.groups[3]?.entries[1];
    expect(later).toMatchObject({ status: { kind: "running" }, snooze: { wakeAt: 2_000 } });
    expect(later?.chat).toEqual(chatRef("later"));
  });

  test("shows a snoozed row that needs you in Needs you", () => {
    const model = buildSessionNavigationModel([
      sources({
        chats: [chat("asking")],
        live: liveReady([
          [
            key("native-asking"),
            facts({ activityState: "waiting_input", pendingPermission: true }),
          ],
        ]),
        snoozes: [snooze(chatRef("asking"), 5_000)],
      }),
    ]);

    expect(groupsOf(model)).toEqual({
      needs_you: ["workspace_session:alpha:asking"],
      running: [],
      recent: [],
    });
  });

  test("keeps a snooze through a runtime handoff of a task conversation", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress" });
    const first = record("first", {
      handoff: {
        links: [
          {
            runnerId: TEST_RUNNER_ID,
            from: handoffNativeSessionOf(record("first")),
            to: handoffNativeSessionOf(record("second")),
            firstMessageId: "message-1",
            partialHistory: false,
          },
        ],
      },
    });
    const model = buildSessionNavigationModel([
      sources({
        tasks: [task],
        sessionsByTask: {
          "task-1": ready([first, record("second", { startedAt: "2026-09-30T09:00:00.000Z" })]),
        },
        snoozes: [snooze(taskChatRef(first), 9_000)],
      }),
    ]);

    expect(groupsOf(model)).toMatchObject({
      recent: [],
      snoozed: [`task_session:alpha:${key("second")}`],
    });
  });

  test.each([
    { name: "QA started before Build", startedAt: "08:00", visible: false },
    { name: "QA started before the snooze", startedAt: "10:00", visible: false },
    { name: "QA started after the snooze", startedAt: "12:00", visible: true },
  ])("grouped by task: $name", ({ startedAt, visible }) => {
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress" });
    const build = record("build", {
      startedAt: "2026-09-30T09:00:00.000Z",
      lastActivityAt: Date.parse("2026-09-30T10:30:00.000Z"),
    });
    const qa = record("qa", { role: "qa", startedAt: `2026-09-30T${startedAt}:00.000Z` });
    const input = sources({
      tasks: [task],
      sessionsByTask: { "task-1": ready([build, qa]) },
      snoozes: [snooze(taskChatRef(build), null, Date.parse("2026-09-30T11:00:00.000Z"))],
    });

    expect(groupsOf(buildSessionNavigationModel([input], "task"))).toMatchObject({
      recent: visible ? [`task_session:alpha:${key("qa")}`] : [],
      snoozed: [`task_session:alpha:${key("build")}`],
    });
    // Without grouping, each session row snoozes on its own.
    expect(groupsOf(buildSessionNavigationModel([input], "none"))).toMatchObject({
      recent: [`task_session:alpha:${key("qa")}`],
      snoozed: [`task_session:alpha:${key("build")}`],
    });
  });

  test("overlapping snoozes hide sessions that started before the latest active snooze", () => {
    const build = record("build");
    const qa = record("qa", { role: "qa", startedAt: "2026-09-30T10:00:00.000Z" });
    const buildSnooze = snooze(taskChatRef(build), null, Date.parse("2026-09-30T09:00:00Z"));
    const qaSnooze = snooze(taskChatRef(qa), null, Date.parse("2026-09-30T11:00:00Z"));
    const plan = record("plan", { role: "planner", startedAt: "2026-09-30T09:30:00Z" });
    const input = sources({
      tasks: [createTaskCardFixture({ id: "task-1", status: "in_progress" })],
      sessionsByTask: { "task-1": ready([qa, plan, build]) },
    });
    const grouped = (...snoozes: SessionSnooze[]) =>
      groupsOf(buildSessionNavigationModel([{ ...input, snoozes: ready(snoozes) }], "task"));
    const buildKey = `task_session:alpha:${key("build")}`;
    const qaKey = `task_session:alpha:${key("qa")}`;

    expect(grouped(qaSnooze, buildSnooze)).toMatchObject({
      recent: [],
      snoozed: [qaKey, buildKey],
    });
    expect(grouped(qaSnooze)).toMatchObject({ recent: [], snoozed: [qaKey] });
    expect(grouped(buildSnooze)).toMatchObject({ recent: [qaKey], snoozed: [buildKey] });
    expect(grouped().recent).toEqual([qaKey]);
  });

  test("a snoozed session shows its question without revealing older work until the host wakes it", () => {
    const qa = record("qa", { role: "qa", startedAt: "2026-09-30T09:00:00Z" });
    const input = sources({
      tasks: [createTaskCardFixture({ id: "task-1", status: "in_progress" })],
      sessionsByTask: { "task-1": ready([record("build"), qa]) },
      snoozes: [snooze(taskChatRef(qa), null, Date.parse("2026-09-30T10:00:00Z"))],
      live: liveReady([
        [key("build"), facts({ activityState: "running" })],
        [key("qa"), facts({ activityState: "waiting_input", pendingQuestion: true })],
      ]),
    });
    const needsInput = [`task_session:alpha:${key("qa")}`];

    expect(groupsOf(buildSessionNavigationModel([input], "task"))).toEqual({
      needs_you: needsInput,
      running: [],
      recent: [],
    });

    input.snoozes = ready([]);
    expect(groupsOf(buildSessionNavigationModel([input], "task"))).toEqual({
      needs_you: needsInput,
      running: [`task_session:alpha:${key("build")}`],
      recent: [],
    });
  });

  test("a grouped task stays snoozed when another session runs but shows its questions", () => {
    const build = record("build");
    const qa = record("qa", { role: "qa", startedAt: "2026-09-30T09:00:00.000Z" });
    const input = sources({
      tasks: [createTaskCardFixture({ id: "task-1", status: "in_progress" })],
      sessionsByTask: { "task-1": ready([build, qa]) },
      snoozes: [snooze(taskChatRef(qa), null, Date.parse("2026-09-30T10:00:00.000Z"))],
      live: liveReady([[key("build"), facts({ activityState: "running" })]]),
    });

    expect(groupsOf(buildSessionNavigationModel([input], "task"))).toEqual({
      needs_you: [],
      running: [],
      recent: [],
      snoozed: [`task_session:alpha:${key("qa")}`],
    });

    input.live = ownLive(
      liveReady([[key("build"), facts({ activityState: "waiting_input", pendingQuestion: true })]]),
    );
    expect(groupsOf(buildSessionNavigationModel([input], "task")).needs_you).toEqual([
      `task_session:alpha:${key("build")}`,
    ]);
  });
});

describe("Row identity", () => {
  const rowOf = (model: ReturnType<typeof buildSessionNavigationModel>) =>
    model.groups.flatMap((group) =>
      group.entries.map((entry) => ({ group: group.id, listKey: entry.listKey })),
    );

  test("a task row keeps the key of its task when the task starts a new session", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress" });
    const spec = record("spec", { role: "spec", startedAt: "2026-09-29T08:00:00.000Z" });
    const before = buildSessionNavigationModel(
      [sources({ tasks: [task], sessionsByTask: { "task-1": ready([spec]) } })],
      "task",
    );
    const after = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: { "task-1": ready([spec, record("build")]) },
          live: liveReady([[key("build"), facts({ activityState: "running" })]]),
        }),
      ],
      "task",
    );

    expect(rowOf(before)).toEqual([{ group: "recent", listKey: "task:alpha:task-1" }]);
    expect(rowOf(after)).toEqual([{ group: "running", listKey: "task:alpha:task-1" }]);
  });

  test("a blocked task without a session keeps its row when its first session starts", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "blocked" });
    const before = buildSessionNavigationModel(
      [sources({ tasks: [task], sessionsByTask: { "task-1": ready([]) } })],
      "task",
    );
    const after = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: { "task-1": ready([record("build")]) },
          live: liveReady([[key("build"), facts({ activityState: "running" })]]),
        }),
      ],
      "task",
    );

    expect(before.groups[0]?.entries[0]?.key).toBe("task:alpha:task-1");
    expect(rowOf(after)).toEqual([{ group: "running", listKey: "task:alpha:task-1" }]);
  });

  test("only the row of a task keeps its key, and a snoozed session keeps its own", () => {
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress" });
    const spec = record("spec", { role: "spec" });
    const build = record("build", { startedAt: "2026-10-01T08:00:00.000Z" });
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [task],
          sessionsByTask: { "task-1": ready([spec, build]) },
          live: liveReady([[key("build"), facts({ activityState: "running" })]]),
          snoozes: [snooze(taskChatRef(spec), null, Date.parse("2026-09-30T09:00:00.000Z"))],
        }),
      ],
      "task",
    );

    expect(rowOf(model)).toEqual([
      { group: "running", listKey: "task:alpha:task-1" },
      { group: "snoozed", listKey: undefined },
    ]);
  });

  test("a session row keeps the key of its first session after a runtime handoff", () => {
    const first = record("first");
    const active = record("active", { runtimeKind: "claude" });
    first.handoff = {
      links: [
        {
          runnerId: TEST_RUNNER_ID,
          from: handoffNativeSessionOf(first),
          to: handoffNativeSessionOf(active),
          firstMessageId: "m1",
          partialHistory: false,
        },
      ],
    };
    const model = buildSessionNavigationModel(
      [
        sources({
          tasks: [createTaskCardFixture({ id: "one" })],
          sessionsByTask: { one: ready([first, active]) },
        }),
      ],
      "none",
    );

    expect(rowOf(model)).toEqual([
      { group: "recent", listKey: `task_session:alpha:${agentSessionIdentityKey(first)}` },
    ]);
  });
});
