import { expect, test } from "bun:test";
import type { AgentSessionLiveSnapshot } from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSessionOccurrenceProjector } from "./session-occurrence-projector";
import { liveSessionSnapshot } from "../../test-support/live-session-fixture";
const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "root",
};
const question = {
  requestId: "question",
  blocking: false,
  questions: [{ header: "Next", question: "Continue?", options: [] }],
};
const snapshot = (overrides: Partial<AgentSessionLiveSnapshot> = {}) =>
  liveSessionSnapshot(ref, { activity: "running", executionEpisodeId: "episode", ...overrides });
test("baseline inputs stay silent while a first owned live input is eligible", () => {
  const make = () =>
    createSessionOccurrenceProjector({
      resolveAssociation: () => ({ kind: "repository", workspaceId: "workspace-1" }),
    });
  const current = snapshot({ pendingQuestions: [question] });
  const baseline = make();
  expect(baseline.accept({ type: "session_upsert", session: current }, "baseline")).toEqual([]);
  expect(baseline.accept({ type: "session_upsert", session: current })).toEqual([]);
  expect(make().accept({ type: "session_upsert", session: current })).toHaveLength(1);
});
test("unowned live inputs survive read refreshes until association reconciliation", () => {
  let owned = false;
  const projector = createSessionOccurrenceProjector({
    resolveAssociation: () => (owned ? { kind: "repository", workspaceId: "workspace-1" } : null),
  });
  const current = snapshot({ pendingQuestions: [question] });
  expect(projector.accept({ type: "session_upsert", session: current })).toEqual([]);
  projector.accept({
    type: "transcript_event",
    event: {
      type: "session_error",
      sessionRef: ref,
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-09-01T00:01:00Z",
      message: "Session failed",
    },
  });
  expect(projector.accept({ type: "session_upsert", session: current }, "baseline")).toEqual([]);
  owned = true;
  expect(projector.reconcileAssociations().map((alert) => alert.kind)).toEqual([
    "agent.question_asked",
    "agent.session_error",
  ]);
  expect(projector.reconcileAssociations()).toEqual([]);
});
test("association removal cancels deferred descendant questions", () => {
  let owned = false;
  const projector = createSessionOccurrenceProjector({
    resolveAssociation: (candidate) =>
      owned && candidate.externalSessionId === "root"
        ? { kind: "repository", workspaceId: "workspace-1" }
        : null,
  });
  projector.accept({ type: "session_upsert", session: snapshot() }, "baseline");
  projector.accept({
    type: "session_upsert",
    session: snapshot({
      ref: { ...ref, externalSessionId: "child" },
      parentExternalSessionId: "root",
      pendingQuestions: [question],
    }),
  });
  projector.invalidateOwnership(agentSessionRefKey(ref));
  owned = true;
  expect(projector.reconcileAssociations()).toEqual([]);
});

test("keeps the deferred alerts of a session without an owner across an outage", () => {
  let owned = false;
  const projector = createSessionOccurrenceProjector({
    resolveAssociation: (candidate) =>
      owned && candidate.externalSessionId === "root"
        ? { kind: "repository", workspaceId: "workspace-1" }
        : null,
  });
  const root = snapshot({ pendingQuestions: [{ ...question, requestId: "root-question" }] });
  const child = snapshot({
    ref: { ...ref, externalSessionId: "child" },
    parentExternalSessionId: "root",
    pendingQuestions: [{ ...question, requestId: "child-question" }],
  });
  projector.accept({ type: "session_upsert", session: root });
  projector.accept({ type: "session_upsert", session: child });
  projector.accept({
    type: "transcript_event",
    event: {
      type: "session_error",
      sessionRef: ref,
      externalSessionId: ref.externalSessionId,
      timestamp: "2026-09-01T00:01:00Z",
      message: "Session failed",
    },
  });
  expect(
    projector.recover({
      snapshot: {
        type: "snapshot",
        messageQueues: [],
        runnerId: ref.runnerId,
        workspaceId: ref.workspaceId,
        sessions: [root, child],
      },
      turnEnds: new Map(),
    }),
  ).toEqual([]);
  owned = true;
  const alerts = projector.reconcileAssociations();
  expect(alerts.map((alert) => alert.kind)).toEqual([
    "agent.question_asked",
    "agent.session_error",
    "agent.question_asked",
  ]);
  expect(alerts.at(-1)?.navigationTarget).toMatchObject({
    requestId: "child-question",
    session: { externalSessionId: "root" },
  });
  expect(projector.reconcileAssociations()).toEqual([]);
});

test.each(["pending", "resolved", "removed"] as const)(
  "keeps a deferred child question across ancestor removal only while %s",
  (state) => {
    let owned = false;
    const projector = createSessionOccurrenceProjector({
      resolveAssociation: (candidate) =>
        owned && candidate.externalSessionId === "root"
          ? { kind: "repository", workspaceId: "workspace-1" }
          : null,
    });
    const child = snapshot({
      ref: { ...ref, externalSessionId: "child" },
      parentExternalSessionId: "root",
      pendingQuestions: [question],
    });
    projector.accept({ type: "session_upsert", session: snapshot() }, "baseline");
    expect(projector.accept({ type: "session_upsert", session: child })).toEqual([]);
    projector.accept({ type: "session_removed", ref });
    if (state === "resolved")
      projector.accept({ type: "session_upsert", session: { ...child, pendingQuestions: [] } });
    if (state === "removed") projector.accept({ type: "session_removed", ref: child.ref });
    owned = true;
    const alerts = projector.accept({ type: "session_upsert", session: snapshot() }, "baseline");
    if (state === "pending") {
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({
        kind: "agent.question_asked",
        navigationTarget: { requestId: "question", session: { externalSessionId: "root" } },
      });
    } else expect(alerts).toEqual([]);
    expect(projector.reconcileAssociations()).toEqual([]);
  },
);
