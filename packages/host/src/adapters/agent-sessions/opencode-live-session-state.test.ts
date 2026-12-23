import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { describe, expect, test } from "bun:test";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import type { AgentSessionSummary } from "@openducktor/core";
import { HostValidationError } from "../../effect/host-errors";
import type { OpenCodeRuntimeInstance } from "./opencode-live-session-normalization";
import { createOpenCodeLiveSessionState } from "./opencode-live-session-state";

const repoScope = { runnerId: TEST_RUNNER_ID, workspaceId: "repo" } as const;

const REPO = { runnerId: TEST_RUNNER_ID, workspaceId: "repo" };

const runtime: OpenCodeRuntimeInstance = {
  kind: "opencode",
  runtimeProfileId: "opencode",
  runtimeId: "runtime-1",
  runtimeRoute: { type: "local_http", endpoint: "http://127.0.0.1:43123" },
  startedAt: "2026-07-16T10:00:00.000Z",
  descriptor: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
};

const summary = (externalSessionId = "session-1"): AgentSessionSummary => ({
  externalSessionId,
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
  title: "OpenDucktor session",
  sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
  startedAt: "2026-07-16T10:01:00.000Z",
  status: "running",
});

const createState = () => {
  let nextOccurrence = 1;
  return createOpenCodeLiveSessionState({
    resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
    runtime,
    nextOccurrenceId: () => `opaque-${nextOccurrence++}`,
  });
};

type LiveState = ReturnType<typeof createState>;
type SessionSources = Parameters<LiveState["applySessionSources"]>[1]["sources"];

type SessionLocation = { externalSessionId: string; workingDirectory: string };

const applySources = (state: LiveState, sources: SessionSources) =>
  state.applySessionSources(REPO, { sources, failures: [] }, state.readStart());

const statusFailure = (ref: SessionLocation) => ({
  ...repoScope,
  externalSessionId: ref.externalSessionId,
  workingDirectory: ref.workingDirectory,
  message: "status failed",
});

const failStatusRead = (state: LiveState, ref: SessionLocation) =>
  state.applySessionSources(
    REPO,
    { sources: [], failures: [statusFailure(ref)] },
    state.readStart(),
  );

const sourceFor = (
  ref: SessionLocation,
  overrides: Partial<SessionSources[number]> = {},
): SessionSources[number] => ({
  ...repoScope,
  externalSessionId: ref.externalSessionId,
  workingDirectory: ref.workingDirectory,
  sessionAssociation: summary(ref.externalSessionId).sessionAssociation,
  title: "OpenDucktor session",
  startedAt: "2026-07-16T10:01:00.000Z",
  runtimeActivity: "running",
  pendingApprovals: [],
  pendingQuestions: [],
  ...overrides,
});

describe("OpenCode host live-session state", () => {
  test("starts empty and adds a session from an OpenDucktor control result", () => {
    const state = createState();

    expect(state.listSnapshots()).toEqual([]);

    state.applyControlSummary(REPO, summary());

    expect(state.listSnapshots()).toEqual([
      expect.objectContaining({
        ref: expect.objectContaining({ externalSessionId: "session-1" }),
        title: "OpenDucktor session",
      }),
    ]);
  });

  test("indexes external ids through replacement, ambiguity, removal, and release", () => {
    const state = createState();
    expect(state.refForExternalSession("session-1")).toBeNull();
    state.applyControlSummary(REPO, summary());
    const first = state.refForExternalSession("session-1");
    if (!first) throw new Error("Expected a live session reference.");
    state.applyControlSummary(REPO, { ...summary(), title: "Updated title" });
    expect(state.refForExternalSession("session-1")).toEqual(first);
    state.applyControlSummary(REPO, { ...summary(), workingDirectory: "/other" });
    expect(() => state.refForExternalSession("session-1")).toThrow("ambiguous session id");
    state.removeSession(first);
    const remaining = state.refForExternalSession("session-1");
    expect(remaining?.workingDirectory).toBe("/other");
    state.release();
    expect(state.refForExternalSession("session-1")).toBeNull();
    state.applyControlSummary(REPO, summary());
    expect(state.refForExternalSession("session-1")).toEqual(first);
  });

  test("retains and resolves pending input from runtime events", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary());
    const ref = state.listSnapshots()[0]?.ref;
    if (!ref) {
      throw new Error("Expected a live OpenDucktor session.");
    }

    state.applyEvent(ref, {
      type: "approval_required",
      externalSessionId: "session-1",
      timestamp: "2026-07-16T10:02:00.000Z",
      requestId: "native-approval-1",
      requestType: "command_execution",
      title: "Run command",
    });
    const occurrenceId = state.listSnapshots()[0]?.pendingApprovals[0]?.requestId;
    expect(occurrenceId).toBe("opaque-1");
    if (!occurrenceId) {
      throw new Error("Expected a pending approval occurrence.");
    }
    expect(state.requirePendingRoute(ref, occurrenceId, "approval").nativeRequestId).toBe(
      "native-approval-1",
    );

    state.applyEvent(ref, {
      type: "approval_resolved",
      externalSessionId: "session-1",
      timestamp: "2026-07-16T10:03:00.000Z",
      requestId: "native-approval-1",
    });

    expect(state.listSnapshots()[0]?.pendingApprovals).toEqual([]);
  });

  test("keeps pending input authoritative when a later control summary arrives", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary());
    const ref = state.listSnapshots()[0]?.ref;
    if (!ref) {
      throw new Error("Expected a live OpenDucktor session.");
    }
    state.applyEvent(ref, {
      type: "approval_required",
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-07-16T10:01:00.000Z",
      requestId: "permission-1",
      requestType: "file_change",
      title: "Edit a file",
    });

    state.applyControlSummary(REPO, { ...summary(), status: "idle" });

    expect(state.listSnapshots()[0]).toMatchObject({
      activity: "waiting_for_permission",
      pendingApprovals: [expect.objectContaining({ requestId: "opaque-1" })],
    });
  });

  test("a failed native subagent without a child session cannot settle or rename its parent", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parent = state.listSnapshots()[0]!;
    const changes = state.applyEvent(parent.ref, {
      type: "assistant_part",
      externalSessionId: "parent",
      timestamp: "2026-07-16T10:02:00.000Z",
      part: {
        kind: "subagent",
        messageId: "reply",
        partId: "call:subagent",
        correlationKey: "call",
        description: "Poem via Codex",
        status: "error",
        error: "Model unavailable",
      },
    });
    expect(changes).toEqual([]);
    expect(state.listSnapshots()).toEqual([parent]);
  });

  test("admits descendants only through registered parent lineage", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }

    state.applyEvent(parentRef, {
      type: "question_required",
      externalSessionId: "parent",
      timestamp: "2026-07-16T10:02:00.000Z",
      requestId: "native-question-1",
      parentExternalSessionId: "parent",
      childExternalSessionId: "child",
      questions: [],
    });
    state.applyEvent(parentRef, {
      type: "approval_required",
      externalSessionId: "parent",
      timestamp: "2026-07-16T10:03:00.000Z",
      requestId: "native-approval-1",
      requestType: "command_execution",
      title: "Run command",
      parentExternalSessionId: "child",
      childExternalSessionId: "grandchild",
    });

    expect(state.refForExternalSession("child")?.externalSessionId).toBe("child");
    expect(state.refForExternalSession("grandchild")?.externalSessionId).toBe("grandchild");
    expect(state.listSnapshots()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ref: expect.objectContaining({ externalSessionId: "parent" }) }),
        expect.objectContaining({
          ref: expect.objectContaining({ externalSessionId: "child" }),
          parentExternalSessionId: "parent",
          pendingQuestions: [expect.objectContaining({ requestId: "opaque-1" })],
        }),
        expect.objectContaining({
          ref: expect.objectContaining({ externalSessionId: "grandchild" }),
          parentExternalSessionId: "child",
          pendingApprovals: [expect.objectContaining({ requestId: "opaque-2" })],
        }),
      ]),
    );
  });

  test("rejects a descendant event whose parent was not registered", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }

    expect(() =>
      state.applyEvent(parentRef, {
        type: "approval_required",
        externalSessionId: "parent",
        timestamp: "2026-07-16T10:02:00.000Z",
        requestId: "native-approval-1",
        requestType: "command_execution",
        title: "Run command",
        parentExternalSessionId: "unknown-parent",
        childExternalSessionId: "child",
      }),
    ).toThrow("names unregistered parent 'unknown-parent'");
  });

  test("keeps context demand-driven and removes a controlled session tree", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary());
    const ref = state.listSnapshots()[0]?.ref;
    if (!ref) {
      throw new Error("Expected a live OpenDucktor session.");
    }

    expect(state.applyLoadedContext(ref, { totalTokens: 42 }, state.readStart())).toMatchObject({
      value: { totalTokens: 42 },
      changes: [{ type: "session_upsert" }],
    });
    expect(state.removeSession(ref)).toEqual([{ type: "session_removed", ref }]);
    expect(state.listSnapshots()).toEqual([]);
  });

  test("gives context that loaded before the session to its first snapshot", () => {
    const state = createState();
    const ref = {
      ...repoScope,
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
    } as const;
    expect(state.applyLoadedContext(ref, { totalTokens: 42 }, state.readStart())).toEqual({
      value: { totalTokens: 42 },
      changes: [],
    });
    expect(state.applyControlSummary(REPO, summary())).toEqual([
      {
        type: "session_upsert",
        snapshot: expect.objectContaining({ contextUsage: { totalTokens: 42 } }),
      },
    ]);
  });

  test("keeps the context of live sessions when a missing one has the same external id", () => {
    const state = createState();
    state.setContext("session-1", { totalTokens: 7 });
    for (const workingDirectory of ["/repo/worktree", "/other"]) {
      state.applyControlSummary(REPO, { ...summary(), workingDirectory });
    }
    const live = state.listSnapshots();
    const missing = {
      ...repoScope,
      runtimeKind: "opencode",
      workingDirectory: "/missing",
      externalSessionId: "session-1",
    } as const;
    expect(state.applyLoadedContext(missing, { totalTokens: 42 }, state.readStart())).toEqual({
      value: { totalTokens: 42 },
      changes: [],
    });
    expect(state.applyControlSummary(REPO, summary())).toEqual([]);
    expect(state.listSnapshots()).toEqual(live);
  });

  const inDirectory = (workingDirectory: string) =>
    ({
      ...repoScope,
      runtimeKind: "opencode",
      workingDirectory,
      externalSessionId: "session-1",
    }) as const;

  test("keeps early context in its directory when sources share an external id", () => {
    const state = createState();
    const [a, b] = [inDirectory("/a"), inDirectory("/b")];
    state.applyLoadedContext(a, { totalTokens: 42 }, state.readStart());
    applySources(state, [sourceFor(b)]);
    expect(state.contextUsage(b)).toBeNull();
    applySources(state, [sourceFor(a), sourceFor(b)]);
    expect(state.contextUsage(a)).toEqual({ totalTokens: 42 });
    // The refresh reads the usage of each session again.
    applySources(state, [sourceFor(a), sourceFor(b)]);
    expect(state.contextUsage(a)).toEqual({ totalTokens: 42 });
    expect(state.contextUsage(b)).toBeNull();
  });

  test.each([
    ["before", ["/b", "/a"]],
    ["after", ["/a", "/b"]],
  ])("keeps early context from a control summary %s its own", (_order, directories) => {
    const state = createState();
    state.applyLoadedContext(inDirectory("/a"), { totalTokens: 42 }, state.readStart());
    for (const workingDirectory of directories) {
      state.applyControlSummary(REPO, { ...summary(), workingDirectory });
    }
    expect(state.contextUsage(inDirectory("/a"))).toEqual({ totalTokens: 42 });
    expect(state.contextUsage(inDirectory("/b"))).toBeNull();
  });

  test("drops early context after a reset signal and a release", () => {
    const state = createState();
    const ref = inDirectory("/repo/worktree");
    state.applyLoadedContext(ref, { totalTokens: 42 }, state.readStart());
    state.setContext("session-1", null);
    state.applyControlSummary(REPO, summary());
    expect(state.contextUsage(ref)).toBeNull();
    state.release();
    state.applyLoadedContext(ref, { totalTokens: 42 }, state.readStart());
    state.release();
    state.applyControlSummary(REPO, summary());
    expect(state.contextUsage(ref)).toBeNull();
  });

  test("retains early context and updates only the matching session", () => {
    const state = createState();
    expect(state.setContext("session-1", { totalTokens: 42 })).toEqual([]);
    expect(state.listSnapshots()).toEqual([]);
    state.applyControlSummary(REPO, summary());
    state.applyControlSummary(REPO, summary("session-2"));
    const ref = state.refForExternalSession("session-1");
    if (!ref) throw new Error("Expected a live session reference.");
    expect(state.contextUsage(ref)).toEqual({ totalTokens: 42 });

    expect(state.setContext("session-1", { totalTokens: 84 })).toEqual([
      {
        type: "session_upsert",
        snapshot: expect.objectContaining({ ref, contextUsage: { totalTokens: 84 } }),
      },
    ]);
    expect(state.contextUsage(ref)).toEqual({ totalTokens: 84 });
    expect(state.listSnapshots()).toContainEqual(
      expect.objectContaining({
        ref: expect.objectContaining({ externalSessionId: "session-2" }),
        contextUsage: null,
      }),
    );
    expect(state.setContext("session-1", { totalTokens: 84 })).toEqual([]);
  });

  test("rejects ambiguous context updates without changing state and resumes after removal", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary());
    const first = state.refForExternalSession("session-1");
    if (!first) throw new Error("Expected a live session reference.");
    state.setContext("session-1", { totalTokens: 42 });
    state.applyControlSummary(REPO, { ...summary(), workingDirectory: "/other" });
    const before = state.listSnapshots();

    expect(() => state.setContext("session-1", { totalTokens: 84 })).toThrow(HostValidationError);
    state.applyControlSummary(REPO, summary());
    expect(state.listSnapshots()).toEqual(before);

    state.removeSession(first);
    expect(state.setContext("session-1", { totalTokens: 84 })).toEqual([
      {
        type: "session_upsert",
        snapshot: expect.objectContaining({
          ref: { ...first, workingDirectory: "/other" },
          contextUsage: { totalTokens: 84 },
        }),
      },
    ]);
  });

  test("removes a vanished descendant when the runtime list omits it", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    state.applyEvent(parentRef, {
      type: "question_required",
      externalSessionId: "parent",
      timestamp: "2026-07-16T10:02:00.000Z",
      requestId: "native-question-1",
      parentExternalSessionId: "parent",
      childExternalSessionId: "child",
      questions: [],
    });

    applySources(state, [
      {
        ...repoScope,
        externalSessionId: "parent",
        workingDirectory: parentRef.workingDirectory,
        sessionAssociation: { kind: "unbound" },
        title: "OpenDucktor session",
        startedAt: "2026-07-16T10:01:00.000Z",
        runtimeActivity: "idle",
        pendingApprovals: [],
        pendingQuestions: [],
      },
    ]);

    expect(state.listSnapshots().map((snapshot) => snapshot.ref.externalSessionId)).toEqual([
      "parent",
    ]);
  });

  test("removes a session when the runtime list omits it", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }

    expect(applySources(state, [])).toEqual([
      { type: "session_removed", ref: parentRef, provenance: "baseline" },
    ]);
    expect(state.listSnapshots()).toEqual([]);
  });

  test("checks a child approval against the policy of its workflow session", () => {
    const policyReads: (string | null)[] = [];
    const state = createOpenCodeLiveSessionState({
      // The workflow session keeps a read-only policy; a role save made the current role writable.
      resolveWorkflowRolePolicy: ({ externalSessionId }) => {
        policyReads.push(externalSessionId);
        return { tools: [], readOnly: externalSessionId === "parent" };
      },
      runtime,
      nextOccurrenceId: () => "opaque-1",
    });
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]!.ref;
    // The runtime list gives the delegated child the inherited workflow scope.
    applySources(state, [
      sourceFor(parentRef),
      sourceFor(
        { externalSessionId: "child", workingDirectory: parentRef.workingDirectory },
        { parentExternalSessionId: "parent" },
      ),
    ]);
    const childRef = state.refForExternalSession("child")!;
    state.applyEvent(childRef, {
      type: "approval_required",
      externalSessionId: "child",
      timestamp: "2026-07-16T10:02:00.000Z",
      requestId: "child-edit",
      requestType: "file_change",
      title: "Edit",
      action: { name: "write" },
      mutation: "mutating",
    });
    const child = state.listSnapshots().find(({ ref }) => ref.externalSessionId === "child")!;
    const route = state.requirePendingRoute(
      childRef,
      child.pendingApprovals[0]!.requestId,
      "approval",
    );

    expect(() => state.assertApprovalAllowed(route, "approve_once")).toThrow(
      "The build role cannot approve this OpenCode operation.",
    );
    expect(policyReads).toEqual(["parent"]);
  });

  test("blocks child approval when a refresh drops its parent after a new request", () => {
    const state = createState();
    state.applyControlSummary(REPO, {
      ...summary("parent"),
      sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "qa" },
    });
    const parentRef = state.listSnapshots()[0]!.ref;
    const readStart = state.readStart();
    state.applyEvent(parentRef, {
      type: "approval_required",
      externalSessionId: "parent",
      childExternalSessionId: "child",
      parentExternalSessionId: "parent",
      timestamp: "2026-07-16T10:02:00.000Z",
      requestId: "child-edit",
      requestType: "file_change",
      title: "Edit",
      action: { name: "write" },
      mutation: "mutating",
    });

    expect(state.applySessionSources(REPO, { sources: [], failures: [] }, readStart)).toEqual([
      { type: "session_removed", ref: parentRef, provenance: "baseline" },
    ]);
    const child = state.listSnapshots()[0]!;
    expect(child.ref.externalSessionId).toBe("child");
    expect(child.parentExternalSessionId).toBe("parent");
    const requestId = child.pendingApprovals[0]!.requestId;
    const route = state.requirePendingRoute(child.ref, requestId, "approval");
    for (const outcome of ["approve_once", "approve_session"] as const) {
      expect(() => state.assertApprovalAllowed(route, outcome)).toThrow(
        "parent 'parent' is no longer registered",
      );
    }
    expect(state.requirePendingRoute(child.ref, requestId, "approval")).toEqual(route);
    expect(() => state.assertApprovalAllowed(route, "reject")).not.toThrow();
    state.completePendingReply(route);
    expect(state.listSnapshots()[0]?.pendingApprovals).toEqual([]);
  });

  test("keeps a session when its runtime directory read fails", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    const message = `Failed to refresh OpenCode session 'parent' in '${parentRef.workingDirectory}': status failed`;

    expect(failStatusRead(state, parentRef)).toEqual([
      {
        type: "session_upsert",
        provenance: "baseline",
        snapshot: expect.objectContaining({
          ref: parentRef,
          activity: "running",
          statusUnavailableReason: message,
        }),
      },
      {
        type: "fault",
        ...repoScope,
        ref: parentRef,
        provenance: "baseline",
        operation: "opencode-live-session.refresh-session",
        message,
        statusUnavailable: true,
      },
    ]);
    expect(state.listSnapshots()).toHaveLength(1);
  });

  test("keeps a failed status read through context and title updates", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    failStatusRead(state, parentRef);

    expect(state.setContext("parent", { totalTokens: 84 })).toEqual([
      {
        type: "session_upsert",
        snapshot: expect.objectContaining({ statusUnavailableReason: expect.any(String) }),
      },
    ]);
    state.applyControlSummary(
      REPO,
      { ...summary("parent"), title: "Renamed" },
      { keepActivity: true },
    );
    expect(state.listSnapshots()[0]).toMatchObject({
      title: "Renamed",
      statusUnavailableReason: expect.any(String),
    });
  });

  test("reports recovery when an unchanged status read succeeds after a failure", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    const sameSource = sourceFor(parentRef);
    expect(applySources(state, [sameSource])).toEqual([]);
    failStatusRead(state, parentRef);

    const recovered = applySources(state, [sameSource]);

    expect(recovered).toEqual([
      {
        type: "session_upsert",
        provenance: "baseline",
        snapshot: expect.objectContaining({ activity: "running" }),
      },
    ]);
    expect(
      recovered[0]?.type === "session_upsert" ? recovered[0].snapshot : null,
    ).not.toHaveProperty("statusUnavailableReason");
  });

  test("clears a failed status read when a live status event arrives", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    failStatusRead(state, parentRef);

    state.applyEvent(parentRef, {
      type: "session_idle",
      externalSessionId: "parent",
      timestamp: "2026-07-16T10:05:00.000Z",
    });

    expect(state.listSnapshots()[0]).toMatchObject({ activity: "idle" });
    expect(state.listSnapshots()[0]).not.toHaveProperty("statusUnavailableReason");
  });

  test("marks a failed status read that overlaps a context update", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    const readStart = state.readStart();
    state.setContext("parent", { totalTokens: 84 });

    const changes = state.applySessionSources(
      REPO,
      { sources: [], failures: [statusFailure(parentRef)] },
      readStart,
    );

    expect(changes.map((change) => change.type)).toEqual(["session_upsert", "fault"]);
    expect(state.listSnapshots()[0]).toMatchObject({
      activity: "running",
      contextUsage: { totalTokens: 84 },
      statusUnavailableReason: expect.any(String),
    });
  });

  test("keeps workflow scope, context, and title when a recovery read sets only status", () => {
    const state = createState();
    state.applyControlSummary(REPO, {
      ...summary("parent"),
      sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "qa" },
    });
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    failStatusRead(state, parentRef);
    const readStart = state.readStart();
    state.setContext("parent", { totalTokens: 84 });
    state.applyControlSummary(
      REPO,
      {
        ...summary("parent"),
        title: "Renamed",
        sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "qa" },
      },
      { keepActivity: true },
    );

    const changes = state.applySessionSources(
      REPO,
      { sources: [sourceFor(parentRef, { runtimeActivity: "idle" })], failures: [] },
      readStart,
    );

    expect(changes).toEqual([
      {
        type: "session_upsert",
        provenance: "baseline",
        snapshot: expect.objectContaining({
          activity: "idle",
          title: "Renamed",
          contextUsage: { totalTokens: 84 },
        }),
      },
    ]);
    expect(state.listSnapshots()[0]).not.toHaveProperty("statusUnavailableReason");

    state.applyEvent(parentRef, {
      type: "approval_required",
      externalSessionId: "parent",
      timestamp: "2026-07-16T10:06:00.000Z",
      requestId: "write-1",
      requestType: "file_change",
      title: "Edit file",
      action: { name: "write" },
      mutation: "mutating",
    });
    const requestId = state.listSnapshots()[0]!.pendingApprovals[0]!.requestId;
    const route = state.requirePendingRoute(parentRef, requestId, "approval");
    expect(() => state.assertApprovalAllowed(route, "approve_once")).toThrow(
      "The qa role cannot approve this OpenCode operation.",
    );
    expect(() => state.assertApprovalAllowed(route, "reject")).not.toThrow();
  });

  test("keeps pending input that a live event resolved during a status read", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    const approval = {
      requestId: "native-approval-1",
      requestType: "command_execution" as const,
      title: "Run command",
    };
    state.applyEvent(parentRef, {
      type: "approval_required",
      externalSessionId: "parent",
      timestamp: "2026-07-16T10:02:00.000Z",
      ...approval,
    });
    const readStart = state.readStart();
    state.applyEvent(parentRef, {
      type: "approval_resolved",
      externalSessionId: "parent",
      timestamp: "2026-07-16T10:03:00.000Z",
      requestId: approval.requestId,
    });

    state.applySessionSources(
      REPO,
      { sources: [sourceFor(parentRef, { pendingApprovals: [approval] })], failures: [] },
      readStart,
    );

    expect(state.listSnapshots()[0]).toMatchObject({ activity: "running", pendingApprovals: [] });
    expect(() => state.requirePendingRoute(parentRef, "opaque-1", "approval")).toThrow();
  });

  test("ignores a status read that overlaps a live status event that changes nothing", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    const readStart = state.readStart();
    expect(
      state.applyEvent(parentRef, {
        type: "session_status",
        externalSessionId: "parent",
        timestamp: "2026-07-16T10:02:00.000Z",
        status: { type: "busy", message: null },
      }),
    ).toEqual([]);

    expect(
      state.applySessionSources(
        REPO,
        { sources: [sourceFor(parentRef, { runtimeActivity: "idle" })], failures: [] },
        readStart,
      ),
    ).toEqual([]);
    expect(
      state.applySessionSources(
        REPO,
        { sources: [], failures: [statusFailure(parentRef)] },
        readStart,
      ),
    ).toEqual([expect.objectContaining({ type: "fault", statusUnavailable: true })]);
    expect(state.listSnapshots()[0]).toMatchObject({ activity: "running" });
    expect(state.listSnapshots()[0]).not.toHaveProperty("statusUnavailableReason");
  });

  test("ignores an older status read that completes after a newer read", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }
    const olderStart = state.readStart();
    applySources(state, [sourceFor(parentRef, { runtimeActivity: "idle" })]);

    expect(
      state.applySessionSources(
        REPO,
        { sources: [sourceFor(parentRef, { runtimeActivity: "running" })], failures: [] },
        olderStart,
      ),
    ).toEqual([]);
    expect(state.listSnapshots()[0]).toMatchObject({ activity: "idle" });
  });

  test("keeps parent lineage from the runtime list", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("child"));
    const childRef = state.listSnapshots()[0]?.ref;
    if (!childRef) {
      throw new Error("Expected a live OpenDucktor session.");
    }

    applySources(state, [
      {
        ...repoScope,
        externalSessionId: "child",
        parentExternalSessionId: "parent",
        workingDirectory: childRef.workingDirectory,
        sessionAssociation: { kind: "unbound" },
        title: "OpenCode subagent",
        startedAt: "2026-07-16T10:01:00.000Z",
        runtimeActivity: "idle",
        pendingApprovals: [],
        pendingQuestions: [],
      },
    ]);

    expect(state.listSnapshots()).toEqual([
      expect.objectContaining({ ref: childRef, parentExternalSessionId: "parent" }),
    ]);
  });

  test("keeps a source when the runtime still lists it", () => {
    const state = createState();
    state.applyControlSummary(REPO, summary("parent"));
    const parentRef = state.listSnapshots()[0]?.ref;
    if (!parentRef) {
      throw new Error("Expected a live OpenDucktor parent.");
    }

    expect(
      applySources(state, [
        {
          ...repoScope,
          externalSessionId: "parent",
          workingDirectory: parentRef.workingDirectory,
          sessionAssociation: { kind: "unbound" },
          title: "OpenDucktor session",
          startedAt: "2026-07-16T10:01:00.000Z",
          runtimeActivity: "idle",
          pendingApprovals: [],
          pendingQuestions: [],
        },
      ]),
    ).toEqual([expect.objectContaining({ type: "session_upsert" })]);

    expect(state.listSnapshots()).toHaveLength(1);
  });

  test("does not retain a pending route when event validation fails", () => {
    const state = createOpenCodeLiveSessionState({
      resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
      runtime,
      nextOccurrenceId: () => "",
    });
    state.applyControlSummary(REPO, summary());
    const ref = state.listSnapshots()[0]?.ref;
    if (!ref) {
      throw new Error("Expected a live OpenDucktor session.");
    }

    expect(() =>
      state.applyEvent(ref, {
        type: "approval_required",
        externalSessionId: "session-1",
        timestamp: "2026-07-16T10:02:00.000Z",
        requestId: "native-approval-1",
        requestType: "command_execution",
        title: "Run command",
      }),
    ).toThrow();
    expect(() => state.requirePendingRoute(ref, "", "approval")).toThrow(
      "Unknown or resolved OpenCode approval occurrence",
    );
    expect(state.listSnapshots()[0]?.pendingApprovals).toEqual([]);
  });
});
