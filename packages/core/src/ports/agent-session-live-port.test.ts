import { describe, expect, test } from "bun:test";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLivePort,
  AgentSessionLiveSnapshot,
} from "../index";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";
const scope = { runnerId: RUNNER_ID, workspaceId: "workspace-1" };

const snapshot: AgentSessionLiveSnapshot = {
  ref: {
    runnerId: RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "codex",
    workingDirectory: "/repo/worktree",
    externalSessionId: "thread-1",
  },
  activity: "idle",
  title: "Thread 1",
  startedAt: "2026-07-16T10:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
};

describe("AgentSessionLivePort", () => {
  test("stands alone from runtime history and routes normalized operations", async () => {
    const envelopes: AgentSessionLiveEnvelope[] = [];
    const calls: string[] = [];
    const port: AgentSessionLivePort = {
      async listLiveSessions() {
        calls.push("list");
        return [snapshot];
      },
      async readLiveSession() {
        calls.push("read");
        return { type: "live", session: snapshot };
      },
      async observeLiveSessions(input, listener) {
        calls.push(`observe:${input.workspaceId}`);
        listener({
          type: "snapshot",
          runnerId: input.runnerId,
          workspaceId: input.workspaceId,
          sessions: [snapshot],
          messageQueues: [],
        });
        return () => {
          calls.push(`unsubscribe:${input.workspaceId}`);
        };
      },
      async loadLiveSessionContext() {
        calls.push("context");
        return null;
      },
      async replyLiveSessionApproval(input) {
        calls.push(`approval:${input.requestId}`);
      },
      async replyLiveSessionQuestion(input) {
        calls.push(`question:${input.requestId}`);
      },
    };

    expect(await port.listLiveSessions(scope)).toEqual([snapshot]);
    expect(await port.readLiveSession(snapshot.ref)).toEqual({ type: "live", session: snapshot });
    const unsubscribe = await port.observeLiveSessions(scope, (envelope) =>
      envelopes.push(envelope),
    );
    unsubscribe();
    expect(await port.loadLiveSessionContext(snapshot.ref)).toBeNull();
    await port.replyLiveSessionApproval({
      ...snapshot.ref,
      requestId: "opaque-approval",
      outcome: "approve_once",
    });
    await port.replyLiveSessionQuestion({
      ...snapshot.ref,
      requestId: "opaque-question",
      answers: [["Yes"]],
    });

    expect(envelopes).toEqual([
      { type: "snapshot", ...scope, sessions: [snapshot], messageQueues: [] },
    ]);
    expect(calls).toEqual([
      "list",
      "read",
      "observe:workspace-1",
      "unsubscribe:workspace-1",
      "context",
      "approval:opaque-approval",
      "question:opaque-question",
    ]);
    expect("loadSessionHistory" in port).toBe(false);
  });
});
