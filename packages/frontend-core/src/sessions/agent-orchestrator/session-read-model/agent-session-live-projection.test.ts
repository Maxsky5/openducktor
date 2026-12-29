import { describe, expect, test } from "bun:test";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
  AgentSessionLivePendingApprovalRequest,
  AgentSessionLivePendingQuestionRequest,
} from "@openducktor/contracts";
import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import {
  type AgentSessionCollection,
  emptyAgentSessionCollection,
  getAgentSession,
  listAgentSessions,
  replaceAgentSession,
} from "../../agent-session-collection";
import type {
  AgentSessionIdentity,
  AgentSessionRuntimeTarget,
} from "../../../types/agent-orchestrator";
import {
  createAgentActivitySnapshot,
  createEmptyAgentActivitySnapshot,
} from "../../agent-session-snapshots";
import { countMapCopies } from "../../../test-support/map-copy-count";
import { createAgentSessionFixture } from "../../../test-support/shared-test-fixtures";
import { createSessionMessagesState } from "../support/messages";
import {
  applyAgentSessionLiveDelta,
  applyLiveSnapshotsToAddedSessions,
  buildAgentSessionLiveCollection,
  projectSessionSnapshotActivity,
  rebuildProjectedPendingInput,
} from "./agent-session-live-projection";

import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const liveScope = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace-1" } as const;
const workingDirectory = "/repo/worktree";
const workflowAssociation = () =>
  ({ kind: "workflow", workspaceId: "workspace-1", taskId: "task-1", role: "build" }) as const;

const snapshot = (
  externalSessionId: string,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
): AgentSessionLiveSnapshot => ({
  ref: {
    ...liveScope,
    runtimeKind: "codex",
    workingDirectory,
    externalSessionId,
  },
  activity: "idle",
  title: `Session ${externalSessionId}`,
  startedAt: "2026-07-16T08:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
  ...overrides,
});

const identity = (
  externalSessionId: string,
  overrides: Partial<AgentSessionIdentity> = {},
): AgentSessionIdentity => ({
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  workingDirectory,
  externalSessionId,
  ...overrides,
});

const target = (externalSessionId: string): AgentSessionRuntimeTarget => ({
  ...identity(externalSessionId),
  sessionAssociation: { kind: "unbound" },
});

const build = ({
  current = emptyAgentSessionCollection(),
  snapshots,
}: {
  current?: AgentSessionCollection;
  snapshots: AgentSessionLiveSnapshot[];
}) => {
  let registered = current;
  for (const liveSession of snapshots) {
    if (liveSession.parentExternalSessionId !== undefined) {
      continue;
    }
    const sessionIdentity = identity(liveSession.ref.externalSessionId, {
      runtimeKind: liveSession.ref.runtimeKind,
      workingDirectory: liveSession.ref.workingDirectory,
    });
    if (getAgentSession(registered, sessionIdentity)) {
      continue;
    }
    registered = replaceAgentSession(
      registered,
      createAgentSessionFixture({
        ...sessionIdentity,
        sessionAssociation: liveSession.repositoryScope ?? { kind: "unbound" },
        status: "idle",
        startedAt: liveSession.startedAt,
        title: liveSession.title,
      }),
    );
  }
  return buildAgentSessionLiveCollection({ current: registered, snapshots });
};

const delta = (
  current: AgentSessionCollection,
  envelope: Parameters<typeof applyAgentSessionLiveDelta>[0]["envelope"],
) => applyAgentSessionLiveDelta({ current, envelope });

const registerWorkflowSession = (
  collection: AgentSessionCollection,
  externalSessionId: string,
  overrides: Partial<AgentSessionIdentity> = {},
): AgentSessionCollection => {
  const session = getAgentSession(collection, identity(externalSessionId, overrides));
  if (!session) {
    throw new Error(`Expected session '${externalSessionId}' before workflow registration.`);
  }
  return replaceAgentSession(collection, {
    ...session,
    sessionAssociation: workflowAssociation(),
  });
};

test("keeps the active model separate from a deferred choice until the turn ends", () => {
  const model = { providerId: "provider", modelId: "next" };
  const runningTurnModel = { ...model, modelId: "running" };
  const current = build({
    snapshots: [snapshot("live", { activity: "running", model, runningTurnModel })],
  });
  expect(getAgentSession(current, identity("live"))).toMatchObject({
    selectedModel: model,
    runningTurnModel,
  });
  const idle = build({ current, snapshots: [snapshot("live", { model })] });
  expect(getAgentSession(idle, identity("live"))?.runningTurnModel).toBeUndefined();
});

describe("projectSessionSnapshotActivity", () => {
  test.each([
    { activity: "running", status: "running" },
    { activity: "waiting_for_permission", status: "idle" },
    { activity: "waiting_for_question", status: "idle" },
    { activity: "idle", status: "idle" },
  ] as const)("maps $activity and resets the message only when idle", ({ activity, status }) => {
    expect(
      projectSessionSnapshotActivity(
        { status: "running", executionEpisodeId: "episode-1", runtimeStatusMessage: "Working" },
        snapshot("a", { activity, foregroundTurnActive: false }),
      ),
    ).toEqual({
      status,
      executionEpisodeId: "episode-1",
      runtimeStatusMessage: status === "idle" ? null : "Working",
      pendingUserMessageStartedAt: undefined,
      foregroundTurnActive: false,
      statusUnavailableReason: null,
    });
  });

  test.each(["starting", "running"] as const)(
    "preserves %s with a pending local send over an idle snapshot",
    (status) => {
      expect(
        projectSessionSnapshotActivity(
          {
            status,
            pendingUserMessageStartedAt: 123,
            runtimeStatusMessage: "Working",
            executionEpisodeId: "episode-1",
          },
          snapshot("a", { executionEpisodeId: "episode-1" }),
        ),
      ).toEqual({
        status,
        pendingUserMessageStartedAt: 123,
        runtimeStatusMessage: "Working",
        executionEpisodeId: "episode-1",
        foregroundTurnActive: undefined,
        statusUnavailableReason: null,
      });
    },
  );

  test.each(["stopped", "error"] as const)(
    "preserves terminal %s with a background question",
    (status) => {
      expect(
        projectSessionSnapshotActivity(
          {
            status,
            runtimeStatusMessage: "Previous runtime message",
            executionEpisodeId: "episode-1",
          },
          snapshot("a", {
            executionEpisodeId: "episode-1",
            pendingQuestions: [{ requestId: "q", blocking: false, questions: [] }],
          }),
        ),
      ).toEqual({
        status,
        pendingUserMessageStartedAt: undefined,
        runtimeStatusMessage: "Previous runtime message",
        executionEpisodeId: "episode-1",
        foregroundTurnActive: undefined,
        statusUnavailableReason: null,
      });
    },
  );

  test("keeps an equal background task list, and takes a changed one", () => {
    const server = {
      taskId: "shell-1",
      kind: "command",
      title: "bun run dev",
      stop: { allowed: true },
    } as const;
    const tasks = [server];
    const kept = projectSessionSnapshotActivity(
      { status: "running", runtimeStatusMessage: null, backgroundTasks: tasks },
      snapshot("a", { activity: "running", backgroundTasks: [{ ...server }] }),
    );
    expect(kept.backgroundTasks).toBe(tasks);

    const renamed = projectSessionSnapshotActivity(
      { status: "running", runtimeStatusMessage: null, backgroundTasks: tasks },
      snapshot("a", {
        activity: "running",
        backgroundTasks: [{ ...server, title: "bun run dev --port 3001" }],
      }),
    );
    expect(renamed.backgroundTasks?.[0]?.title).toBe("bun run dev --port 3001");
  });
});

describe("applyLiveSnapshotsToAddedSessions", () => {
  test("applies kept snapshots to a session that a commit added, and to its child", () => {
    const root = createAgentSessionFixture({
      ...identity("root"),
      sessionAssociation: workflowAssociation(),
      livePresence: "absent",
    });
    const placed = createAgentSessionFixture({ ...identity("placed"), status: "running" });
    const previous = replaceAgentSession(emptyAgentSessionCollection(), placed);
    const recorded = replaceAgentSession(previous, root);

    const next = applyLiveSnapshotsToAddedSessions({
      previous,
      current: recorded,
      snapshots: [
        snapshot("child", {
          parentExternalSessionId: "root",
          activity: "waiting_for_permission",
          pendingApprovals: [
            { requestId: "approve", requestType: "command_execution", title: "Run" },
          ],
        }),
        snapshot("grandchild", { parentExternalSessionId: "child" }),
        snapshot("root", { activity: "running", goal: { objective: "Ship", status: "active" } }),
        snapshot("placed"),
        snapshot("orphan", { parentExternalSessionId: "missing" }),
      ],
    });

    expect(getAgentSession(next, identity("root"))).toMatchObject({
      livePresence: "present",
      status: "running",
      goal: { objective: "Ship", status: "active" },
      pendingApprovals: [{ requestId: "approve" }],
    });
    expect(getAgentSession(next, identity("child"))?.livePresence).toBe("present");
    expect(getAgentSession(next, identity("grandchild"))?.livePresence).toBe("present");
    // A session that the projection already holds keeps its newer state.
    expect(getAgentSession(next, identity("placed"))).toBe(placed);
    expect(getAgentSession(next, identity("orphan"))).toBeNull();
  });

  test("keeps a commit that adds no session or adds a live one", () => {
    const repositoryScope = { kind: "repository", workspaceId: "workspace-1" } as const;
    const live = createAgentSessionFixture({ ...identity("live"), livePresence: "present" });
    const removed = createAgentSessionFixture(identity("removed"));
    const previous = replaceAgentSession(emptyAgentSessionCollection(), removed);
    const current = replaceAgentSession(emptyAgentSessionCollection(), live);
    // A removal must not bring a session back from its kept snapshot.
    expect(
      applyLiveSnapshotsToAddedSessions({
        previous,
        current,
        snapshots: [
          snapshot("removed", { repositoryScope }),
          snapshot("live", { activity: "running" }),
          // The parent of this child is in neither collection, so its scope does not create it.
          snapshot("scoped-child", { parentExternalSessionId: "gone", repositoryScope }),
        ],
      }),
    ).toBe(current);
  });
});

describe("agent session live projection", () => {
  test("copies the collection once to reset sessions and once to place snapshots", () => {
    const snapshots = Array.from({ length: 20 }, (_, index) =>
      snapshot(`live-${index}`, { activity: "running" }),
    );
    const live = build({ snapshots });
    const absent = createAgentSessionFixture({
      ...identity("absent"),
      sessionAssociation: { kind: "unbound" },
    });
    const current = replaceAgentSession(live, absent);
    let collection = current;
    const copies = countMapCopies(() => {
      collection = buildAgentSessionLiveCollection({ current, snapshots });
    });
    expect(copies).toBe(2);
    expect(listAgentSessions(collection)).toEqual(listAgentSessions(live));
    expect(getAgentSession(current, absent)).toBe(absent);
  });

  test("keeps other sessions after one update among 100 roots", () => {
    const count = 100;
    const current = new Map(
      Array.from({ length: count }, (_, index) => {
        const session = createAgentSessionFixture({
          ...identity(`root-${index}`),
          title: `Session root-${index}`,
        });
        return [agentSessionIdentityKey(session), session] as const;
      }),
    );

    const next = delta(current, {
      type: "session_upsert",
      session: snapshot("root-0", { title: "Renamed root" }),
    });

    expect(getAgentSession(next, identity("root-0"))?.title).toBe("Renamed root");
    expect(getAgentSession(next, identity("root-0"))?.pendingApprovals).toBe(
      getAgentSession(current, identity("root-0"))?.pendingApprovals,
    );
    expect(getAgentSession(next, identity("root-0"))?.pendingQuestions).toBe(
      getAgentSession(current, identity("root-0"))?.pendingQuestions,
    );
    for (let index = 1; index < count; index += 1) {
      const sessionIdentity = identity(`root-${index}`);
      const before = getAgentSession(current, sessionIdentity);
      const after = getAgentSession(next, sessionIdentity);
      expect(after).toBe(before);
    }
    expect(rebuildProjectedPendingInput(next)).toBe(next);
    expect(
      delta(next, {
        type: "session_upsert",
        session: snapshot("root-0", { title: "Renamed root" }),
      }),
    ).toBe(next);
  });

  test("keeps the parent and request arrays when a child repeats input", () => {
    const child = snapshot("child", {
      parentExternalSessionId: "root",
      pendingApprovals: [
        { requestId: "approval", requestType: "command_execution", title: "Run command" },
      ],
      pendingQuestions: [{ requestId: "question", questions: [] }],
    });
    const current = build({ snapshots: [snapshot("root"), child] });
    const parent = getAgentSession(current, identity("root"));

    const next = delta(current, { type: "session_upsert", session: child });
    const nextParent = getAgentSession(next, identity("root"));

    expect(nextParent).toBe(parent);
    expect(nextParent?.pendingApprovals).toBe(parent?.pendingApprovals);
    expect(nextParent?.pendingQuestions).toBe(parent?.pendingQuestions);

    const changed = delta(next, {
      type: "session_upsert",
      session: snapshot("child", {
        parentExternalSessionId: "root",
        pendingApprovals: [
          { requestId: "approval", requestType: "command_execution", title: "Run another command" },
        ],
        pendingQuestions: [{ requestId: "question", questions: [] }],
      }),
    });
    expect(getAgentSession(changed, identity("root"))?.pendingApprovals[0]?.title).toBe(
      "Run another command",
    );
    expect(getAgentSession(changed, identity("root"))?.pendingQuestions).toBe(
      parent?.pendingQuestions,
    );
  });

  test("keeps native approval and form details on owners and parents", () => {
    const request: AgentSessionLivePendingApprovalRequest = {
      requestId: "approval",
      requestType: "permission_grant" as const,
      title: "Approve shell",
      supportedReplyOutcomes: ["approve_once", "approve_always", "reject"],
      persistentGrant: {
        scope: "project" as const,
        projectDirectory: "/repo",
        rules: [{ action: "shell", resource: "bun test*" }],
      },
      rejectGroupId: "child:msg_step_1",
    };
    const form: AgentSessionLivePendingQuestionRequest = {
      requestId: "form-native",
      questions: [
        { header: "Optional", question: "Note", options: [], custom: true, required: false },
        { header: "Required", question: "Explain", options: [], custom: true, required: true },
      ],
      canCancel: true,
      unsupportedReason: "This native form has unsupported constraints.",
    };
    const child = snapshot("child", {
      parentExternalSessionId: "root",
      pendingApprovals: [request],
      pendingQuestions: [form],
    });
    const current = build({ snapshots: [snapshot("root"), child] });
    for (const id of ["root", "child"]) {
      expect(getAgentSession(current, identity(id))?.pendingApprovals[0]).toMatchObject(request);
      expect(getAgentSession(current, identity(id))?.pendingQuestions[0]).toMatchObject(form);
    }
    const updated = delta(current, {
      type: "session_upsert",
      session: {
        ...child,
        pendingApprovals: [{ ...child.pendingApprovals[0]!, rejectGroupId: "child:msg_step_2" }],
        pendingQuestions: [
          { ...form, canCancel: false, unsupportedReason: "The native form constraints changed." },
        ],
      },
    });
    for (const id of ["root", "child"]) {
      expect(getAgentSession(updated, identity(id))?.pendingApprovals[0]).toMatchObject({
        ...request,
        rejectGroupId: "child:msg_step_2",
      });
      expect(getAgentSession(updated, identity(id))?.pendingQuestions[0]).toMatchObject({
        ...form,
        canCancel: false,
        unsupportedReason: "The native form constraints changed.",
      });
    }
  });

  test.each(["approval", "question"] as const)(
    "moves a child's %s to its new parent and keeps unchanged arrays",
    (kind) => {
      const child = snapshot("child", {
        parentExternalSessionId: "old-parent",
        pendingApprovals:
          kind === "approval"
            ? [{ requestId: "approval", requestType: "command_execution", title: "Run command" }]
            : [],
        pendingQuestions: kind === "question" ? [{ requestId: "question", questions: [] }] : [],
      });
      const current = build({
        snapshots: [snapshot("old-parent"), snapshot("new-parent"), snapshot("other"), child],
      });
      const oldParent = getAgentSession(current, identity("old-parent"));
      const newParent = getAgentSession(current, identity("new-parent"));
      const owner = getAgentSession(current, identity("child"));
      if (!oldParent || !newParent || !owner) {
        throw new Error("Expected the child and both parents.");
      }
      const requests = kind === "approval" ? "pendingApprovals" : "pendingQuestions";
      const unchanged = kind === "approval" ? "pendingQuestions" : "pendingApprovals";
      const moved = { ...child, parentExternalSessionId: "new-parent" };

      const next = delta(current, { type: "session_upsert", session: moved });
      const nextOldParent = getAgentSession(next, identity("old-parent"));
      const nextNewParent = getAgentSession(next, identity("new-parent"));
      const nextOwner = getAgentSession(next, identity("child"));

      expect(nextOldParent?.[requests]).toEqual([]);
      expect(nextNewParent?.[requests]).toEqual([
        expect.objectContaining({
          ...child[requests][0],
          source: {
            kind: "subagent",
            parentExternalSessionId: "new-parent",
            childExternalSessionId: "child",
          },
          responseSession: target("child"),
        }),
      ]);
      expect(nextOldParent?.[unchanged]).toBe(oldParent[unchanged]);
      expect(nextNewParent?.[unchanged]).toBe(newParent[unchanged]);
      expect(nextOwner?.pendingApprovals).toBe(owner.pendingApprovals);
      expect(nextOwner?.pendingQuestions).toBe(owner.pendingQuestions);
      expect(getAgentSession(next, identity("other"))).toBe(
        getAgentSession(current, identity("other")),
      );
      expect(oldParent[requests]).toEqual([
        expect.objectContaining({
          requestId: kind,
          source: {
            kind: "subagent",
            parentExternalSessionId: "old-parent",
            childExternalSessionId: "child",
          },
        }),
      ]);
      expect(newParent[requests]).toEqual([]);
      expect(delta(next, { type: "session_upsert", session: moved })).toBe(next);
    },
  );

  test.each([
    {
      name: "key order",
      before: { name: "Bash", input: { first: 1, second: 2 } },
      after: { name: "Bash", input: { second: 2, first: 1 } },
      keepsParent: true,
    },
    {
      name: "changed value",
      before: { name: "Bash", input: { first: 1, second: 2 } },
      after: { name: "Bash", input: { first: 1, second: 3 } },
      keepsParent: false,
    },
  ])("compares request fields after $name", ({ before, after, keepsParent }) => {
    const root = createAgentSessionFixture({ ...identity("root") });
    const directOwner = createAgentSessionFixture({
      ...identity("child"),
      liveParentExternalSessionId: "root",
      pendingApprovals: [
        {
          requestId: "approval",
          requestType: "command_execution",
          title: "Run command",
          tool: before,
        },
      ],
    });
    const initial = rebuildProjectedPendingInput(
      new Map([
        [agentSessionIdentityKey(root), root],
        [agentSessionIdentityKey(directOwner), directOwner],
      ]),
    );
    const child = getAgentSession(initial, identity("child"));
    const parent = getAgentSession(initial, identity("root"));
    if (!child || !parent) {
      throw new Error("Expected the child and its parent.");
    }
    const updated = replaceAgentSession(initial, {
      ...child,
      pendingApprovals: [
        {
          title: "Run command",
          tool: after,
          requestType: "command_execution",
          requestId: "approval",
        },
      ],
    });

    const rebuilt = rebuildProjectedPendingInput(updated);
    const nextParent = getAgentSession(rebuilt, identity("root"));

    expect(rebuilt === updated).toBe(keepsParent);
    expect(nextParent === parent).toBe(keepsParent);
    expect(nextParent?.pendingApprovals === parent.pendingApprovals).toBe(keepsParent);
    expect(nextParent?.pendingQuestions).toBe(parent.pendingQuestions);
    expect(nextParent?.pendingApprovals[0]?.tool).toStrictEqual(after);
    expect(parent.pendingApprovals[0]?.tool).toStrictEqual(before);
    expect(rebuildProjectedPendingInput(rebuilt)).toBe(rebuilt);
  });

  test("routes requests once through a parent cycle", () => {
    const first = createAgentSessionFixture({
      ...identity("first"),
      sessionAssociation: { kind: "unbound" },
      liveParentExternalSessionId: "second",
      pendingApprovals: [
        { requestId: "approval", requestType: "command_execution", title: "Run command" },
      ],
    });
    const second = createAgentSessionFixture({
      ...identity("second"),
      sessionAssociation: { kind: "unbound" },
      liveParentExternalSessionId: "first",
      pendingQuestions: [{ requestId: "question", questions: [] }],
    });
    const current = new Map([
      [agentSessionIdentityKey(first), first],
      [agentSessionIdentityKey(second), second],
    ]);

    const next = rebuildProjectedPendingInput(current);

    expect(getAgentSession(next, identity("first"))?.pendingApprovals).toEqual(
      first.pendingApprovals,
    );
    expect(getAgentSession(next, identity("first"))?.pendingQuestions).toEqual([
      expect.objectContaining({ requestId: "question", responseSession: target("second") }),
    ]);
    expect(getAgentSession(next, identity("second"))?.pendingApprovals).toEqual([
      expect.objectContaining({ requestId: "approval", responseSession: target("first") }),
    ]);
    expect(getAgentSession(next, identity("second"))?.pendingQuestions).toEqual(
      second.pendingQuestions,
    );
  });

  test.each(["snapshot", "delta"] as const)(
    "does not admit an unregistered root session from a %s",
    (delivery) => {
      const runtimeSession = snapshot("runtime-thread");
      const sessions =
        delivery === "snapshot"
          ? buildAgentSessionLiveCollection({
              current: emptyAgentSessionCollection(),
              snapshots: [runtimeSession],
            })
          : delta(emptyAgentSessionCollection(), {
              type: "session_upsert",
              session: runtimeSession,
            });

      expect(getAgentSession(sessions, identity("runtime-thread"))).toBeNull();
    },
  );

  test.each(["snapshot", "delta"] as const)(
    "admits an OpenDucktor repository root from a %s",
    (delivery) => {
      const repositorySession = snapshot("repository-thread", {
        repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
      });
      const sessions =
        delivery === "snapshot"
          ? buildAgentSessionLiveCollection({
              current: emptyAgentSessionCollection(),
              snapshots: [repositorySession],
            })
          : delta(emptyAgentSessionCollection(), {
              type: "session_upsert",
              session: repositorySession,
            });

      expect(getAgentSession(sessions, identity("repository-thread"))).toMatchObject({
        sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
        livePresence: "present",
      });
    },
  );

  test("preserves context identity for unrelated live updates", () => {
    const original = snapshot("thread-1", {
      contextUsage: { totalTokens: 6_086, contextWindow: 258_400 },
    });
    const current = build({ snapshots: [original] });
    const contextUsage = getAgentSession(current, identity("thread-1"))?.contextUsage;
    const updated = delta(current, {
      type: "session_upsert",
      session: {
        ...original,
        title: "Renamed",
        contextUsage: { totalTokens: 6_086, contextWindow: 258_400 },
      },
    });
    expect(getAgentSession(updated, identity("thread-1"))?.contextUsage).toBe(contextUsage);
    expect(getAgentSession(updated, identity("thread-1"))?.title).toBe("Renamed");
  });

  test("uses an empty live snapshot over a history question", () => {
    const question = {
      requestId: "question-history",
      blocking: false,
      questions: [{ header: "Environment", question: "Which environment?", options: [] }],
    };
    const emptySnapshot = snapshot("thread-1");
    const initial = build({ snapshots: [emptySnapshot] });
    const session = getAgentSession(initial, identity("thread-1"));
    if (!session) throw new Error("Expected the live session.");
    const stale = replaceAgentSession(initial, {
      ...session,
      pendingQuestions: [question],
    });

    const refreshed = build({ current: stale, snapshots: [emptySnapshot] });

    expect(getAgentSession(refreshed, identity("thread-1"))?.pendingQuestions).toEqual([]);
  });

  test("uses live questions instead of questions restored from history", () => {
    const historyQuestion = {
      requestId: "question-history",
      blocking: false,
      questions: [
        {
          header: "Environment",
          question: "Which environment?",
          options: [
            { label: "Staging", description: "Staging" },
            { label: "Production", description: "Production" },
          ],
        },
      ],
    };
    const liveQuestion = {
      requestId: "question-live",
      blocking: false,
      questions: [
        {
          header: "Region",
          question: "Which region?",
          options: [
            { label: "Europe", description: "Europe" },
            { label: "US", description: "US" },
          ],
        },
      ],
    };
    const emptySnapshot = snapshot("thread-1");
    const initial = build({ snapshots: [emptySnapshot] });
    const session = getAgentSession(initial, identity("thread-1"));
    if (!session) {
      throw new Error("Expected the live session before restoring history state.");
    }
    const restored = replaceAgentSession(initial, {
      ...session,
      pendingQuestions: [historyQuestion],
    });
    const partialLiveSnapshot = snapshot("thread-1", {
      pendingQuestions: [liveQuestion],
    });

    const refreshed = build({ current: restored, snapshots: [partialLiveSnapshot] });

    expect(getAgentSession(refreshed, identity("thread-1"))?.pendingQuestions).toEqual([
      liveQuestion,
    ]);
  });

  test.each(["stopped", "error"] as const)(
    "keeps last-known context for %s sessions until a measurement arrives",
    (status) => {
      const original = snapshot("thread-1", { contextUsage: { totalTokens: 6_086 } });
      const loaded = build({ snapshots: [original] });
      const session = getAgentSession(loaded, identity("thread-1"));
      if (!session) {
        throw new Error("Expected projected session.");
      }
      const terminal = replaceAgentSession(loaded, { ...session, status });
      const unknown = delta(terminal, {
        type: "session_upsert",
        session: { ...original, contextUsage: null },
      });
      expect(getAgentSession(unknown, identity("thread-1"))?.contextUsage).toEqual({
        totalTokens: 6_086,
      });
      const zero = delta(unknown, {
        type: "session_upsert",
        session: { ...original, contextUsage: { totalTokens: 0 } },
      });
      expect(getAgentSession(zero, identity("thread-1"))?.contextUsage).toEqual({ totalTokens: 0 });
    },
  );

  test.each(["snapshot", "delta"] as const)(
    "keeps workflow-bound subagents under their parent after a %s",
    (delivery) => {
      const snapshots = [
        snapshot("parent", { activity: "running" }),
        snapshot("child-1", {
          parentExternalSessionId: "parent",
          pendingQuestions: [{ requestId: "child-question", questions: [] }],
        }),
        snapshot("child-2", {
          parentExternalSessionId: "parent",
        }),
      ];
      let collection = registerWorkflowSession(
        build({ snapshots: [snapshot("parent")] }),
        "parent",
      );
      if (delivery === "snapshot") {
        collection = build({ current: collection, snapshots });
      }
      if (delivery === "delta") {
        for (const session of snapshots) {
          collection = delta(collection, { type: "session_upsert", session });
        }
      }
      const activity = createAgentActivitySnapshot({
        collection,
        previous: createEmptyAgentActivitySnapshot(liveScope.workspaceId),
        workspaceId: liveScope.workspaceId,
      });

      expect(activity.sessions.map((session) => session.externalSessionId)).toEqual(["parent"]);
      expect(activity.sessions[0]?.pendingQuestionCount).toBe(1);
      expect(getAgentSession(collection, identity("child-1"))?.pendingQuestions).toHaveLength(1);
      expect(getAgentSession(collection, identity("parent"))?.pendingQuestions[0]).toMatchObject({
        requestId: "child-question",
        responseSession: { ...identity("child-1"), sessionAssociation: { kind: "unbound" } },
      });
      const removed = delta(collection, {
        type: "session_removed",
        ref: snapshot("child-1").ref,
      });
      const afterRemoval = createAgentActivitySnapshot({
        collection: removed,
        previous: activity,
        workspaceId: liveScope.workspaceId,
      });
      expect(afterRemoval.sessions.map((session) => session.externalSessionId)).toEqual(["parent"]);
      expect(afterRemoval.sessions[0]?.pendingQuestionCount).toBe(0);
      const reconnected = build({
        current: removed,
        snapshots: [],
      });
      const afterReconnect = createAgentActivitySnapshot({
        collection: reconnected,
        previous: afterRemoval,
        workspaceId: liveScope.workspaceId,
      });
      expect(afterReconnect.sessions.map((session) => session.externalSessionId)).toEqual([
        "parent",
      ]);
    },
  );

  test("carries repository scope while keeping other live sessions unbound", () => {
    const sessions = build({
      snapshots: [
        snapshot("workflow-thread"),
        snapshot("repository-thread", {
          repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
        }),
        snapshot("unbound-thread"),
      ],
    });

    expect(getAgentSession(sessions, identity("workflow-thread"))?.sessionAssociation).toEqual({
      kind: "unbound",
    });
    expect(getAgentSession(sessions, identity("repository-thread"))?.sessionAssociation).toEqual({
      kind: "repository",
      workspaceId: "workspace-1",
    });
    expect(getAgentSession(sessions, identity("unbound-thread"))?.sessionAssociation).toEqual({
      kind: "unbound",
    });
  });

  test("applies the same association rules for live codex fixtures", () => {
    const runtimeKind = "codex";
    const runtimeSnapshot = (
      externalSessionId: string,
      repositoryScoped: boolean,
    ): AgentSessionLiveSnapshot => {
      const liveSnapshot = snapshot(externalSessionId, {
        ref: { ...liveScope, runtimeKind, workingDirectory, externalSessionId },
      });
      if (repositoryScoped) {
        liveSnapshot.repositoryScope = { kind: "repository", workspaceId: "workspace-1" };
      }
      return liveSnapshot;
    };
    const sessions = build({
      snapshots: [
        runtimeSnapshot(`${runtimeKind}-wf`, false),
        runtimeSnapshot(`${runtimeKind}-repo`, true),
        runtimeSnapshot(`${runtimeKind}-unbound`, false),
      ],
    });

    expect(getAgentSession(sessions, identity(`${runtimeKind}-wf`, { runtimeKind }))).toMatchObject(
      { sessionAssociation: { kind: "unbound" } },
    );
    expect(
      getAgentSession(sessions, identity(`${runtimeKind}-repo`, { runtimeKind })),
    ).toMatchObject({ sessionAssociation: { kind: "repository", workspaceId: "workspace-1" } });
    expect(
      getAgentSession(sessions, identity(`${runtimeKind}-unbound`, { runtimeKind })),
    ).toMatchObject({ sessionAssociation: { kind: "unbound" } });
  });

  test("retains a workflow association when a reconnect snapshot is unbound", () => {
    const initial = registerWorkflowSession(
      build({ snapshots: [snapshot("thread-1")] }),
      "thread-1",
    );
    const next = build({ current: initial, snapshots: [snapshot("thread-1")] });

    expect(getAgentSession(next, identity("thread-1"))?.sessionAssociation).toEqual(
      workflowAssociation(),
    );
  });

  test("rejects a conflicting live scope change", () => {
    const initial = registerWorkflowSession(
      build({ snapshots: [snapshot("thread-1")] }),
      "thread-1",
    );

    expect(() =>
      delta(initial, {
        type: "session_upsert",
        session: snapshot("thread-1", {
          repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
        }),
      }),
    ).toThrow(
      "Cannot apply live snapshot for session 'thread-1' because its registered workflow scope for task 'task-1' and role 'build' does not match the incoming repository scope for workspace 'workspace-1'.",
    );
  });

  test("allows an unbound-to-repository scope change", () => {
    const initial = build({ snapshots: [snapshot("thread-1")] });
    const next = delta(initial, {
      type: "session_upsert",
      session: snapshot("thread-1", {
        repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
      }),
    });

    expect(getAgentSession(next, identity("thread-1"))?.sessionAssociation).toEqual({
      kind: "repository",
      workspaceId: "workspace-1",
    });
  });

  test("commits an atomic initial snapshot with activity, pending input, and retained context", () => {
    const waitingApproval = {
      requestId: "opaque-1",
      requestType: "command_execution" as const,
      title: "Run command",
    };
    const sessions = build({
      snapshots: [
        snapshot("thread-1", {
          activity: "waiting_for_permission",
          pendingApprovals: [waitingApproval],
          contextUsage: { totalTokens: 1200, contextWindow: 200_000 },
        }),
        snapshot("thread-2", {
          activity: "waiting_for_permission",
          pendingApprovals: [{ ...waitingApproval, requestId: "opaque-2" }],
        }),
        snapshot("thread-3", {
          activity: "waiting_for_permission",
          pendingApprovals: [{ ...waitingApproval, requestId: "opaque-3" }],
        }),
      ],
    });

    expect(getAgentSession(sessions, identity("thread-1"))).toEqual(
      expect.objectContaining({
        status: "idle",
        contextUsage: { totalTokens: 1200, contextWindow: 200_000 },
        pendingApprovals: [expect.objectContaining({ requestId: "opaque-1" })],
      }),
    );
    expect(getAgentSession(sessions, identity("thread-2"))?.pendingApprovals).toHaveLength(1);
    expect(getAgentSession(sessions, identity("thread-3"))?.pendingApprovals).toHaveLength(1);
  });

  test("applies ordered upserts without duplicating or resurrecting pending requests", () => {
    const initial = build({
      snapshots: [
        snapshot("thread-1", {
          pendingApprovals: [
            {
              requestId: "opaque-1",
              requestType: "command_execution",
              title: "Run command",
            },
          ],
        }),
      ],
    });
    const resolved = {
      type: "session_upsert",
      session: snapshot("thread-1", { pendingApprovals: [] }),
    } satisfies AgentSessionLiveEnvelope;

    const afterResolution = delta(initial, resolved);
    const afterDuplicateResolution = delta(afterResolution, resolved);

    expect(getAgentSession(afterResolution, identity("thread-1"))?.pendingApprovals).toEqual([]);
    expect(
      getAgentSession(afterDuplicateResolution, identity("thread-1"))?.pendingApprovals,
    ).toEqual([]);
  });

  test("treats a reconnect snapshot as authoritative when an unbound child disappeared", () => {
    const previous = build({
      snapshots: [
        snapshot("parent-thread"),
        snapshot("child-thread", {
          parentExternalSessionId: "parent-thread",
          activity: "waiting_for_permission",
          pendingApprovals: [
            {
              requestId: "child-opaque-1",
              requestType: "command_execution",
              title: "Run child command",
            },
          ],
        }),
      ],
    });
    expect(getAgentSession(previous, identity("parent-thread"))?.pendingApprovals).toHaveLength(1);
    expect(getAgentSession(previous, identity("child-thread"))).not.toBeNull();

    const reconnected = build({
      current: previous,
      snapshots: [snapshot("parent-thread")],
    });

    expect(getAgentSession(reconnected, identity("parent-thread"))?.pendingApprovals).toEqual([]);
    expect(getAgentSession(reconnected, identity("child-thread"))).toBeNull();
  });

  test("retains starting and workflow projections without live evidence while dropping other absent sessions", () => {
    const projected = build({
      snapshots: [
        snapshot("starting-thread"),
        snapshot("workflow-thread"),
        snapshot("repository-thread", {
          repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
        }),
        snapshot("unbound-thread"),
      ],
    });
    const initial = registerWorkflowSession(projected, "workflow-thread");
    const starting = getAgentSession(initial, identity("starting-thread"));
    if (!starting) {
      throw new Error("Expected starting session.");
    }
    const markedStarting = replaceAgentSession(initial, { ...starting, status: "starting" });

    const reconnectedWithoutSessions = build({ current: markedStarting, snapshots: [] });

    const retainedIds = new Set(
      listAgentSessions(reconnectedWithoutSessions).map((session) => session.externalSessionId),
    );
    expect(retainedIds.has("workflow-thread")).toBe(true);
    expect(retainedIds.has("starting-thread")).toBe(true);
    expect(retainedIds.has("repository-thread")).toBe(false);
    expect(retainedIds.has("unbound-thread")).toBe(false);
  });

  test("commits the live-reported flag with the same projection that applies runtime evidence", () => {
    const initial = registerWorkflowSession(
      build({
        snapshots: [snapshot("live-thread"), snapshot("absent-later-thread")],
      }),
      "live-thread",
    );
    expect(getAgentSession(initial, identity("live-thread"))?.livePresence).toBe("present");

    // A reconnect snapshot without the workflow session clears its flag,
    // in the same commit that settles it.
    const reconnectedWithoutIt = build({ current: initial, snapshots: [] });
    expect(getAgentSession(reconnectedWithoutIt, identity("live-thread"))?.livePresence).toBe(
      "absent",
    );

    // A later upsert restores it; an explicit removal clears it again.
    const upserted = delta(reconnectedWithoutIt, {
      type: "session_upsert",
      session: snapshot("live-thread"),
    });
    expect(getAgentSession(upserted, identity("live-thread"))?.livePresence).toBe("present");
    const removed = delta(upserted, {
      type: "session_removed",
      ref: snapshot("live-thread").ref,
    });
    expect(getAgentSession(removed, identity("live-thread"))?.livePresence).toBe("absent");
  });

  test("preserves a live child's loaded transcript across an authoritative snapshot refresh", () => {
    const initial = build({
      snapshots: [
        snapshot("parent-thread"),
        snapshot("child-thread", { parentExternalSessionId: "parent-thread" }),
      ],
    });
    const child = getAgentSession(initial, identity("child-thread"));
    if (!child) {
      throw new Error("Expected live child session.");
    }
    const withLoadedChild = replaceAgentSession(initial, {
      ...child,
      historyLoadState: "loaded",
      messages: createSessionMessagesState("child-thread", [
        {
          id: "assistant-child-1",
          role: "assistant",
          content: "Still visible after reconnect",
          timestamp: "2026-07-16T08:00:01.000Z",
        },
      ]),
    });

    const refreshed = build({
      current: withLoadedChild,
      snapshots: [
        snapshot("parent-thread"),
        snapshot("child-thread", { parentExternalSessionId: "parent-thread" }),
      ],
    });

    expect(getAgentSession(refreshed, identity("child-thread"))).toMatchObject({
      historyLoadState: "loaded",
      messages: {
        items: [expect.objectContaining({ content: "Still visible after reconnect" })],
      },
    });
  });

  test("copies the runtime goal, keeps an equal goal, and clears a removed goal", () => {
    const goal = { objective: "Ship the feature", status: "paused" as const, reason: "Stopped" };
    const initial = build({ snapshots: [snapshot("root", { goal })] });
    expect(getAgentSession(initial, identity("root"))?.goal).toEqual(goal);

    const repeated = delta(initial, {
      type: "session_upsert",
      session: snapshot("root", { goal: { ...goal } }),
    });
    expect(getAgentSession(repeated, identity("root"))?.goal).toBe(
      getAgentSession(initial, identity("root"))?.goal,
    );

    const cleared = delta(repeated, { type: "session_upsert", session: snapshot("root") });
    expect(getAgentSession(cleared, identity("root"))?.goal).toBeUndefined();

    const removed = delta(initial, { type: "session_removed", ref: snapshot("root").ref });
    expect(getAgentSession(removed, identity("root"))?.goal).toBeUndefined();
  });

  test("copies the Allow state of denied calls, keeps an equal list, and clears it on removal", () => {
    const deniedActions = [{ callId: "call-1", state: "available" as const }];
    const initial = build({ snapshots: [snapshot("root", { deniedActions })] });
    expect(getAgentSession(initial, identity("root"))?.deniedActions).toEqual(deniedActions);

    const repeated = delta(initial, {
      type: "session_upsert",
      session: snapshot("root", { deniedActions: [{ callId: "call-1", state: "available" }] }),
    });
    expect(getAgentSession(repeated, identity("root"))?.deniedActions).toBe(
      getAgentSession(initial, identity("root"))?.deniedActions,
    );

    const allowed = delta(repeated, {
      type: "session_upsert",
      session: snapshot("root", { deniedActions: [{ callId: "call-1", state: "allowed" }] }),
    });
    expect(getAgentSession(allowed, identity("root"))?.deniedActions).toEqual([
      { callId: "call-1", state: "allowed" },
    ]);

    const stopped = delta(allowed, { type: "session_upsert", session: snapshot("root") });
    expect(getAgentSession(stopped, identity("root"))?.deniedActions).toBeUndefined();

    const removed = delta(initial, { type: "session_removed", ref: snapshot("root").ref });
    expect(getAgentSession(removed, identity("root"))?.deniedActions).toBeUndefined();
  });

  test("settles a removed live child without dropping its transcript", () => {
    const initial = build({
      snapshots: [
        snapshot("parent-thread"),
        snapshot("child-thread", {
          parentExternalSessionId: "parent-thread",
          activity: "running",
        }),
      ],
    });
    const child = getAgentSession(initial, identity("child-thread"));
    if (!child) {
      throw new Error("Expected live child session.");
    }
    const withChildTranscript = replaceAgentSession(initial, {
      ...child,
      historyLoadState: "loaded",
      messages: createSessionMessagesState("child-thread", [
        {
          id: "tool:assistant-child-1:read-1",
          role: "tool",
          content: "Tool Read completed",
          timestamp: "2026-07-16T08:00:01.000Z",
          meta: {
            kind: "tool",
            partId: "read-1",
            callId: "read-1",
            tool: "Read",
            toolType: "read",
            status: "completed",
            startedAtMs: 100,
            endedAtMs: 160,
          },
        },
      ]),
    });

    const removed = delta(withChildTranscript, {
      type: "session_removed",
      ref: snapshot("child-thread").ref,
    });

    expect(getAgentSession(removed, identity("child-thread"))).toMatchObject({
      status: "idle",
      liveParentExternalSessionId: "parent-thread",
      historyLoadState: "loaded",
      messages: {
        items: [
          expect.objectContaining({
            id: "tool:assistant-child-1:read-1",
            meta: expect.objectContaining({ startedAtMs: 100, endedAtMs: 160 }),
          }),
        ],
      },
    });
  });

  test("mirrors a grandchild mutating approval to a read-only root with the grandchild response session", () => {
    const sessions = build({
      snapshots: [
        snapshot("root-thread"),
        snapshot("child-thread", { parentExternalSessionId: "root-thread" }),
        snapshot("grandchild-thread", {
          parentExternalSessionId: "child-thread",
          activity: "waiting_for_permission",
          pendingApprovals: [
            {
              requestId: "grandchild-approval",
              requestType: "command_execution",
              title: "Write file",
              mutation: "mutating",
            },
          ],
        }),
      ],
    });

    expect(getAgentSession(sessions, identity("root-thread"))?.pendingApprovals).toEqual([
      expect.objectContaining({
        requestId: "grandchild-approval",
        source: {
          kind: "subagent",
          parentExternalSessionId: "root-thread",
          childExternalSessionId: "grandchild-thread",
        },
        responseSession: target("grandchild-thread"),
      }),
    ]);
  });

  test("mirrors a grandchild question to the root with the grandchild response session", () => {
    const sessions = build({
      snapshots: [
        snapshot("root-thread"),
        snapshot("child-thread", { parentExternalSessionId: "root-thread" }),
        snapshot("grandchild-thread", {
          parentExternalSessionId: "child-thread",
          activity: "waiting_for_question",
          pendingQuestions: [
            {
              requestId: "grandchild-question",
              questions: [
                {
                  header: "Continue?",
                  question: "Should the grandchild continue?",
                  options: [{ label: "Yes", description: "Continue." }],
                },
              ],
            },
          ],
        }),
      ],
    });

    expect(getAgentSession(sessions, identity("root-thread"))?.pendingQuestions).toEqual([
      expect.objectContaining({
        requestId: "grandchild-question",
        responseSession: target("grandchild-thread"),
      }),
    ]);
  });

  test("clears descendant mirrors from every ancestor after grandchild resolution and removal", () => {
    const grandchildPendingInput = {
      pendingApprovals: [
        {
          requestId: "grandchild-approval",
          requestType: "command_execution" as const,
          title: "Write file",
        },
      ],
      pendingQuestions: [
        {
          requestId: "grandchild-question",
          questions: [
            {
              header: "Continue?",
              question: "Should the grandchild continue?",
              options: [{ label: "Yes", description: "Continue." }],
            },
          ],
        },
      ],
    };
    const initial = build({
      snapshots: [
        snapshot("root-thread"),
        snapshot("child-thread", { parentExternalSessionId: "root-thread" }),
        snapshot("grandchild-thread", {
          parentExternalSessionId: "child-thread",
          ...grandchildPendingInput,
        }),
      ],
    });
    const resolved = delta(initial, {
      type: "session_upsert",
      session: snapshot("grandchild-thread", {
        parentExternalSessionId: "child-thread",
      }),
    });

    expect(getAgentSession(resolved, identity("root-thread"))?.pendingApprovals).toEqual([]);
    expect(getAgentSession(resolved, identity("child-thread"))?.pendingQuestions).toEqual([]);

    const removed = delta(initial, {
      type: "session_removed",
      ref: snapshot("grandchild-thread").ref,
    });
    expect(getAgentSession(removed, identity("root-thread"))?.pendingApprovals).toEqual([]);
    expect(getAgentSession(removed, identity("child-thread"))?.pendingQuestions).toEqual([]);
  });

  test("clears descendant question mirrors when a child user message handles the question", () => {
    const initial = build({
      snapshots: [
        snapshot("root-thread"),
        snapshot("child-thread", { parentExternalSessionId: "root-thread" }),
        snapshot("grandchild-thread", {
          parentExternalSessionId: "child-thread",
          pendingQuestions: [
            {
              requestId: "grandchild-question",
              blocking: false,
              questions: [
                {
                  header: "Continue?",
                  question: "Should the grandchild continue?",
                  options: [{ label: "Yes", description: "Continue." }],
                },
              ],
            },
          ],
        }),
      ],
    });

    const handled = delta(initial, {
      type: "transcript_event",
      event: {
        type: "user_message",
        sessionRef: snapshot("grandchild-thread").ref,
        externalSessionId: "grandchild-thread",
        messageId: "answer-1",
        timestamp: "2026-07-16T08:00:01.000Z",
        message: "Yes",
        parts: [{ kind: "text", text: "Yes" }],
        state: "read",
        resolvedQuestionRequestIds: ["grandchild-question"],
      },
    });

    expect(getAgentSession(handled, identity("root-thread"))?.pendingQuestions).toEqual([]);
    expect(getAgentSession(handled, identity("child-thread"))?.pendingQuestions).toEqual([]);
    expect(getAgentSession(handled, identity("grandchild-thread"))?.pendingQuestions).toEqual([]);
  });

  test("keeps sibling descendant pending requests isolated", () => {
    const sessions = build({
      snapshots: [
        snapshot("root-thread"),
        snapshot("child-a", { parentExternalSessionId: "root-thread" }),
        snapshot("child-b", { parentExternalSessionId: "root-thread" }),
        snapshot("grandchild-a", {
          parentExternalSessionId: "child-a",
          pendingApprovals: [
            {
              requestId: "sibling-request",
              requestType: "command_execution",
              title: "Child A command",
            },
          ],
        }),
      ],
    });

    expect(getAgentSession(sessions, identity("child-a"))?.pendingApprovals).toHaveLength(1);
    expect(getAgentSession(sessions, identity("child-b"))?.pendingApprovals).toEqual([]);
    expect(getAgentSession(sessions, identity("root-thread"))?.pendingApprovals).toEqual([
      expect.objectContaining({ responseSession: target("grandchild-a") }),
    ]);
  });

  test("retains one-hop pending input projection", () => {
    const sessions = build({
      snapshots: [
        snapshot("root-thread"),
        snapshot("child-thread", {
          parentExternalSessionId: "root-thread",
          pendingApprovals: [
            {
              requestId: "child-approval",
              requestType: "command_execution",
              title: "Child command",
            },
          ],
        }),
      ],
    });

    expect(getAgentSession(sessions, identity("root-thread"))?.pendingApprovals).toEqual([
      expect.objectContaining({
        requestId: "child-approval",
        responseSession: target("child-thread"),
      }),
    ]);
  });

  test("keeps overlapping request ids isolated by normalized session identity", () => {
    const approval = {
      requestId: "opaque-overlap",
      requestType: "command_execution" as const,
      title: "Run command",
    };
    const initial = build({
      snapshots: [
        snapshot("thread-1", { pendingApprovals: [approval] }),
        snapshot("thread-2", { pendingApprovals: [approval] }),
      ],
    });

    const next = delta(initial, {
      type: "session_upsert",
      session: snapshot("thread-1", { pendingApprovals: [] }),
    });

    expect(getAgentSession(next, identity("thread-1"))?.pendingApprovals).toEqual([]);
    expect(getAgentSession(next, identity("thread-2"))?.pendingApprovals).toEqual([approval]);
  });

  test("applies authoritative lifecycle status from a live upsert after reload", () => {
    const initial = build({
      snapshots: [snapshot("thread-1")],
    });
    const current = getAgentSession(initial, identity("thread-1"));
    if (!current) {
      throw new Error("Expected projected session.");
    }
    const transcriptMarkedRunning = replaceAgentSession(initial, {
      ...current,
      status: "running",
    });

    const afterIdleSnapshot = delta(transcriptMarkedRunning, {
      type: "session_upsert",
      session: snapshot("thread-1", { activity: "idle" }),
    });

    expect(getAgentSession(afterIdleSnapshot, identity("thread-1"))?.status).toBe("idle");
  });

  test("keeps an accepted OpenCode send only while the live session is still present", () => {
    const opencodeRef = {
      ...liveScope,
      runtimeKind: "opencode" as const,
      workingDirectory,
      externalSessionId: "thread-1",
    };
    const loaded = registerWorkflowSession(
      build({
        snapshots: [snapshot("thread-1", { ref: opencodeRef })],
      }),
      "thread-1",
      { runtimeKind: "opencode" },
    );
    const current = getAgentSession(loaded, identity("thread-1", { runtimeKind: "opencode" }));
    if (!current) {
      throw new Error("Expected projected OpenCode session.");
    }
    const afterAcceptedSend = replaceAgentSession(loaded, {
      ...current,
      status: "running",
      pendingUserMessageStartedAt: Date.parse("2026-07-16T08:00:01.000Z"),
    });
    const staleIdleSnapshot = snapshot("thread-1", {
      ref: opencodeRef,
    });

    const afterIdleDelta = delta(afterAcceptedSend, {
      type: "session_upsert",
      session: staleIdleSnapshot,
    });
    const afterIdleReconnect = build({
      current: afterAcceptedSend,
      snapshots: [staleIdleSnapshot],
    });
    const afterAbsentReconnect = build({ current: afterAcceptedSend, snapshots: [] });
    const afterLiveRemoval = delta(afterAcceptedSend, {
      type: "session_removed",
      ref: staleIdleSnapshot.ref,
    });

    const expectedSendState = {
      status: "running",
      pendingUserMessageStartedAt: Date.parse("2026-07-16T08:00:01.000Z"),
    };
    expect(
      getAgentSession(afterIdleDelta, identity("thread-1", { runtimeKind: "opencode" })),
    ).toMatchObject(expectedSendState);
    expect(
      getAgentSession(afterIdleReconnect, identity("thread-1", { runtimeKind: "opencode" })),
    ).toMatchObject(expectedSendState);
    expect(
      getAgentSession(afterAbsentReconnect, identity("thread-1", { runtimeKind: "opencode" })),
    ).toMatchObject({
      status: "idle",
      pendingUserMessageStartedAt: undefined,
    });
    expect(
      getAgentSession(afterLiveRemoval, identity("thread-1", { runtimeKind: "opencode" })),
    ).toMatchObject({
      status: "idle",
      pendingUserMessageStartedAt: undefined,
    });
  });

  test.each(["stopped", "error"] as const)(
    "preserves terminal %s for an idle snapshot from the same execution",
    (terminalStatus) => {
      const loaded = build({
        snapshots: [snapshot("thread-1")],
      });
      const removed = delta(loaded, {
        type: "session_removed",
        ref: snapshot("thread-1").ref,
      });
      const current = getAgentSession(removed, identity("thread-1"));
      if (!current) {
        throw new Error("Expected projected session.");
      }
      const terminal = replaceAgentSession(removed, {
        ...current,
        status: terminalStatus,
        contextUsage: { totalTokens: 6_086, contextWindow: 258_400 },
      });

      const afterIdle = delta(terminal, {
        type: "session_upsert",
        session: snapshot("thread-1", {
          activity: "idle",
          contextUsage: { totalTokens: 222_747, contextWindow: 258_400 },
          model: {
            runtimeKind: "codex",
            providerId: "codex",
            modelId: "gpt-5.4",
            variant: "high",
          },
        }),
      });

      expect(getAgentSession(afterIdle, identity("thread-1"))).toEqual(
        expect.objectContaining({
          status: terminalStatus,
          contextUsage: { totalTokens: 222_747, contextWindow: 258_400 },
          selectedModel: {
            runtimeKind: "codex",
            providerId: "codex",
            modelId: "gpt-5.4",
            variant: "high",
          },
          pendingApprovals: [],
          pendingQuestions: [],
        }),
      );
    },
  );

  test("keeps Claude parent and subagent associations exact across projection", () => {
    const claudeIdentity = { runtimeKind: "claude" as const };
    const parentRef = {
      ...liveScope,
      workingDirectory,
      externalSessionId: "claude-parent",
      ...claudeIdentity,
    };
    const registeredParent = registerWorkflowSession(
      build({
        snapshots: [snapshot(parentRef.externalSessionId, { ref: parentRef })],
      }),
      parentRef.externalSessionId,
      claudeIdentity,
    );
    const sessions = build({
      current: registeredParent,
      snapshots: [
        snapshot(parentRef.externalSessionId, {
          ref: parentRef,
        }),
        snapshot("claude-subagent", {
          ref: {
            ...liveScope,
            workingDirectory,
            externalSessionId: "claude-subagent",
            ...claudeIdentity,
          },
          parentExternalSessionId: "claude-parent",
          activity: "waiting_for_permission",
          pendingApprovals: [
            {
              requestId: "subagent-approval",
              requestType: "command_execution",
              title: "Subagent command",
            },
          ],
          pendingQuestions: [
            {
              requestId: "subagent-question",
              questions: [
                {
                  header: "Proceed?",
                  question: "Should the subagent proceed?",
                  options: [{ label: "Yes", description: "Proceed." }],
                },
              ],
            },
          ],
        }),
      ],
    });

    expect(getAgentSession(sessions, identity("claude-parent", claudeIdentity))).toMatchObject({
      sessionAssociation: workflowAssociation(),
    });
    expect(getAgentSession(sessions, identity("claude-subagent", claudeIdentity))).toMatchObject({
      liveParentExternalSessionId: "claude-parent",
      pendingApprovals: [expect.objectContaining({ requestId: "subagent-approval" })],
      pendingQuestions: [expect.objectContaining({ requestId: "subagent-question" })],
    });
    expect(
      getAgentSession(sessions, identity("claude-parent", claudeIdentity))?.pendingApprovals,
    ).toEqual([
      expect.objectContaining({
        requestId: "subagent-approval",
        responseSession: {
          ...identity("claude-subagent", claudeIdentity),
          sessionAssociation: { kind: "unbound" },
        },
      }),
    ]);
    expect(
      getAgentSession(sessions, identity("claude-parent", claudeIdentity))?.pendingQuestions,
    ).toEqual([
      expect.objectContaining({
        requestId: "subagent-question",
      }),
    ]);
  });
});

test("an empty snapshot leaves the other runner's matching native identity active", () => {
  const first = createAgentSessionFixture({
    ...identity("same"),
    sessionAssociation: workflowAssociation(),
    status: "running",
    livePresence: "present",
  });
  const other = { ...first, runnerId: crypto.randomUUID() };
  const current = replaceAgentSession(
    replaceAgentSession(emptyAgentSessionCollection(), first),
    other,
  );
  const updated = buildAgentSessionLiveCollection({
    runnerId: TEST_RUNNER_ID,
    current,
    snapshots: [],
  });
  expect(getAgentSession(updated, other)).toBe(other);
  expect(getAgentSession(updated, first)?.livePresence).not.toBe("present");
});
