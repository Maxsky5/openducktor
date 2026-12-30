import { describe, expect, test } from "bun:test";
import { createLiveSessionSnapshot } from "../../../test-support/agent-session-live-fixture";
import type { AgentSessionLiveSnapshot, SideChat, WorkspaceSession } from "@openducktor/contracts";
import {
  createAgentSessionCollection,
  emptyAgentSessionCollection,
  getAgentSession,
  listAgentSessions,
  replaceAgentSession,
} from "../../agent-session-collection";
import {
  applyAgentSessionLiveDelta,
  buildAgentSessionLiveCollection,
} from "./agent-session-live-projection";
import { markSessionHistoriesUnverified } from "../history/session-history-freshness";
import { applySideChatRecords } from "./side-chat-records";
import { createAgentSessionFixture } from "../../../test-support/shared-test-fixtures";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import {
  applyWorkspaceSessionRecords,
  workspaceSessionIdentity,
  workspaceSessionTitle,
  reconcileWorkspaceSessionTargetFaults,
  workspaceSessionTargetFaultKey,
} from "./workspace-session-records";
import { countMapCopies } from "../../../test-support/map-copy-count";
import { workspaceSessionRecord } from "../../../test-support/workspace-session-fixtures";

const record = (): WorkspaceSession =>
  workspaceSessionRecord("workspace-session-1", {
    externalSessionId: "native-1",
    executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
    generatedTitle: null,
  });
const snapshot = (entry: WorkspaceSession): AgentSessionLiveSnapshot =>
  createLiveSessionSnapshot(
    { ...workspaceSessionIdentity(entry)!, workspaceId: "workspace-1" },
    {
      repositoryScope: { kind: "repository", workspaceId: "workspace-1" },
      activity: "running",
      title: "Runtime title",
      startedAt: new Date(1000).toISOString(),
    },
  );

describe("Workspace Session records in the shared read model", () => {
  test("does not project drafts as runtime sessions or target faults", () => {
    const draft = { ...record(), externalSessionId: null };
    const collection = emptyAgentSessionCollection();
    expect(workspaceSessionIdentity(draft)).toBeNull();
    expect(applyWorkspaceSessionRecords(collection, [draft], "workspace-1")).toBe(collection);
    expect(
      reconcileWorkspaceSessionTargetFaults(new Map(), collection, [draft], "/repo").size,
    ).toBe(0);
  });
  test("hydrates idle sessions once for unchanged records and uses durable titles", () => {
    const entry = record();
    const collection = applyWorkspaceSessionRecords(
      emptyAgentSessionCollection(),
      [entry],
      "workspace-1",
    );
    const session = getAgentSession(collection, workspaceSessionIdentity(entry));
    expect(session).toMatchObject({
      status: "idle",
      title: "Untitled session",
      historyLoadState: "not_requested",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
    });
    const unchanged = applyWorkspaceSessionRecords(collection, [{ ...entry }], "workspace-1");
    expect(unchanged).toBe(collection);
    expect(getAgentSession(unchanged, workspaceSessionIdentity(entry))).toBe(session);
    expect(
      workspaceSessionTitle({ ...entry, generatedTitle: "Generated", manualTitle: "Manual" }),
    ).toBe("Manual");
    expect(workspaceSessionTitle({ ...entry, generatedTitle: "Generated" })).toBe("Generated");
  });

  test("reads history again when a chat returns to the same runner and directory", () => {
    const home = record();
    const away = { ...home, runnerId: "00000000-0000-4000-8000-000000000002" };
    const other = workspaceSessionRecord("other");
    const initial = applyWorkspaceSessionRecords(
      emptyAgentSessionCollection(),
      [home, other],
      "workspace-1",
    );
    const identity = workspaceSessionIdentity(home)!;
    const loaded = replaceAgentSession(initial, {
      ...getAgentSession(initial, identity)!,
      historyLoadState: "loaded",
    });
    const moved = applyWorkspaceSessionRecords(loaded, [away], "workspace-1");
    const returned = applyWorkspaceSessionRecords(moved, [home], "workspace-1");
    expect(getAgentSession(returned, identity)?.historyLoadState).toBe("not_requested");
    expect(getAgentSession(returned, workspaceSessionIdentity(away))).toBeNull();
    expect(getAgentSession(returned, workspaceSessionIdentity(other))).toBe(
      getAgentSession(initial, workspaceSessionIdentity(other)),
    );
  });

  test("reconciles workspace side chats together and keeps live approvals and unchanged records", () => {
    const workspaceId = "workspace-1";
    const child = (id: string): Extract<SideChat, { kind: "workspace_session" }> => ({
      id,
      kind: "workspace_session",
      parent: { kind: "workspace_session", workspaceId, sessionId: "parent" },
      used: true,
      readOnly: false,
      record: { ...record(), id, externalSessionId: id },
    });
    const first = child("first");
    const second = child("second");
    const live = snapshot(first.record);
    live.pendingApprovals = [
      { requestId: "approval", requestType: "command_execution", title: "Run command" },
    ];
    const projected = buildAgentSessionLiveCollection({
      current: emptyAgentSessionCollection(),
      snapshots: [live],
    });
    const initial = applySideChatRecords(projected, [first, second], workspaceId);
    expect(applySideChatRecords(initial, [first, second], workspaceId)).toBe(initial);
    const renamed = { ...first, record: { ...first.record, manualTitle: "Renamed" } };
    const updated = applySideChatRecords(initial, [renamed, child("third")], workspaceId);
    expect(getAgentSession(updated, live.ref)).toMatchObject({
      sideChatId: "first",
      title: "Renamed",
      pendingApprovals: [{ requestId: "approval" }],
    });
    expect(getAgentSession(updated, workspaceSessionIdentity(second.record))).toBeNull();
    expect(getAgentSession(updated, { ...live.ref, externalSessionId: "third" })?.sideChatId).toBe(
      "third",
    );
    expect(getAgentSession(initial, workspaceSessionIdentity(second.record))?.sideChatId).toBe(
      "second",
    );
  });

  test("retains loaded history when an authoritative snapshot omits the session", () => {
    const entry = record();
    let current = applyWorkspaceSessionRecords(
      buildAgentSessionLiveCollection({
        current: emptyAgentSessionCollection(),
        snapshots: [snapshot(entry)],
      }),
      [entry],
      "workspace-1",
    );
    const session = getAgentSession(current, workspaceSessionIdentity(entry))!;
    current = replaceAgentSession(current, {
      ...session,
      historyLoadState: "loaded",
      pendingUserMessageStartedAt: 2000,
    });
    const projected = buildAgentSessionLiveCollection({ current, snapshots: [] });
    const retained = getAgentSession(
      applyWorkspaceSessionRecords(projected, [entry], "workspace-1", current),
      workspaceSessionIdentity(entry),
    );
    expect(retained).toMatchObject({
      status: "idle",
      livePresence: "absent",
      historyLoadState: "loaded",
      pendingUserMessageStartedAt: undefined,
    });
    expect(retained?.messages).toBe(session.messages);
  });

  test("ends the live state of a working chat that a snapshot after a gap omits", () => {
    const entry = record();
    const identity = workspaceSessionIdentity(entry)!;
    const live: AgentSessionLiveSnapshot = {
      ...snapshot(entry),
      goal: { objective: "Ship the greeting", status: "active" },
      composerPrediction: { turnId: "turn-1", text: "Run the tests" },
      backgroundTasks: [
        { taskId: "task-1", kind: "command", title: "bun run dev", stop: { allowed: true } },
      ],
    };
    const working = applyWorkspaceSessionRecords(
      buildAgentSessionLiveCollection({
        current: emptyAgentSessionCollection(),
        snapshots: [live],
      }),
      [entry],
      "workspace-1",
    );
    const current = markSessionHistoriesUnverified(
      replaceAgentSession(working, {
        ...getAgentSession(working, identity)!,
        historyLoadState: "loaded",
      }),
      identity.runnerId,
    );
    expect(getAgentSession(current, identity)).toMatchObject({
      status: "running",
      goal: live.goal,
      backgroundTasks: live.backgroundTasks,
      historyLoadState: "unverified",
    });

    const settled = getAgentSession(
      applyWorkspaceSessionRecords(
        buildAgentSessionLiveCollection({ current, snapshots: [] }),
        [entry],
        "workspace-1",
        current,
      ),
      identity,
    );
    expect(settled).toMatchObject({
      status: "idle",
      livePresence: "absent",
      historyLoadState: "stale",
    });
    expect(settled?.goal).toBeUndefined();
    expect(settled?.backgroundTasks).toBeUndefined();
    expect(settled?.composerPrediction).toBeUndefined();
  });

  test("durable model wins while a null record can use the live model without writing", () => {
    const entry = record();
    const live = {
      ...snapshot(entry),
      model: { runtimeKind: "codex" as const, providerId: "openai", modelId: "live" },
    };
    const current = buildAgentSessionLiveCollection({
      current: emptyAgentSessionCollection(),
      snapshots: [live],
    });
    expect(
      getAgentSession(
        applyWorkspaceSessionRecords(current, [entry], "workspace-1"),
        workspaceSessionIdentity(entry),
      )?.selectedModel?.modelId,
    ).toBe("live");
    entry.selectedModel = { runtimeKind: "codex", providerId: "openai", modelId: "saved" };
    expect(
      getAgentSession(
        applyWorkspaceSessionRecords(current, [entry], "workspace-1"),
        workspaceSessionIdentity(entry),
      )?.selectedModel?.modelId,
    ).toBe("saved");
    expect(entry.updatedAt).toBe(1000);
  });

  test("keeps the shown model of a session while its model changes save", () => {
    const entry = record();
    entry.selectedModel = { runtimeKind: "codex", providerId: "openai", modelId: "first" };
    const identity = workspaceSessionIdentity(entry)!;
    const hydrated = applyWorkspaceSessionRecords(
      emptyAgentSessionCollection(),
      [entry],
      "workspace-1",
    );
    const session = getAgentSession(hydrated, identity)!;
    const pending = replaceAgentSession(hydrated, {
      ...session,
      selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "second" },
      modelUpdatePending: true,
    });

    // The saved record of the first change arrives while the second change saves.
    expect(
      getAgentSession(applyWorkspaceSessionRecords(pending, [entry], "workspace-1"), identity)
        ?.selectedModel?.modelId,
    ).toBe("second");
  });

  test("reports a directory mismatch without changing the stored target", () => {
    const entry = record();
    const live = snapshot(entry);
    live.ref.workingDirectory = "/other";
    const current = buildAgentSessionLiveCollection({
      current: emptyAgentSessionCollection(),
      snapshots: [live],
    });
    const selected = getAgentSession(
      applyWorkspaceSessionRecords(current, [entry], "workspace-1"),
      workspaceSessionIdentity(entry),
    );
    expect(selected?.status).toBe("idle");
    const faults = reconcileWorkspaceSessionTargetFaults(new Map(), current, [entry], "/repo");
    expect(
      faults.get(workspaceSessionTargetFaultKey("/repo", workspaceSessionIdentity(entry)!))
        ?.message,
    ).toContain("does not match stored target '/repo'");
    expect(entry.executionTarget.workingDirectory).toBe("/repo");
  });

  test("a correct snapshot clears a target fault without retaining a terminal error", () => {
    const entry = record();
    const wrong = snapshot(entry);
    wrong.ref.workingDirectory = "/other";
    const mismatched = applyWorkspaceSessionRecords(
      buildAgentSessionLiveCollection({
        current: emptyAgentSessionCollection(),
        snapshots: [wrong],
      }),
      [entry],
      "workspace-1",
    );
    const faults = reconcileWorkspaceSessionTargetFaults(
      new Map([["stream-fault", { message: "Unrelated fault" }]]),
      mismatched,
      [entry],
      "/repo",
    );
    expect(faults.size).toBe(2);
    const correct = applyWorkspaceSessionRecords(
      buildAgentSessionLiveCollection({
        current: mismatched,
        snapshots: [snapshot(entry)],
      }),
      [entry],
      "workspace-1",
      mismatched,
    );
    expect(getAgentSession(correct, workspaceSessionIdentity(entry))?.status).toBe("running");
    const recovered = reconcileWorkspaceSessionTargetFaults(faults, correct, [entry], "/repo");
    expect([...recovered]).toEqual([["stream-fault", { message: "Unrelated fault" }]]);
  });

  test("keeps the workspace attribution and approvals through live updates", () => {
    const entry = record();
    const initial = applyWorkspaceSessionRecords(
      emptyAgentSessionCollection(),
      [entry],
      "workspace-1",
    );
    const live = {
      ...snapshot(entry),
      activity: "waiting_for_permission" as const,
      pendingApprovals: [
        { requestId: "approval", requestType: "command_execution" as const, title: "Run command" },
      ],
    };
    const projected = applyAgentSessionLiveDelta({
      current: initial,
      envelope: { type: "session_upsert", session: live },
    });
    expect(getAgentSession(projected, workspaceSessionIdentity(entry))?.sessionAssociation).toEqual(
      {
        kind: "repository",
        workspaceId: "workspace-1",
      },
    );
    const selected = getAgentSession(
      applyWorkspaceSessionRecords(
        projected,
        [{ ...entry, manualTitle: "Renamed" }],
        "workspace-1",
      ),
      workspaceSessionIdentity(entry),
    );
    expect(selected?.status).toBe("idle");
    expect(selected?.pendingApprovals).toHaveLength(1);
    expect(selected?.title).toBe("Renamed");
  });

  test("copies the collection once for any number of records", () => {
    const records = Array.from({ length: 20 }, (_, index) => ({
      ...record(),
      id: `chat-${index}`,
      externalSessionId: `native-${index}`,
    }));
    let collection = applyWorkspaceSessionRecords(
      emptyAgentSessionCollection(),
      records,
      "workspace-1",
    );
    const renamed = records.map((entry) => ({ ...entry, manualTitle: "Renamed" }));
    const copies = countMapCopies(() => {
      collection = applyWorkspaceSessionRecords(collection, renamed, "workspace-1");
    });
    expect(copies).toBe(1);
    expect(listAgentSessions(collection).map((session) => session.externalSessionId)).toEqual(
      records.map((entry) => entry.externalSessionId),
    );
  });

  describe("target faults", () => {
    const liveIn = (workingDirectory: string, overrides: Partial<AgentSessionState> = {}) =>
      createAgentSessionFixture({
        ...workspaceSessionIdentity(record())!,
        workingDirectory,
        livePresence: "present",
        ...overrides,
      });
    const faultMessage = (sessions: AgentSessionState[]) =>
      reconcileWorkspaceSessionTargetFaults(
        new Map(),
        createAgentSessionCollection(sessions),
        [record()],
        "workspace-1",
      ).get(workspaceSessionTargetFaultKey("workspace-1", workspaceSessionIdentity(record())!))
        ?.message;

    test.each([["/first", "/second"] as const, ["/second", "/first"] as const])(
      "names the first live session with the same ID in another folder: %s before %s",
      (first, second) => {
        expect(faultMessage([liveIn("/repo"), liveIn(first), liveIn(second)])).toContain(
          `'${first}' does not match stored target '/repo'`,
        );
      },
    );

    test("ignores a session that is not present, and one of another runtime kind", () => {
      const absent = liveIn("/absent", { livePresence: "absent" });
      const otherKind = liveIn("/other-kind", { runtimeKind: "opencode" });
      expect(faultMessage([absent, otherKind])).toBeUndefined();
      expect(faultMessage([absent, otherKind, liveIn("/live")])).toContain("'/live'");
    });

    test("reads each session a fixed number of times for any number of records", () => {
      let reads = 0;
      const sessions = Array.from({ length: 20 }, (_, index) => {
        const session = liveIn("/repo", { externalSessionId: `native-${index}` });
        return Object.defineProperty(session, "runtimeKind", {
          enumerable: true,
          get: () => {
            reads += 1;
            return "codex";
          },
        });
      });
      const collection = createAgentSessionCollection(sessions);
      const readsFor = (count: number): number => {
        reads = 0;
        reconcileWorkspaceSessionTargetFaults(
          new Map(),
          collection,
          sessions.slice(0, count).map(({ externalSessionId }) => ({
            ...record(),
            id: externalSessionId,
            externalSessionId,
          })),
          "workspace-1",
        );
        return reads;
      };
      expect(readsFor(20)).toBe(readsFor(1));
    });
  });
});
