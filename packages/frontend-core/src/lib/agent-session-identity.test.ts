import { describe, expect, test } from "bun:test";
import {
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
  parseAgentSessionIdentityKey,
} from "./agent-session-identity";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

describe("agent session identity", () => {
  test("uses runtime kind and normalized working directory with the external session id", () => {
    const identity = {
      runnerId: RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "opencode" as const,
      workingDirectory: " /repo/worktree/// ",
    };

    expect(agentSessionIdentityKey(identity)).toBe(
      `${RUNNER_ID}|session-1|opencode|%2Frepo%2Fworktree`,
    );
  });

  test("matches only the canonical session identity", () => {
    const identity = {
      runnerId: RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree/",
    };

    expect(
      matchesAgentSessionIdentity(identity, {
        runnerId: RUNNER_ID,
        externalSessionId: "session-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
      }),
    ).toBe(true);
    expect(
      matchesAgentSessionIdentity(identity, {
        runnerId: RUNNER_ID,
        externalSessionId: "session-1",
        runtimeKind: "codex",
        workingDirectory: "/repo/worktree",
      }),
    ).toBe(false);
    expect(
      matchesAgentSessionIdentity(identity, {
        runnerId: RUNNER_ID,
        externalSessionId: "session-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/other",
      }),
    ).toBe(false);
    expect(
      matchesAgentSessionIdentity(identity, {
        runnerId: "00000000-0000-4000-8000-000000000002",
        externalSessionId: "session-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
      }),
    ).toBe(false);
  });

  test("parses a canonical session identity key", () => {
    expect(parseAgentSessionIdentityKey(`${RUNNER_ID}|session-1|codex|%2Frepo%2Fworktree`)).toEqual(
      {
        runnerId: RUNNER_ID,
        externalSessionId: "session-1",
        runtimeKind: "codex",
        workingDirectory: "/repo/worktree",
      },
    );
  });

  test("rejects malformed session identity keys", () => {
    expect(parseAgentSessionIdentityKey(null)).toBeNull();
    expect(parseAgentSessionIdentityKey("session-1")).toBeNull();
    expect(parseAgentSessionIdentityKey("session-1|unknown|%2Frepo")).toBeNull();
    expect(parseAgentSessionIdentityKey(`${RUNNER_ID}|session-1|codex|%E0%A4%A`)).toBeNull();
    expect(parseAgentSessionIdentityKey(`${RUNNER_ID}|session-1|unknown|%2Frepo`)).toBeNull();
    expect(parseAgentSessionIdentityKey("not-a-runner|session-1|codex|%2Frepo")).toBeNull();
    expect(parseAgentSessionIdentityKey("session-1|codex|%2Frepo")).toBeNull();
  });
});

describe("handoffLinkIdentities", () => {});
