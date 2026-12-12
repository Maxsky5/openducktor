import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveEnvelope, AgentSessionLiveSnapshot } from "@openducktor/contracts";
import { agentSessionIdentityKey } from "../lib/agent-session-identity";
import {
  emptyAgentSessionCollection,
  getAgentSession,
  replaceAgentSession,
} from "../sessions/agent-session-collection";
import { applyAgentSessionLiveDelta } from "../sessions/agent-orchestrator/session-read-model/agent-session-live-projection";
import { createAgentSessionFixture } from "../test-support/shared-test-fixtures";
import {
  applyWorkspaceActivityEnvelope,
  emptyWorkspaceActivityProjection,
  type WorkspaceActivityProjection,
} from "./workspace-activity-projection";
import { foldWorkspaceActivityBadges } from "./workspace-activity-state";
import { createLiveSnapshotEnvelope } from "../test-support/agent-session-live-fixture";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";

const liveScope = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace-1" };
const workingDirectory = "/repo";
const runtimeKind = "codex" as const;

const snapshot = (
  externalSessionId: string,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
): AgentSessionLiveSnapshot => ({
  ref: { ...liveScope, runtimeKind, workingDirectory, externalSessionId },
  activity: "idle",
  title: `Session ${externalSessionId}`,
  startedAt: "2026-09-15T08:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
  ...overrides,
});

const key = (externalSessionId: string): string =>
  agentSessionIdentityKey({
    runnerId: TEST_RUNNER_ID,
    externalSessionId,
    runtimeKind,
    workingDirectory,
  });

const apply = (
  current: WorkspaceActivityProjection,
  ...envelopes: AgentSessionLiveEnvelope[]
): WorkspaceActivityProjection =>
  envelopes.reduce(
    (projection, envelope) => applyWorkspaceActivityEnvelope(projection, envelope),
    current,
  );

const badges = (projection: WorkspaceActivityProjection) =>
  foldWorkspaceActivityBadges(projection.sessions, new Set());

const sessionSnapshot = (sessions: AgentSessionLiveSnapshot[]): AgentSessionLiveEnvelope =>
  createLiveSnapshotEnvelope({ ...liveScope, sessions });

const sessionErrorEvent = (externalSessionId: string): AgentSessionLiveEnvelope => ({
  type: "transcript_event",
  event: {
    type: "session_error",
    externalSessionId,
    timestamp: "2026-09-15T08:01:00.000Z",
    sessionRef: { ...liveScope, runtimeKind, workingDirectory, externalSessionId },
    message: "runtime crashed",
  },
});

describe("shared snapshot activity policy", () => {
  test.each(["idle", "starting", "running"] as const)(
    "keeps %s stable while completed OpenCode history is replayed",
    (status) => {
      const incoming = snapshot("opencode", {
        ref: {
          ...liveScope,
          workingDirectory,
          runtimeKind: "opencode",
          externalSessionId: "opencode",
        },
        repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
      });
      const pendingUserMessageStartedAt = status === "running" ? 42 : undefined;
      const current = createAgentSessionFixture({
        externalSessionId: incoming.ref.externalSessionId,
        runtimeKind: incoming.ref.runtimeKind,
        workingDirectory,
        sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
        status,
        pendingUserMessageStartedAt,
      });
      const identityKey = agentSessionIdentityKey(current);
      let studio = replaceAgentSession(emptyAgentSessionCollection(), current);
      let rail = apply(emptyWorkspaceActivityProjection(), sessionSnapshot([incoming]));
      rail = {
        ...rail,
        sessions: new Map([
          [
            identityKey,
            { ...rail.sessions.get(identityKey)!, status, pendingUserMessageStartedAt },
          ],
        ]),
      };
      const history: Extract<
        AgentSessionLiveEnvelope,
        { type: "transcript_event" | "session_upsert" }
      >[] = [
        {
          type: "transcript_event",
          provenance: "baseline",
          event: {
            type: "assistant_part",
            externalSessionId: current.externalSessionId,
            sessionRef: incoming.ref,
            timestamp: "2026-09-15T08:01:00.000Z",
            part: {
              kind: "text",
              messageId: "completed-message",
              partId: "text-1",
              text: "Previous reply",
              completed: true,
            },
          },
        },
        {
          type: "transcript_event",
          provenance: "baseline",
          event: {
            type: "assistant_message",
            externalSessionId: current.externalSessionId,
            sessionRef: incoming.ref,
            timestamp: "2026-09-15T08:01:01.000Z",
            messageId: "completed-message",
            message: "Previous reply",
          },
        },
        { type: "session_upsert", session: incoming },
      ];
      for (const envelope of history) {
        studio = applyAgentSessionLiveDelta({ current: studio, envelope });
        rail = apply(rail, envelope);
        expect(getAgentSession(studio, current)).toMatchObject({
          status,
          pendingUserMessageStartedAt,
        });
        expect(rail.sessions.get(identityKey)).toMatchObject({
          status,
          pendingUserMessageStartedAt,
        });
      }
    },
  );

  const cases = [
    { name: "stale idle", overrides: {}, terminalPreserved: true },
    {
      name: "omitted episode",
      overrides: { executionEpisodeId: undefined },
      terminalPreserved: true,
    },
    {
      name: "new episode",
      overrides: { executionEpisodeId: "episode-2" },
      terminalPreserved: false,
    },
    {
      name: "pending approval",
      overrides: {
        pendingApprovals: [{ requestId: "a", requestType: "runtime_tool", title: "Allow tool" }],
      },
      terminalPreserved: false,
    },
    {
      name: "pending question",
      overrides: { pendingQuestions: [{ requestId: "q", questions: [] }] },
      terminalPreserved: false,
    },
    {
      name: "background question",
      overrides: {
        pendingQuestions: [{ requestId: "q", blocking: false, questions: [] }],
      },
      terminalPreserved: true,
    },
  ] satisfies {
    name: string;
    overrides: Partial<AgentSessionLiveSnapshot>;
    terminalPreserved: boolean;
  }[];

  for (const status of ["error", "stopped"] as const) {
    test.each(cases)(`applies $name to ${status} in both projections`, (scenario) => {
      const current = createAgentSessionFixture({
        externalSessionId: "a",
        runtimeKind,
        workingDirectory,
        sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
        status,
        executionEpisodeId: "episode-1",
        runtimeStatusMessage: "Previous runtime message",
      });
      const incoming = snapshot("a", {
        repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
        executionEpisodeId: "episode-1",
        ...scenario.overrides,
      });
      const envelope = { type: "session_upsert", session: incoming } as const;
      const studio = getAgentSession(
        applyAgentSessionLiveDelta({
          current: replaceAgentSession(emptyAgentSessionCollection(), current),
          envelope,
        }),
        current,
      );
      const railCurrent: WorkspaceActivityProjection = {
        ...emptyWorkspaceActivityProjection(),
        sessions: new Map([
          [
            key("a"),
            {
              key: key("a"),
              parentKey: null,
              status,
              executionEpisodeId: current.executionEpisodeId,
              statusUnavailableReason: null,
              runtimeStatusMessage: current.runtimeStatusMessage,
              stopRequestedAt: null,
              pendingApprovals: [],
              pendingQuestions: [],
            },
          ],
        ]),
      };
      const expected = {
        status: scenario.terminalPreserved ? status : "idle",
        executionEpisodeId: incoming.executionEpisodeId ?? "episode-1",
        runtimeStatusMessage: scenario.terminalPreserved ? "Previous runtime message" : null,
        pendingUserMessageStartedAt: undefined,
        pendingApprovals: incoming.pendingApprovals,
        pendingQuestions: incoming.pendingQuestions,
      };

      expect(studio).toMatchObject(expected);
      expect(apply(railCurrent, envelope).sessions.get(key("a"))).toMatchObject(expected);
      expect(apply(railCurrent, sessionSnapshot([incoming])).sessions.get(key("a"))).toMatchObject(
        expected,
      );
    });
  }

  test.each(["session_finished", "session_error"] as const)(
    "keeps local stop intent distinct from rail observation for %s",
    (type) => {
      const incoming = snapshot("a", {
        activity: "running",
        repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
      });
      const current = createAgentSessionFixture({
        externalSessionId: "a",
        runtimeKind,
        workingDirectory,
        sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
        status: "running",
        stopRequestedAt: "2026-09-15T08:01:00.000Z",
      });
      const envelope = {
        type: "transcript_event",
        event: {
          type,
          externalSessionId: "a",
          sessionRef: incoming.ref,
          timestamp: "2026-09-15T08:01:01.000Z",
          message: "The operation was aborted",
        },
      } as const;
      const studio = getAgentSession(
        applyAgentSessionLiveDelta({
          current: replaceAgentSession(emptyAgentSessionCollection(), current),
          envelope,
        }),
        current,
      );
      const rail = apply(
        emptyWorkspaceActivityProjection(),
        sessionSnapshot([incoming]),
        envelope,
        { type: "session_upsert", session: { ...incoming, activity: "idle" } },
      ).sessions.get(key("a"));

      expect(studio?.status).toBe("stopped");
      expect(rail?.status).toBe(type === "session_error" ? "error" : "idle");
      expect(rail?.stopRequestedAt).toBeNull();
    },
  );
});

describe("applyWorkspaceActivityEnvelope", () => {
  test("marks the projection ready and keeps only snapshot sessions", () => {
    const projection = apply(
      emptyWorkspaceActivityProjection(),
      sessionSnapshot([snapshot("a", { activity: "running" }), snapshot("b")]),
      sessionSnapshot([snapshot("b")]),
    );

    expect(projection.hasSnapshot).toBe(true);
    expect([...projection.sessions.keys()]).toEqual([key("b")]);
    expect(badges(projection)).toEqual({
      inputRequired: false,
      error: false,
      active: false,
      statusUnavailableReason: null,
    });
  });

  test("reports running and waiting sessions side by side", () => {
    const projection = apply(
      emptyWorkspaceActivityProjection(),
      sessionSnapshot([
        snapshot("running", { activity: "running" }),
        snapshot("waiting", {
          activity: "waiting_for_question",
          pendingQuestions: [{ requestId: "q", questions: [] }],
        }),
      ]),
    );

    expect(badges(projection)).toEqual({
      inputRequired: true,
      error: false,
      active: true,
      statusUnavailableReason: null,
    });
  });

  test("attributes subagent pending input to its parent and ignores the subagent status", () => {
    const projection = apply(
      emptyWorkspaceActivityProjection(),
      sessionSnapshot([
        snapshot("parent"),
        snapshot("child", {
          parentExternalSessionId: "parent",
          activity: "running",
          pendingQuestions: [{ requestId: "q", questions: [] }],
        }),
      ]),
    );

    expect(badges(projection)).toEqual({
      inputRequired: true,
      error: false,
      active: false,
      statusUnavailableReason: null,
    });
  });

  test("derives the error badge from a session error transcript event", () => {
    const projection = apply(
      emptyWorkspaceActivityProjection(),
      sessionSnapshot([snapshot("a", { activity: "running" })]),
      sessionErrorEvent("a"),
    );

    expect(badges(projection)).toEqual({
      inputRequired: false,
      error: true,
      active: false,
      statusUnavailableReason: null,
    });
  });

  test("clears a preserved error when the session starts a new execution episode", () => {
    const failed = apply(
      emptyWorkspaceActivityProjection(),
      sessionSnapshot([snapshot("a", { activity: "running", executionEpisodeId: "episode-1" })]),
      sessionErrorEvent("a"),
    );
    expect(badges(failed)).toEqual({
      inputRequired: false,
      error: true,
      active: false,
      statusUnavailableReason: null,
    });

    const keptOverIdleReport = apply(
      failed,
      sessionSnapshot([snapshot("a", { activity: "idle", executionEpisodeId: "episode-1" })]),
    );
    expect(badges(keptOverIdleReport)).toEqual({
      inputRequired: false,
      error: true,
      active: false,
      statusUnavailableReason: null,
    });

    const newEpisode = apply(
      keptOverIdleReport,
      sessionSnapshot([snapshot("a", { activity: "idle", executionEpisodeId: "episode-2" })]),
    );
    expect(badges(newEpisode)).toEqual({
      inputRequired: false,
      error: false,
      active: false,
      statusUnavailableReason: null,
    });
  });

  test("clears a tile that transcript activity marked active when the session settles", () => {
    const ref = { ...liveScope, runtimeKind, workingDirectory, externalSessionId: "a" };
    const active = apply(emptyWorkspaceActivityProjection(), sessionSnapshot([snapshot("a")]), {
      type: "transcript_event",
      event: {
        type: "assistant_delta",
        channel: "text",
        messageId: "message-1",
        delta: "Background review complete.",
        externalSessionId: "a",
        sessionRef: ref,
        timestamp: "2026-09-15T08:01:00.000Z",
      },
    });
    expect(badges(active)).toEqual({
      inputRequired: false,
      error: false,
      active: true,
      statusUnavailableReason: null,
    });

    const settled = apply(active, {
      type: "transcript_event",
      event: {
        type: "session_idle",
        externalSessionId: "a",
        sessionRef: ref,
        timestamp: "2026-09-15T08:01:01.000Z",
      },
    });
    expect(badges(settled)).toEqual({
      inputRequired: false,
      error: false,
      active: false,
      statusUnavailableReason: null,
    });
  });

  test("drops a removed session", () => {
    const projection = apply(
      emptyWorkspaceActivityProjection(),
      sessionSnapshot([snapshot("a", { activity: "running" })]),
      {
        type: "session_removed",
        ref: { ...liveScope, runtimeKind, workingDirectory, externalSessionId: "a" },
      },
    );

    expect(projection.sessions.size).toBe(0);
    expect(badges(projection)).toEqual({
      inputRequired: false,
      error: false,
      active: false,
      statusUnavailableReason: null,
    });
  });

  test("records a fault reason and clears it on the next snapshot", () => {
    const faulted = apply(emptyWorkspaceActivityProjection(), {
      type: "fault",
      ...liveScope,
      message: "stream closed",
      operation: "list",
    });
    expect(faulted.unavailableReason).toBe("stream closed (during list)");

    expect(apply(faulted, sessionSnapshot([])).unavailableReason).toBeNull();
  });

  test("keeps a session-scoped fault on its session until the session updates", () => {
    const ready = apply(emptyWorkspaceActivityProjection(), sessionSnapshot([snapshot("a")]));
    const fault: AgentSessionLiveEnvelope = {
      type: "fault",
      ...liveScope,
      ref: snapshot("a").ref,
      message: "Codex thread reported a system error.",
      operation: "codex-live-session.process-event",
    };
    const faulted = applyWorkspaceActivityEnvelope(ready, fault);

    expect(faulted.sessions).toBe(ready.sessions);
    expect(faulted.hasSnapshot).toBe(true);
    expect(faulted.unavailableReason).toBeNull();
    expect(faulted.faults.get(key("a"))).toEqual({
      message: "Codex thread reported a system error. (during codex-live-session.process-event)",
      statusUnavailable: false,
    });
    expect(badges(faulted)).toEqual({
      inputRequired: false,
      error: false,
      active: false,
      statusUnavailableReason: null,
    });
    expect(applyWorkspaceActivityEnvelope(faulted, fault)).toBe(faulted);

    const updated = apply(faulted, { type: "session_upsert", session: snapshot("a") });
    expect(updated.faults.size).toBe(0);
    expect(apply(faulted, sessionSnapshot([snapshot("a")])).faults.size).toBe(0);
  });

  test("records when a session fault means that its status could not be read", () => {
    const ready = apply(emptyWorkspaceActivityProjection(), sessionSnapshot([snapshot("a")]));
    const faulted = apply(ready, {
      type: "fault",
      ...liveScope,
      ref: snapshot("a").ref,
      message: "Status read failed.",
      operation: "opencode-live-session.refresh-session",
      statusUnavailable: true,
    });

    expect(faulted.sessions.get(key("a"))?.statusUnavailableReason).toBe(
      "Status read failed. (during opencode-live-session.refresh-session)",
    );
    expect(faulted.faults.get(key("a"))?.statusUnavailable).toBe(true);
    const unchanged = apply(faulted, {
      type: "transcript_event",
      event: {
        type: "session_turn_finished",
        externalSessionId: "a",
        sessionRef: snapshot("a").ref,
        timestamp: "2026-09-15T08:01:01.000Z",
        completionId: "automatic-result",
        messageIds: [],
        turnOutcome: "completed",
      },
    });
    expect(unchanged).toBe(faulted);
    const recovered = apply(unchanged, {
      type: "transcript_event",
      event: {
        type: "session_status",
        externalSessionId: "a",
        sessionRef: snapshot("a").ref,
        timestamp: "2026-09-15T08:01:02.000Z",
        status: { type: "busy", message: null },
      },
    });
    expect(recovered.faults.size).toBe(0);
    expect(badges(recovered)).toEqual({
      inputRequired: false,
      error: false,
      active: true,
      statusUnavailableReason: null,
    });
    expect(apply(faulted, { type: "session_upsert", session: snapshot("a") }).faults.size).toBe(0);
  });

  test("returns the same reference when an envelope changes no badge input", () => {
    const projection = apply(emptyWorkspaceActivityProjection(), sessionSnapshot([snapshot("a")]));

    expect(
      applyWorkspaceActivityEnvelope(projection, {
        type: "session_removed",
        ref: { ...liveScope, runtimeKind, workingDirectory, externalSessionId: "missing" },
      }),
    ).toBe(projection);
  });
});
