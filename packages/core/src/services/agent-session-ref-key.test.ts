import { describe, expect, test } from "bun:test";
import type { AgentEvent, SessionRef } from "../types/agent-orchestrator";
import {
  agentSessionRefKey,
  agentSessionRefsEqual,
  agentSessionRefsShareRuntimeStream,
  withAgentSessionRef,
} from "./agent-session-ref-key";

const sessionRef = (overrides: Partial<SessionRef> = {}): SessionRef => ({
  externalSessionId: "session-1",
  runnerId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "workspace-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
  ...overrides,
});

describe("agent-session-ref-key", () => {
  test("keys include runner, workspace, runtime, working directory, and external session", () => {
    expect(agentSessionRefKey(sessionRef())).not.toBe(
      agentSessionRefKey(sessionRef({ workingDirectory: "/repo/other-worktree" })),
    );
  });

  test("normalizes trailing path separators when comparing full session refs", () => {
    expect(
      agentSessionRefsEqual(
        sessionRef({ workingDirectory: "/repo/worktree/" }),
        sessionRef({ workingDirectory: "/repo/worktree" }),
      ),
    ).toBe(true);
  });

  test("matches runtime streams across worktrees in the same workspace and runtime", () => {
    expect(
      agentSessionRefsShareRuntimeStream(
        sessionRef({ workingDirectory: "/repo" }),
        sessionRef({ workingDirectory: "/repo/worktrees/session-1" }),
      ),
    ).toBe(true);
  });

  test("separates runtime streams of other workspaces and runners", () => {
    expect(
      agentSessionRefsShareRuntimeStream(sessionRef(), sessionRef({ workspaceId: "workspace-2" })),
    ).toBe(false);
    expect(
      agentSessionRefsShareRuntimeStream(
        sessionRef(),
        sessionRef({ runnerId: "00000000-0000-4000-8000-000000000002" }),
      ),
    ).toBe(false);
  });

  test("attaches a full session ref to agent events", () => {
    const event: AgentEvent = {
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:01.000Z",
    };

    expect(withAgentSessionRef(sessionRef(), event)).toEqual({
      ...event,
      sessionRef: sessionRef(),
    });
  });
});
