import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { describe, expect, test } from "bun:test";
import type {
  AgentChatRef,
  AgentSessionRecord,
  SessionSnooze,
  WorkspaceSession,
} from "@openducktor/contracts";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import {
  buildSessionNavigationModel,
  type SessionNavigationRead,
  type SessionNavigationWorkspace,
  type SessionNavigationWorkspaceSources,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { createTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { formatSessionWakeTime } from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import type {
  WorkspaceSessionLiveFacts,
  WorkspaceSessionLiveState,
} from "@openducktor/frontend-core/workspace-activity/workspace-activity-state";
import {
  buildSessionListItems,
  isSessionsFirstLoadComplete,
  isSessionSnoozeMenuAction,
  parseSessionMenuAction,
  sessionEntryDestination,
  sessionPreloadParams,
  sessionEntryDotColor,
  sessionEntryIconColor,
  sessionEntryTitleColor,
  sessionMatchesQuery,
  sessionMenuItems,
  sessionRowAccessibleLabel,
  sessionRowSurface,
  sessionSnoozeMenuItems,
  sessionsNeedsYouCount,
  sessionsScreenState,
  snoozeActionWakeAt,
} from "./session-list-model";

const NOW = Date.parse("2026-10-19T12:00:00.000Z");
const OPEN = { collapsed: new Set<never>(), query: "" };
const NO_SNOOZE = { snoozeSupported: false };
const SNOOZE = { snoozeSupported: true };
const minutesAgo = (minutes: number): number => NOW - minutes * 60_000;

const workspace = (id: string): SessionNavigationWorkspace => ({
  workspaceId: id,
  workspaceName: `Workspace ${id}`,
  checkouts: testWorkspaceRecordCheckouts(`/repos/${id}`),
  abbreviation: null,
  tileColor: null,
  iconDataUrl: null,
});

const ready = <Data>(data: Data): SessionNavigationRead<Data> => ({
  status: "ready",
  data,
  refreshError: null,
});

const record = (
  workspaceId: string,
  externalSessionId: string,
  overrides: Partial<AgentSessionRecord> = {},
): AgentSessionRecord => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  role: "build",
  runtimeKind: "codex",
  workingDirectory: `/repos/${workspaceId}`,
  startedAt: "2026-10-19T08:00:00.000Z",
  selectedModel: null,
  ...overrides,
});

const chat = (
  workspaceId: string,
  id: string,
  overrides: Partial<WorkspaceSession> = {},
): WorkspaceSession => ({
  id,
  runtimeKind: "claude",
  runnerId: TEST_RUNNER_ID,
  externalSessionId: `native-${id}`,
  executionTarget: { kind: "local_repo_root", workingDirectory: `/repos/${workspaceId}` },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: `Chat ${id}`,
  manualTitle: null,
  createdAt: minutesAgo(600),
  updatedAt: minutesAgo(600),
  archivedAt: null,
  targetBranch: null,
  ...overrides,
});

const facts = (overrides: Partial<WorkspaceSessionLiveFacts> = {}): WorkspaceSessionLiveFacts => ({
  activityState: "idle",
  waitingOnBackground: false,
  pendingQuestion: false,
  pendingPermission: false,
  pendingInputs: new Set(),
  fault: null,
  statusUnavailableReason: null,
  ...overrides,
});

const liveKey = (
  externalSessionId: string,
  runtimeKind: "codex" | "claude",
  workingDirectory: string,
): string =>
  agentSessionIdentityKey({
    runnerId: TEST_RUNNER_ID,
    externalSessionId,
    runtimeKind,
    workingDirectory,
  });

const live = (entries: [string, WorkspaceSessionLiveFacts][]): WorkspaceSessionLiveState => ({
  kind: "ready",
  sessions: new Map(entries),
  faults: new Map(),
});

const sources = ({
  id,
  tasks = [],
  sessionsByTask = {},
  chats = [],
  snoozes,
  liveState = live([]),
}: {
  id: string;
  tasks?: TaskCard[];
  sessionsByTask?: Record<string, AgentSessionRecord[]>;
  chats?: WorkspaceSession[];
  snoozes?: SessionSnooze[];
  liveState?: WorkspaceSessionLiveState;
}): SessionNavigationWorkspaceSources => {
  const result: SessionNavigationWorkspaceSources = {
    workspace: workspace(id),
    tasks: ready(tasks),
    taskSessions: new Map(
      Object.entries(sessionsByTask).map(([taskId, records]) => [taskId, ready(records)]),
    ),
    workspaceSessions: ready(chats),
    live: new Map([[TEST_RUNNER_ID, liveState]]),
  };
  if (snoozes) result.snoozes = ready(snoozes);
  return result;
};

const chatRef = (workspaceId: string, sessionId: string): AgentChatRef => ({
  kind: "workspace_session",
  workspaceId,
  sessionId,
});

const snoozed = (chat: AgentChatRef, wakeAt: number | null, snoozedAt = NOW): SessionSnooze => ({
  chat,
  snoozedAt,
  wakeAt,
});

/** Two open workspaces with attention, running work, and settled work in both. */
const mergedModel = () =>
  buildSessionNavigationModel(
    [
      sources({
        id: "alpha",
        tasks: [
          createTaskCardFixture({ id: "alpha-blocked", title: "Blocked alone", status: "blocked" }),
          createTaskCardFixture({ id: "alpha-build", title: "Build login", status: "in_progress" }),
        ],
        sessionsByTask: {
          "alpha-blocked": [],
          "alpha-build": [record("alpha", "build-1", { lastActivityAt: minutesAgo(5) })],
        },
        chats: [chat("alpha", "idle-chat", { lastActivityAt: minutesAgo(30) })],
        liveState: live([
          [liveKey("build-1", "codex", "/repos/alpha"), facts({ activityState: "running" })],
        ]),
      }),
      sources({
        id: "beta",
        tasks: [
          createTaskCardFixture({ id: "beta-blocked", title: "Blocked task", status: "blocked" }),
        ],
        sessionsByTask: {
          "beta-blocked": [
            record("beta", "older", {
              startedAt: "2026-10-18T08:00:00.000Z",
              lastActivityAt: minutesAgo(200),
            }),
            record("beta", "latest", { role: "qa", lastActivityAt: minutesAgo(90) }),
          ],
        },
        chats: [
          chat("beta", "asking", { lastActivityAt: minutesAgo(2) }),
          chat("beta", "fresh", { externalSessionId: null, lastActivityAt: minutesAgo(1) }),
        ],
        liveState: live([
          [
            liveKey("native-asking", "claude", "/repos/beta"),
            facts({ activityState: "waiting_input", pendingPermission: true }),
          ],
        ]),
      }),
    ],
    "task",
  );

describe("buildSessionListItems", () => {
  test("merges all open workspaces into Needs you, Running, and Recent in desktop order", () => {
    const items = buildSessionListItems(mergedModel(), OPEN);
    expect(
      items.map((item) =>
        item.type === "entry" ? `${item.groupId}:${item.entry.title}` : item.key,
      ),
    ).toEqual([
      "header:needs_you",
      // Newest known time first; entries without a time follow.
      "needs_you:Chat asking",
      "needs_you:Blocked task",
      "needs_you:Blocked alone",
      "header:running",
      "running:Build login",
      "header:recent",
      "recent:Chat fresh",
      "recent:Chat idle-chat",
    ]);
  });

  test("counts Needs you items across workspaces for the tab badge", () => {
    expect(sessionsNeedsYouCount(mergedModel())).toBe(3);
    expect(sessionsNeedsYouCount(buildSessionNavigationModel([], "task"))).toBe(0);
  });

  test("always shows Needs you and Running, and Recent only with sessions", () => {
    const model = buildSessionNavigationModel(
      [
        sources({
          id: "alpha",
          chats: [chat("alpha", "work", { lastActivityAt: minutesAgo(1) })],
          liveState: live([
            [liveKey("native-work", "claude", "/repos/alpha"), facts({ activityState: "running" })],
          ]),
        }),
      ],
      "task",
    );
    expect(buildSessionListItems(model, OPEN).map((item) => item.key)).toEqual([
      "header:needs_you",
      "header:running",
      "workspace_session:alpha:work",
    ]);
  });

  test("shows source problems before the groups", () => {
    const model = buildSessionNavigationModel(
      [
        {
          ...sources({ id: "alpha" }),
          workspaceSessions: { status: "error", message: "Host timed out." },
        },
      ],
      "task",
    );
    expect(buildSessionListItems(model, OPEN)[0]).toEqual({
      type: "issue",
      key: "issue:alpha:workspace_sessions",
      issue: {
        workspace: workspace("alpha"),
        source: "workspace_sessions",
        message: "Host timed out.",
      },
    });
  });
});

describe("sessionEntryDestination", () => {
  const entryTitled = (title: string) => {
    const entry = mergedModel()
      .groups.flatMap((group) => group.entries)
      .find((candidate) => candidate.title === title);
    if (!entry) throw new Error(`No entry ${title}`);
    return entry;
  };

  // The title fills the navigation bar on the first frame of the push.
  test("opens a session with pending input at that input", () => {
    expect(sessionEntryDestination(entryTitled("Chat asking"))).toEqual({
      kind: "session",
      params: {
        workspaceId: "beta",
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "native-asking",
        runtimeKind: "claude",
        workingDirectory: "/repos/beta",
        title: "Chat asking",
        focus: "pending-input",
      },
    });
  });

  test("opens the latest session of a Blocked task", () => {
    expect(sessionEntryDestination(entryTitled("Blocked task"))).toEqual({
      kind: "session",
      params: {
        workspaceId: "beta",
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "latest",
        runtimeKind: "codex",
        workingDirectory: "/repos/beta",
        title: "Blocked task",
        task: "1",
      },
    });
  });

  test("preloads a session with the params of its push, also with pending input", () => {
    for (const title of ["Blocked task", "Chat asking"]) {
      const entry = entryTitled(title);
      const destination = sessionEntryDestination(entry);
      if (destination.kind !== "session") throw new Error("Expected a session.");
      expect(sessionPreloadParams(entry)).toEqual(destination.params);
    }
  });

  test("preloads no session with pending input in a side chat, and no task", () => {
    const asking = entryTitled("Chat asking");
    expect(sessionPreloadParams({ ...asking, attentionChildId: "side-chat" })).toBeNull();
    expect(sessionPreloadParams(entryTitled("Blocked alone"))).toBeNull();
  });

  test("opens task details for a Blocked task without a session", () => {
    expect(sessionEntryDestination(entryTitled("Blocked alone"))).toEqual({
      kind: "task",
      workspaceId: "alpha",
      taskId: "alpha-blocked",
    });
  });

  test("opens a running session without focus, and reports a chat that has not started", () => {
    expect(sessionEntryDestination(entryTitled("Build login"))).toEqual({
      kind: "session",
      params: {
        workspaceId: "alpha",
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "build-1",
        runtimeKind: "codex",
        workingDirectory: "/repos/alpha",
        title: "Build login",
        task: "1",
      },
    });
    expect(sessionEntryDestination(entryTitled("Chat fresh"))).toEqual({ kind: "not_started" });
  });
});

describe("folding and search", () => {
  test("keeps the header of a folded group and hides its sessions", () => {
    const items = buildSessionListItems(mergedModel(), {
      collapsed: new Set(["needs_you"] as const),
      query: "",
    });
    expect(items[0]).toMatchObject({
      type: "header",
      groupId: "needs_you",
      count: 3,
      collapsed: true,
    });
    expect(items.some((item) => item.type === "entry" && item.groupId === "needs_you")).toBe(false);
    expect(items[1]).toMatchObject({ type: "header", groupId: "running", collapsed: false });
  });

  test("shows only the groups and sessions that match every search word", () => {
    const items = buildSessionListItems(mergedModel(), {
      collapsed: new Set(),
      query: "blocked BETA",
    });
    expect(
      items.map((item) =>
        item.type === "entry"
          ? item.entry.title
          : `${item.key}:${item.type === "header" ? item.count : ""}`,
      ),
    ).toEqual(["header:needs_you:1", "Blocked task"]);
  });

  test("matches the title, workspace, role, task ID, and chat folder", () => {
    const entries = mergedModel().groups.flatMap((group) => group.entries);
    const build = entries.find((entry) => entry.title === "Build login");
    const chatEntry = entries.find((entry) => entry.title === "Chat idle-chat");
    if (!build || !chatEntry) throw new Error("Missing entries");
    expect(sessionMatchesQuery(build, "builder")).toBe(true);
    expect(sessionMatchesQuery(build, "alpha-build")).toBe(true);
    expect(sessionMatchesQuery(build, "workspace alpha")).toBe(true);
    expect(sessionMatchesQuery(chatEntry, "/repos/alpha")).toBe(true);
    expect(sessionMatchesQuery(chatEntry, "beta")).toBe(false);
    expect(sessionMatchesQuery(chatEntry, "  ")).toBe(true);
  });
});

describe("row colors", () => {
  const entries = () => mergedModel().groups.flatMap((group) => group.entries);
  const titled = (title: string) => {
    const entry = entries().find((candidate) => candidate.title === title);
    if (!entry) throw new Error(`No entry ${title}`);
    return entry;
  };

  test("paint a session that needs you in the warning colors", () => {
    const asking = titled("Chat asking");
    expect(sessionRowSurface(asking)).toBe("attention");
    expect(sessionEntryIconColor(asking, true)).toBe("warningMuted");
    expect(sessionEntryTitleColor(asking, true)).toBe("warningMuted");
    expect(sessionEntryDotColor(asking, true)).toBe("statusInputUnread");
  });

  test("dim the title and icon of a read session that needs you", () => {
    const asking = titled("Chat asking");
    expect(sessionEntryIconColor(asking, false)).toBe("warningReadForeground");
    expect(sessionEntryTitleColor(asking, false)).toBe("warningReadForeground");
  });

  test("paint running work in the info colors", () => {
    const running = titled("Build login");
    expect(sessionRowSurface(running)).toBe("running");
    expect(sessionEntryIconColor(running, false)).toBe("infoMuted");
    expect(sessionEntryDotColor(running, false)).toBe("statusRunning");
  });

  test("keep a running surface, in violet, for a session that waits on background tasks", () => {
    const running = titled("Build login");
    const waiting = { ...running, status: { kind: "running", waitingOnBackground: true } } as const;
    expect(sessionRowSurface(waiting)).toBe("background");
  });

  test("dim a settled session that is read", () => {
    const idle = titled("Chat idle-chat");
    expect(sessionRowSurface(idle)).toBe("plain");
    expect(sessionEntryTitleColor(idle, false)).toBe("sidebarReadForeground");
    expect(sessionEntryTitleColor(idle, true)).toBe("foreground");
    expect(sessionEntryDotColor(idle, false)).toBe("statusRead");
  });
});

describe("sessionRowAccessibleLabel", () => {
  const entry = () => {
    const found = mergedModel()
      .groups.flatMap((group) => group.entries)
      .find((candidate) => candidate.title === "Chat idle-chat");
    if (!found) throw new Error("No entry Chat idle-chat");
    return found;
  };

  test("names the row only, when it has no command and is read", () => {
    const row = entry();
    const name = sessionRowAccessibleLabel(row, {
      commandCount: 0,
      unread: false,
      starting: false,
      now: NOW,
    });
    expect(name.length).toBeGreaterThan(0);
    expect(name).not.toContain("Unread");
  });

  test("adds the active commands, the unread state, and the start", () => {
    const row = entry();
    const name = sessionRowAccessibleLabel(row, {
      commandCount: 0,
      unread: false,
      starting: false,
      now: NOW,
    });
    expect(
      sessionRowAccessibleLabel(row, { commandCount: 1, unread: true, starting: true, now: NOW }),
    ).toBe(`${name}, 1 active command, Unread, Starting`);
    expect(
      sessionRowAccessibleLabel(row, { commandCount: 2, unread: false, starting: false, now: NOW }),
    ).toBe(`${name}, 2 active commands`);
  });
});

describe("sessionMenuItems", () => {
  test("offer rename and archive only for a chat, as the desktop menu", () => {
    const entries = mergedModel().groups.flatMap((group) => group.entries);
    const chatEntry = entries.find((entry) => entry.title === "Chat idle-chat");
    const task = entries.find((entry) => entry.title === "Build login");
    const blocked = entries.find((entry) => entry.title === "Blocked alone");
    if (!chatEntry || !task || !blocked) throw new Error("Missing entries");
    expect(sessionMenuItems(chatEntry, true, NO_SNOOZE).map((item) => item.id)).toEqual([
      "toggle_read",
      "rename",
      "copy_working_directory",
      "copy_external_session_id",
      "copy_session_link",
      "archive",
    ]);
    expect(sessionMenuItems(chatEntry, true, NO_SNOOZE).map((item) => item.title)).toEqual([
      "Mark as Read",
      "Rename Session",
      "Copy Working Directory",
      "Copy External Session ID",
      "Copy Session Link",
      "Archive Session",
    ]);
    expect(
      sessionMenuItems(task, false, NO_SNOOZE).map((item) => [item.id, item.disabled ?? false]),
    ).toEqual([
      ["toggle_read", false],
      ["copy_working_directory", false],
      ["copy_external_session_id", false],
      ["copy_session_link", false],
    ]);
    // A blocked task without a saved session has no session link.
    expect(
      sessionMenuItems(blocked, false, NO_SNOOZE).map((item) => [item.id, item.disabled ?? false]),
    ).toEqual([
      ["toggle_read", false],
      ["copy_working_directory", true],
      ["copy_external_session_id", true],
      ["copy_session_link", true],
    ]);
    expect(parseSessionMenuAction("archive")).toBe("archive");
    expect(parseSessionMenuAction("discard_draft")).toBe("discard_draft");
    expect(parseSessionMenuAction("delete")).toBeNull();
  });

  test("handles workspace session draft destinations, search, and discard-only menu actions", () => {
    const draftEntry = {
      key: "workspace_session_draft:alpha:draft-1",
      target: {
        kind: "workspace_session_draft" as const,
        workspaceId: "alpha",
        draftId: "draft-1",
      },
      workspace: workspace("alpha"),
      title: "Fix login redirect",
      roleLabel: null,
      workflowTone: null,
      runtimeKind: "codex" as const,
      group: "recent" as const,
      status: { kind: "settled" as const, failed: false },
      attention: [],
      startedAt: minutesAgo(1),
      time: { kind: "activity" as const, at: minutesAgo(1) },
      fault: null,
      chat: null,
      snooze: null,
      context: {
        kind: "workspace_draft" as const,
        draftId: "draft-1",
        lifecycle: "retained" as const,
        isStarting: false,
        startupAttemptId: null,
      },
    };
    const startingDraft = {
      ...draftEntry,
      context: {
        ...draftEntry.context,
        isStarting: true,
        startupAttemptId: "attempt-1",
      },
    };

    expect(sessionEntryDestination(draftEntry)).toEqual({
      kind: "draft",
      workspaceId: "alpha",
      draftId: "draft-1",
    });
    expect(sessionMatchesQuery(draftEntry, "login alpha")).toBe(true);
    expect(sessionMatchesQuery(draftEntry, "beta")).toBe(false);
    expect(sessionMenuItems(draftEntry, false, SNOOZE)).toEqual([
      {
        id: "discard_draft",
        title: "Discard Draft",
        icon: "trash-2",
        destructive: true,
        disabled: false,
      },
    ]);
    expect(sessionMenuItems(startingDraft, false, SNOOZE)[0]?.disabled).toBe(true);
  });
});

describe("isSessionsFirstLoadComplete", () => {
  const ready = {
    workspacesLoading: false,
    grouping: { grouping: "task" as const, pending: false },
    listGrouping: "task" as const,
    model: { isLoading: false, liveLoadingWorkspaceIds: [] },
  };

  test("waits for the workspaces, the grouping setting, every source, and every live status", () => {
    expect(isSessionsFirstLoadComplete(ready)).toBe(true);
    expect(isSessionsFirstLoadComplete({ ...ready, workspacesLoading: true })).toBe(false);
    expect(
      isSessionsFirstLoadComplete({ ...ready, grouping: { grouping: "task", pending: true } }),
    ).toBe(false);
    expect(isSessionsFirstLoadComplete({ ...ready, listGrouping: "none" })).toBe(false);
    expect(
      isSessionsFirstLoadComplete({
        ...ready,
        model: { isLoading: true, liveLoadingWorkspaceIds: [] },
      }),
    ).toBe(false);
    expect(
      isSessionsFirstLoadComplete({
        ...ready,
        model: { isLoading: false, liveLoadingWorkspaceIds: ["alpha"] },
      }),
    ).toBe(false);
  });
});

describe("sessionsScreenState", () => {
  const model = (patch: Partial<{ entryCount: number; isLoading: boolean; issues: never[] }>) => ({
    entryCount: 0,
    isLoading: false,
    issues: [],
    ...patch,
  });
  const state = (
    patch: Partial<Parameters<typeof sessionsScreenState>[0]> = {},
  ): ReturnType<typeof sessionsScreenState> =>
    sessionsScreenState({
      hostUnavailable: false,
      loaded: true,
      workspaceCount: 1,
      model: model({ entryCount: 2 }),
      ...patch,
    });

  test("shows the list while it has entries", () => {
    expect(state()).toBe("list");
  });

  test("shows the connection state for an empty list while the host is unavailable", () => {
    expect(state({ hostUnavailable: true, model: model({}) })).toBe("host_unavailable");
    expect(state({ hostUnavailable: true })).toBe("list");
  });

  test("shows the skeleton until the first load ends, also with the rows that came first", () => {
    expect(state({ loaded: false })).toBe("loading");
    expect(state({ loaded: false, model: model({}) })).toBe("loading");
  });

  test("keeps a loaded list while more sources load", () => {
    expect(state({ model: model({ entryCount: 2, isLoading: true }) })).toBe("list");
    expect(state({ model: model({ isLoading: true }) })).toBe("loading");
  });

  test("asks for a workspace, then for a first session", () => {
    expect(state({ workspaceCount: 0 })).toBe("no_workspace");
    expect(state({ model: model({}) })).toBe("no_sessions");
  });
});

describe("snoozed sessions", () => {
  const HOUR = 3_600_000;
  const snoozedModel = () =>
    buildSessionNavigationModel(
      [
        sources({
          id: "alpha",
          chats: [
            chat("alpha", "idle", { lastActivityAt: minutesAgo(30) }),
            chat("alpha", "later", { lastActivityAt: minutesAgo(40) }),
            chat("alpha", "sooner", { lastActivityAt: minutesAgo(50) }),
            chat("alpha", "open", { lastActivityAt: minutesAgo(60) }),
            chat("alpha", "asking", { lastActivityAt: minutesAgo(70) }),
          ],
          snoozes: [
            snoozed(chatRef("alpha", "later"), NOW + 3 * HOUR),
            snoozed(chatRef("alpha", "open"), null),
            snoozed(chatRef("alpha", "sooner"), NOW + HOUR),
            snoozed(chatRef("alpha", "asking"), NOW + HOUR),
          ],
          liveState: live([
            [
              liveKey("native-sooner", "claude", "/repos/alpha"),
              facts({ activityState: "running" }),
            ],
            [
              liveKey("native-asking", "claude", "/repos/alpha"),
              facts({ activityState: "waiting_input", pendingQuestion: true }),
            ],
          ]),
        }),
      ],
      "task",
    );
  const entryOf = (title: string) => {
    const entry = snoozedModel()
      .groups.flatMap((group) => group.entries)
      .find((candidate) => candidate.title === title);
    if (!entry) throw new Error(`Missing ${title}`);
    return entry;
  };

  test("show Snoozed after Recent, by wake time, with running work and without a session that needs you", () => {
    expect(
      buildSessionListItems(snoozedModel(), OPEN).map((item) =>
        item.type === "entry" ? `${item.groupId}:${item.entry.title}` : item.key,
      ),
    ).toEqual([
      "header:needs_you",
      "needs_you:Chat asking",
      "header:running",
      "header:recent",
      "recent:Chat idle",
      "header:snoozed",
      // The snoozed agent keeps working; only its group changes.
      "snoozed:Chat sooner",
      "snoozed:Chat later",
      "snoozed:Chat open",
    ]);
    expect(
      buildSessionListItems(snoozedModel(), OPEN).find((item) => item.key === "header:snoozed"),
    ).toMatchObject({ label: "Snoozed", count: 3 });
  });

  test("hide Snoozed without snoozed sessions, and fold it like the other groups", () => {
    expect(
      buildSessionListItems(mergedModel(), OPEN).some((item) => item.key === "header:snoozed"),
    ).toBe(false);
    const folded = buildSessionListItems(snoozedModel(), {
      collapsed: new Set(["snoozed" as const]),
      query: "",
    });
    expect(folded.at(-1)).toMatchObject({ type: "header", groupId: "snoozed", collapsed: true });
  });

  test("offer Snooze session with its choices, and Wake session when snoozed", () => {
    const idle = sessionMenuItems(entryOf("Chat idle"), false, SNOOZE);
    expect(idle.map((item) => item.id)).toEqual([
      "toggle_read",
      "rename",
      "snooze",
      "copy_working_directory",
      "copy_external_session_id",
      "copy_session_link",
      "archive",
    ]);
    const snooze = idle.find((item) => item.id === "snooze");
    expect(snooze).toMatchObject({ title: "Snooze Session", icon: "alarm-clock", command: true });
    expect(snooze?.disabled).toBeUndefined();
    expect(snooze?.submenu?.title).toBe("Snooze session");
    expect(snooze?.submenu?.items().map((item) => item.title)).toContain("Indefinitely");

    expect(
      sessionMenuItems(entryOf("Chat later"), false, SNOOZE).find((item) => item.id === "wake"),
    ).toMatchObject({ title: "Wake Session", icon: "alarm-clock-off", command: true });
    expect(
      sessionMenuItems(entryOf("Chat later"), false, SNOOZE).some((item) => item.id === "snooze"),
    ).toBe(false);

    // A snoozed session that needs you can still wake.
    expect(
      sessionMenuItems(entryOf("Chat asking"), false, SNOOZE).map((item) => item.id),
    ).toContain("wake");
  });

  test("show Snooze session as unavailable while the session needs you", () => {
    const entries = mergedModel().groups.flatMap((group) => group.entries);
    const asking = entries.find((entry) => entry.title === "Chat asking");
    if (!asking) throw new Error("Missing entries");
    const item = sessionMenuItems(asking, false, SNOOZE).find((entry) => entry.id === "snooze");
    expect(item).toMatchObject({
      disabled: true,
      detail: "Not available while the session needs you",
    });
    expect(item?.submenu).toBeUndefined();
  });

  test("hide every snooze action when the host has no session snoozes", () => {
    for (const title of ["Chat idle", "Chat later", "Chat asking"]) {
      const ids = sessionMenuItems(entryOf(title), false, NO_SNOOZE).map((item) => item.id);
      expect(ids).not.toContain("snooze");
      expect(ids).not.toContain("wake");
    }
  });

  test("list the snooze choices in the desktop order with the wake time of each timed choice", () => {
    // A Monday at 2:00 PM in the time zone of the device.
    const now = new Date(2026, 9, 19, 14, 0).getTime();
    const at = (day: number, hour: number) => new Date(2026, 9, day, hour, 0).getTime();
    expect(sessionSnoozeMenuItems(now)).toEqual([
      {
        id: `snooze:${at(19, 15)}`,
        title: "1 Hour",
        detail: formatSessionWakeTime(at(19, 15), now),
        command: true,
      },
      {
        id: `snooze:${at(19, 17)}`,
        title: "3 Hours",
        detail: formatSessionWakeTime(at(19, 17), now),
        command: true,
      },
      {
        id: `snooze:${at(19, 18)}`,
        title: "This Evening",
        detail: formatSessionWakeTime(at(19, 18), now),
        command: true,
      },
      {
        id: `snooze:${at(20, 9)}`,
        title: "Tomorrow",
        detail: formatSessionWakeTime(at(20, 9), now),
        command: true,
      },
      {
        id: `snooze:${at(26, 9)}`,
        title: "Next Week",
        detail: formatSessionWakeTime(at(26, 9), now),
        command: true,
      },
      { id: "snooze:indefinite", title: "Indefinitely", command: true },
      { id: "snooze:custom", title: "Custom…" },
    ]);
  });

  test("snooze until the wake time that the menu showed", () => {
    const now = new Date(2026, 9, 19, 14, 0).getTime();
    const [oneHour] = sessionSnoozeMenuItems(now);
    if (!oneHour) throw new Error("Missing choice");
    const action = parseSessionMenuAction(oneHour.id);
    expect(action).toBe(oneHour.id);
    if (!action || !isSessionSnoozeMenuAction(action) || action === "snooze:custom") {
      throw new Error("Not a timed snooze");
    }
    expect(snoozeActionWakeAt(action)).toBe(now + HOUR);
    expect(snoozeActionWakeAt("snooze:indefinite")).toBeNull();
    expect(parseSessionMenuAction("snooze:custom")).toBe("snooze:custom");
    expect(parseSessionMenuAction("wake")).toBe("wake");
    // The parent item opens the choices and runs nothing.
    expect(parseSessionMenuAction("snooze")).toBeNull();
    expect(parseSessionMenuAction("snooze:soon")).toBeNull();
    expect(isSessionSnoozeMenuAction("archive")).toBe(false);
  });
});
