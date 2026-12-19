import { describe, expect, test } from "bun:test";
import type { AgentSessionRecord } from "@openducktor/contracts";
import { blockedTaskSession, currentTaskSession } from "./task-blocked-session";

type TaskSessionRecord = Pick<
  AgentSessionRecord,
  "externalSessionId" | "runtimeKind" | "workingDirectory" | "startedAt" | "handoff"
>;

const native = (externalSessionId: string, workingDirectory = "/repo/worktree") => ({
  externalSessionId,
  runtimeKind: "codex" as const,
  workingDirectory,
});

/** A saved session. `links` names the sessions that its runtime handoffs reached, in order. */
const record = (
  externalSessionId: string,
  startedAt: string,
  links: string[] = [],
): TaskSessionRecord => {
  const saved: TaskSessionRecord = { ...native(externalSessionId), startedAt };
  if (links.length === 0) return saved;
  saved.handoff = {
    links: links.map((to, index) => ({
      runnerId: "runner",
      from: native(index === 0 ? externalSessionId : links[index - 1]!, "/repo/worktree/"),
      to: native(to),
      firstMessageId: `message-${index}`,
      partialHistory: false,
    })),
  };
  return saved;
};

describe("task session choice", () => {
  test("marks the latest started session that no handoff replaced", () => {
    const first = record("first", "2026-12-01T10:00:00.000Z", ["handed-off"]);
    const handedOff = record("handed-off", "2026-12-01T12:00:00.000Z");
    const older = record("older", "2026-12-01T09:00:00.000Z");
    expect(currentTaskSession([older, first, handedOff])).toBe(handedOff);
    expect(blockedTaskSession([older, first, handedOff], () => false)).toBe(handedOff);
    expect(currentTaskSession([first])).toBeNull();
  });

  test("marks no session while a current session is active", () => {
    const idle = record("idle", "2026-12-01T10:00:00.000Z");
    const active = record("active", "2026-12-01T09:00:00.000Z");
    expect(blockedTaskSession([idle, active], (entry) => entry === active)).toBeNull();
    expect(currentTaskSession([idle, active])).toBe(idle);
  });

  test("breaks a start time tie the same way for every caller", () => {
    const left = record("a", "2026-12-01T10:00:00.000Z");
    const right = record("b", "2026-12-01T10:00:00.000Z");
    expect(currentTaskSession([left, right])).toBe(left);
    expect(currentTaskSession([right, left])).toBe(left);
  });
});
