import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveEnvelope } from "@openducktor/contracts";
import { createAgentSessionLiveAttachment } from "./agent-session-live-attachment";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";
const WORKSPACE_ID = "workspace-1";
const scope = { runnerId: RUNNER_ID, workspaceId: WORKSPACE_ID };

const snapshot = {
  type: "snapshot",
  runnerId: RUNNER_ID,
  workspaceId: WORKSPACE_ID,
  sessions: [],
  messageQueues: [],
} as const satisfies AgentSessionLiveEnvelope;

const transcriptEvent = (messageId: string): AgentSessionLiveEnvelope => ({
  type: "transcript_event",
  sequence: 2,
  event: {
    type: "assistant_message",
    externalSessionId: "child-thread",
    messageId,
    message: messageId,
    timestamp: "2026-07-17T08:00:00.000Z",
    sessionRef: {
      runnerId: RUNNER_ID,
      workspaceId: WORKSPACE_ID,
      runtimeKind: "codex",
      workingDirectory: "/repo/worktree",
      externalSessionId: "child-thread",
    },
  },
});

type LiveSession = Extract<AgentSessionLiveEnvelope, { type: "session_upsert" }>["session"];

const session: LiveSession = {
  ref: {
    runnerId: RUNNER_ID,
    workspaceId: WORKSPACE_ID,
    runtimeKind: "codex",
    workingDirectory: "/repo/worktree",
    externalSessionId: "thread",
  },
  activity: "waiting_for_permission",
  title: "Session",
  startedAt: "2026-07-17T08:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
};
const upsert = (sequence: number): AgentSessionLiveEnvelope => ({
  type: "session_upsert",
  session,
  sequence,
});

const createRecorder = () => {
  const received: AgentSessionLiveEnvelope[] = [];
  const attachment = createAgentSessionLiveAttachment(scope, (envelope) => {
    received.push(envelope);
  });
  return { attachment, received };
};

describe("agent session live attachment", () => {
  test("installs the snapshot first and delivers held changes it does not cover", () => {
    const { attachment, received } = createRecorder();
    const fault = { type: "fault", ...scope, message: "Status read failed" } as const;

    attachment.accept(upsert(3));
    attachment.accept(transcriptEvent("first"));
    attachment.accept(fault);
    attachment.accept(upsert(6));
    attachment.accept(transcriptEvent("second"));
    expect(received).toEqual([fault]);
    attachment.install({ ...snapshot, sequence: 5 });

    expect(received).toEqual([
      fault,
      { ...snapshot, sequence: 5, isConnectionSnapshot: true },
      transcriptEvent("first"),
      upsert(6),
      transcriptEvent("second"),
    ]);
  });

  test("drops later state changes that the installed snapshot covers", () => {
    const { attachment, received } = createRecorder();

    attachment.install({ ...snapshot, sequence: 5 });
    attachment.accept({ ...snapshot, workspaceId: "other-workspace", sequence: 9 });
    attachment.accept({
      ...snapshot,
      runnerId: "00000000-0000-4000-8000-000000000002",
      sequence: 9,
    });
    attachment.accept({ ...snapshot, sequence: 4 });
    attachment.accept(upsert(5));
    attachment.accept({ ...snapshot, sequence: 7 });
    attachment.accept(transcriptEvent("after-snapshot"));

    expect(received).toEqual([
      { ...snapshot, sequence: 5, isConnectionSnapshot: true },
      { ...snapshot, sequence: 7 },
      transcriptEvent("after-snapshot"),
    ]);
  });

  test("a restart drops held changes and the next snapshot sets a new sequence bound", () => {
    const { attachment, received } = createRecorder();

    attachment.install({ ...snapshot, sequence: 50 });
    attachment.restart();
    attachment.accept(transcriptEvent("before-gap"));
    attachment.restart();
    attachment.accept(transcriptEvent("after-gap"));
    attachment.accept(upsert(3));
    // A replacement host starts a new sequence.
    attachment.install({ ...snapshot, sequence: 2 });

    expect(received).toEqual([
      { ...snapshot, sequence: 50, isConnectionSnapshot: true },
      { ...snapshot, sequence: 2, isConnectionSnapshot: true, historyReplayGap: true },
      transcriptEvent("after-gap"),
      upsert(3),
    ]);
  });

  test("a suspended attachment holds changes until a resume delivers them in order", () => {
    const { attachment, received } = createRecorder();
    const fault = { type: "fault", ...scope, message: "Status read failed" } as const;

    attachment.install({ ...snapshot, sequence: 5 });
    attachment.suspend();
    attachment.accept(transcriptEvent("missed"));
    attachment.accept(upsert(6));
    attachment.accept(fault);
    expect(received).toEqual([{ ...snapshot, sequence: 5, isConnectionSnapshot: true }, fault]);
    attachment.resume();
    attachment.accept(transcriptEvent("live"));

    expect(received).toEqual([
      { ...snapshot, sequence: 5, isConnectionSnapshot: true },
      fault,
      transcriptEvent("missed"),
      upsert(6),
      transcriptEvent("live"),
    ]);
  });

  test("a restart after a suspend drops the held changes and reports a history gap", () => {
    const { attachment, received } = createRecorder();

    attachment.install({ ...snapshot, sequence: 5 });
    attachment.suspend();
    attachment.accept(transcriptEvent("before-gap"));
    attachment.restart();
    attachment.accept(transcriptEvent("after-gap"));
    attachment.install({ ...snapshot, sequence: 9 });

    expect(received).toEqual([
      { ...snapshot, sequence: 5, isConnectionSnapshot: true },
      { ...snapshot, sequence: 9, isConnectionSnapshot: true, historyReplayGap: true },
      transcriptEvent("after-gap"),
    ]);
  });

  test("a resume before the first snapshot keeps the changes for that snapshot", () => {
    const { attachment, received } = createRecorder();

    attachment.suspend();
    attachment.accept(transcriptEvent("early"));
    attachment.resume();
    expect(received).toEqual([]);
    attachment.install({ ...snapshot, sequence: 1 });

    expect(received).toEqual([
      { ...snapshot, sequence: 1, isConnectionSnapshot: true },
      transcriptEvent("early"),
    ]);
  });

  test("keeps durable records of a covered record update without its live session", () => {
    const { attachment, received } = createRecorder();
    const records = (sequence: number): AgentSessionLiveEnvelope => ({
      type: "task_session_records_updated",
      workspaceId: WORKSPACE_ID,
      runnerId: RUNNER_ID,
      taskId: "task-1",
      agentSessions: [],
      liveSession: session,
      sequence,
    });

    attachment.accept(records(4));
    attachment.accept(records(6));
    attachment.install({ ...snapshot, sequence: 5 });

    expect(received).toEqual([
      { ...snapshot, sequence: 5, isConnectionSnapshot: true },
      {
        type: "task_session_records_updated",
        workspaceId: WORKSPACE_ID,
        runnerId: RUNNER_ID,
        taskId: "task-1",
        agentSessions: [],
        sequence: 4,
      },
      records(6),
    ]);
  });

  test("rejects a snapshot without a host sequence", () => {
    const { attachment } = createRecorder();

    expect(() => attachment.install(snapshot)).toThrow("has no host sequence");
  });

  test("forwards complete repository session events unchanged", () => {
    const received: AgentSessionLiveEnvelope[] = [];
    const attachment = createAgentSessionLiveAttachment(scope, (envelope) => {
      received.push(envelope);
    });
    const session: LiveSession = {
      ref: {
        runnerId: RUNNER_ID,
        workspaceId: WORKSPACE_ID,
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "repository-thread",
      },
      repositoryScope: { kind: "repository", workspaceId: WORKSPACE_ID },
      activity: "idle",
      title: "Repository session",
      startedAt: "2026-07-17T08:00:00.000Z",
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    };
    const event: AgentSessionLiveEnvelope = { type: "session_upsert", session };
    const expectedEvent = structuredClone(event);

    attachment.install({ ...snapshot, sequence: 0 });
    attachment.accept(event);

    expect(received).toEqual([
      { ...snapshot, sequence: 0, isConnectionSnapshot: true },
      expectedEvent,
    ]);
  });
});
