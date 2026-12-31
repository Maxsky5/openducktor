import { describe, expect, test } from "bun:test";
import { createLiveSnapshotEnvelope } from "../test-support/agent-session-live-fixture";
import { createAgentSessionFixture } from "../test-support/shared-test-fixtures";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { createAgentSessionsStore } from "./agent-sessions-store";
import { createSessionMessagesState } from "./agent-orchestrator/support/messages";
import { buildPendingUserMessage } from "./agent-orchestrator/support/pending-user-message";

test("keeps a staged task destination visible in chat while navigation uses the saved source", () => {
  const store = createAgentSessionsStore("workspace");
  const firstNative = {
    externalSessionId: "source",
    runtimeKind: "opencode",
    workingDirectory: "/repo",
  } as const;
  const toNative = { ...firstNative, externalSessionId: "dest", runtimeKind: "codex" } as const;
  const first = { ...firstNative, runnerId: TEST_RUNNER_ID } as const;
  const to = { ...toNative, runnerId: TEST_RUNNER_ID } as const;
  const scope = { workspaceId: "workspace", taskId: "task", role: "build" } as const;
  store.replaceSession(
    createAgentSessionFixture({
      ...first,
      sessionAssociation: { kind: "workflow", ...scope },
    }),
  );
  store.applyLiveSessionEnvelope({
    type: "session_upsert",
    session: {
      ref: { ...to, workspaceId: "workspace" },
      title: "Builder",
      activity: "idle",
      startedAt: "2026-01-01T00:00:00Z",
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    },
  });
  store.setSessionCollection((current) => current);
  expect(store.getSessionSnapshot(to)).toBeNull();
  store.applyLiveSessionEnvelope({
    type: "session_operation_updated",
    observation: {
      kind: "handoff",
      ref: { ...first, workspaceId: "workspace" },
      submissionId: "handoff",
      pending: false,
      nativeOutcome: "accepted",
      handoff: {
        chat: { ...scope, kind: "task_session", first: firstNative },
        destination: { runtimeKind: "codex", providerId: "openai", modelId: "model" },
        expectedActive: firstNative,
        acceptedLink: {
          runnerId: TEST_RUNNER_ID,
          from: firstNative,
          to: toNative,
          firstMessageId: "dest-message",
          partialHistory: false,
        },
      },
    },
  });
  store.setSessionCollection((current) => current);
  expect(store.getSessionSnapshot(to)?.sessionAssociation).toEqual({ kind: "workflow", ...scope });
  expect(store.getHandoffOperation(to)?.submissionId).toBe("handoff");
  expect(
    store.getActivitySnapshot().sessions.map(({ externalSessionId }) => externalSessionId),
  ).toEqual([first.externalSessionId]);
  store.applyLiveSessionEnvelope({
    type: "snapshot",
    isConnectionSnapshot: true,
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace",
    sessions: [],
    messageQueues: [],
  });
  store.setSessionCollection((current) => current);
  expect(store.getSessionSnapshot(to)).toBeNull();
});

const sessionWithApproval = (externalSessionId: string) =>
  createAgentSessionFixture({
    externalSessionId,
    pendingApprovals: [
      {
        requestId: `${externalSessionId}-approval`,
        requestType: "runtime_tool",
        title: "Allow tool",
      },
    ],
  });

const identityOf = (session: ReturnType<typeof createAgentSessionFixture>) => ({
  runnerId: session.runnerId,
  externalSessionId: session.externalSessionId,
  runtimeKind: session.runtimeKind,
  workingDirectory: session.workingDirectory,
});

const createSubagentApprovalFixture = ({
  childExternalSessionId,
  parentExternalSessionId,
}: {
  childExternalSessionId: string;
  parentExternalSessionId: string;
}) => ({
  requestId: "approval-1",
  requestType: "permission_grant" as const,
  title: "Approve permission: read",
  summary: "Approval request for read.",
  action: { name: "read" },
  mutation: "read_only" as const,
  supportedReplyOutcomes: ["approve_once" as const, "reject" as const],
  source: {
    kind: "subagent" as const,
    parentExternalSessionId,
    childExternalSessionId,
  },
});

describe("agent sessions store visible pending input", () => {
  test("returns parent-mirrored subagent pending input for the child session identity", () => {
    const childSession = createAgentSessionFixture({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "child-session",
      runtimeKind: "opencode",
      workingDirectory: "/repo-a",
      pendingApprovals: [],
      pendingQuestions: [],
    });
    const mirroredApproval = {
      ...createSubagentApprovalFixture({
        childExternalSessionId: "child-session",
        parentExternalSessionId: "parent-session",
      }),
      responseSession: childSession,
    };
    const parentSession = createAgentSessionFixture({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "parent-session",
      runtimeKind: "opencode",
      workingDirectory: "/repo-a",
      pendingApprovals: [mirroredApproval],
      pendingQuestions: [],
    });
    const store = createAgentSessionsStore("workspace-1");
    store.replaceSession(parentSession);

    expect(store.getVisiblePendingInputSnapshot(identityOf(childSession))).toEqual({
      pendingApprovals: [mirroredApproval],
      pendingQuestions: [],
    });
  });

  test("keeps child-owned pending input authoritative when the parent also mirrors it", () => {
    const childApproval = createSubagentApprovalFixture({
      childExternalSessionId: "child-session",
      parentExternalSessionId: "parent-session",
    });
    const childApprovalInstance = {
      ...childApproval,
      requestInstanceId: "runtime-b\u0000approval-1",
    };
    const childSession = createAgentSessionFixture({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "child-session",
      runtimeKind: "opencode",
      workingDirectory: "/repo-a",
      pendingApprovals: [childApprovalInstance],
      pendingQuestions: [],
    });
    const parentSession = createAgentSessionFixture({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "parent-session",
      runtimeKind: "opencode",
      workingDirectory: "/repo-a",
      pendingApprovals: [
        {
          ...childApproval,
          requestInstanceId: "runtime-a\u0000approval-1",
          responseSession: childSession,
        },
      ],
      pendingQuestions: [],
    });
    const store = createAgentSessionsStore("workspace-1");
    store.replaceSession(parentSession);
    store.replaceSession(childSession);

    expect(store.getVisiblePendingInputSnapshot(identityOf(childSession)).pendingApprovals).toEqual(
      [childApprovalInstance],
    );
  });

  test("keeps one stable snapshot for each session while views of two sessions read in turn", () => {
    const store = createAgentSessionsStore("workspace-1");
    const first = sessionWithApproval("first");
    const second = sessionWithApproval("second");
    store.replaceSession(first);
    store.replaceSession(second);

    const firstSnapshot = store.getVisiblePendingInputSnapshot(identityOf(first));
    const secondSnapshot = store.getVisiblePendingInputSnapshot(identityOf(second));

    expect(store.getVisiblePendingInputSnapshot(identityOf(first))).toBe(firstSnapshot);
    expect(store.getVisiblePendingInputSnapshot(identityOf(second))).toBe(secondSnapshot);
    expect(firstSnapshot.pendingApprovals.map((request) => request.requestId)).toEqual([
      "first-approval",
    ]);
  });

  test("reads the pending input again after the session collection changes", () => {
    const store = createAgentSessionsStore("workspace-1");
    const session = sessionWithApproval("first");
    store.replaceSession(session);
    const before = store.getVisiblePendingInputSnapshot(identityOf(session));

    store.replaceSession({ ...session, pendingApprovals: [] });

    const after = store.getVisiblePendingInputSnapshot(identityOf(session));
    expect(after).not.toBe(before);
    expect(after.pendingApprovals).toEqual([]);
  });
});

describe("agent sessions store usage-limit auto-resume", () => {
  test("projects the host entry of a session, and a snapshot replaces every entry", () => {
    const store = createAgentSessionsStore("workspace-1");
    const session = createAgentSessionFixture({ externalSessionId: "limited" });
    store.replaceSession(session);
    const ref = { workspaceId: "workspace-1", ...identityOf(session) };
    const entry = {
      ref,
      stopId: "limit-1",
      resumeAtEpochMs: 1_800_000_000_000,
      state: "scheduled" as const,
    };

    store.applyLiveSessionEnvelope({
      type: "usage_limit_auto_resume_updated",
      ref,
      autoResume: entry,
    });
    store.setSessionCollection((current) => current);
    expect(store.getSessionSnapshot(identityOf(session))?.usageLimitAutoResume).toEqual(entry);

    store.applyLiveSessionEnvelope({
      type: "snapshot",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      sessions: [],
      messageQueues: [],
      usageLimitAutoResumes: [],
    });
    store.setSessionCollection((current) => current);
    expect(store.getSessionSnapshot(identityOf(session))?.usageLimitAutoResume).toBeUndefined();

    store.applyLiveSessionEnvelope({
      type: "usage_limit_auto_resume_updated",
      ref: { ...ref, workspaceId: "workspace-2" },
      autoResume: { ...entry, ref: { ...ref, workspaceId: "workspace-2" } },
    });
    store.setSessionCollection((current) => current);
    expect(store.getSessionSnapshot(identityOf(session))?.usageLimitAutoResume).toBeUndefined();
  });
});

test("reopening a session does not timestamp an old refused send as a new error", () => {
  const store = createAgentSessionsStore("workspace-1");
  const session = createAgentSessionFixture({ messages: [] });
  const ref = { workspaceId: "workspace-1", ...identityOf(session) };
  const refused = {
    ref,
    kind: "submission",
    submissionId: "deferred",
    nativeOutcome: "refused",
    pending: false,
    failure: {
      code: "HostOperationError",
      stage: "submission",
      message: "Parent is busy.",
      nextAction: "Wait for the current turn.",
    },
  } as const;
  const snapshot = createLiveSnapshotEnvelope({ sessions: [], sessionOperations: [refused] });
  store.applyLiveSessionEnvelope(snapshot);
  store.replaceSession(session);
  const read = () => store.getSessionSnapshot(ref)!;
  expect(read().messages.items).toHaveLength(0);

  const current = {
    ...refused,
    submissionId: "mine",
    failure: { ...refused.failure, message: "Send rejected." },
  };
  store.replaceSession({ ...read(), pendingSubmissionId: current.submissionId });
  store.applyLiveSessionEnvelope({ ...snapshot, sessionOperations: [refused, current] });
  store.setSessionCollection((sessions) => sessions);
  expect(read().pendingSubmissionId).toBeUndefined();
  expect(read().messages.items.map((row) => row.content)).toEqual([
    "Send rejected. Wait for the current turn.",
  ]);

  for (const nativeOutcome of ["uncertain", "accepted"] as const) {
    const unresolved = {
      ...refused,
      submissionId: "lost-receipt",
      nativeOutcome,
      failure: { ...refused.failure, message: "No receipt.", nextAction: "Inspect the session." },
    };
    store.applyLiveSessionEnvelope({
      ...snapshot,
      sessionOperations: [refused, current, unresolved],
    });
    store.setSessionCollection((sessions) => sessions);
    expect(read().messages.items.map((row) => row.content)).toEqual([
      "No receipt. Inspect the session.",
    ]);
  }
});

describe("the row of a send that the host reports", () => {
  const setup = (delivery?: "uncertain") => {
    const store = createAgentSessionsStore("workspace");
    const sent = buildPendingUserMessage({
      submissionId: "send-1",
      parts: [{ kind: "text", text: "Hello" }],
      model: null,
      isSteer: false,
    });
    const session = createAgentSessionFixture({
      messages: createSessionMessagesState("session-1", [
        delivery && sent.meta?.kind === "user"
          ? { ...sent, meta: { ...sent.meta, delivery } }
          : sent,
      ]),
      externalSessionId: "session-1",
    });
    store.replaceSession(session);
    const ref = { ...identityOf(session), workspaceId: "workspace" };
    // The live reader commits after it applies an envelope.
    const report = (envelope: Parameters<typeof store.applyLiveSessionEnvelope>[0]) => {
      store.applyLiveSessionEnvelope(envelope);
      store.setSessionCollection((current) => current);
    };
    const messages = () => store.getSessionSnapshot(session)?.messages.items ?? [];
    const messageIds = () => messages().map(({ id }) => id);
    return { store, report, ref, messages, messageIds };
  };

  test("takes the ID of the accepted message", () => {
    const { report, ref, messageIds } = setup();
    report({
      type: "submission_acknowledged",
      acknowledgement: { kind: "message", ref, submissionId: "send-1", messageId: "native" },
    });
    expect(messageIds()).toEqual(["native"]);
  });

  test.each(["refused", "not_issued"] as const)(
    "shows a message as not sent after a lost reply and a final %s, with the reason",
    (nativeOutcome) => {
      const { store, report, ref, messages } = setup("uncertain");
      const refusal = {
        kind: "submission" as const,
        ref,
        submissionId: "send-1",
        pending: false,
        nativeOutcome,
        failure: {
          stage: "submission" as const,
          code: "refused",
          message: "The runtime refused the message.",
          nextAction: "Send it again.",
        },
      };
      // The host repeats a refused send in each connection snapshot.
      for (let snapshot = 0; snapshot < 2; snapshot += 1) {
        report({
          type: "snapshot",
          isConnectionSnapshot: true,
          runnerId: ref.runnerId,
          workspaceId: "workspace",
          sessions: [],
          messageQueues: [],
          sessionOperations: [refusal],
        });
        expect(messages()).toMatchObject([
          { content: "Hello", meta: { delivery: "refused" } },
          { role: "system", content: "The runtime refused the message. Send it again." },
        ]);
      }
      expect(store.getSessionSnapshot(ref)).not.toBeNull();
    },
  );

  test("leaves the transcript when the message is in the queue", () => {
    const { report, ref, messageIds } = setup();
    report({
      type: "message_queue_updated",
      queue: {
        target: { ...ref, sessionScope: { kind: "repository", workspaceId: "workspace" } },
        revision: 1,
        pause: null,
        entries: [
          {
            submissionId: "send-1",
            parts: [{ kind: "text", text: "Hello" }],
            queuedAt: "2026-10-08T10:00:00.000Z",
            state: "queued",
          },
        ],
      },
    });
    expect(messageIds()).toEqual([]);
  });
});
