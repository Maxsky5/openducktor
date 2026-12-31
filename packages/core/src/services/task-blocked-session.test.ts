import { describe, expect, test } from "bun:test";
import type { AgentSessionRecord } from "@openducktor/contracts";
import { blockedTaskSession, currentTaskSession } from "./task-blocked-session";

type TaskSessionRecord = Pick<
  AgentSessionRecord,
  | "externalSessionId"
  | "runtimeKind"
  | "workingDirectory"
  | "startedAt"
  | "lastActivityAt"
  | "handoff"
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
  { links = [], lastActivityAt }: { links?: string[]; lastActivityAt?: number } = {},
): TaskSessionRecord => {
  const saved: TaskSessionRecord = { ...native(externalSessionId), startedAt };
  if (lastActivityAt !== undefined) saved.lastActivityAt = lastActivityAt;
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
  test("marks the most recently active session that no handoff replaced", () => {
    const first = record("first", "2026-12-01T10:00:00.000Z", { links: ["handed-off"] });
    const handedOff = record("handed-off", "2026-12-01T12:00:00.000Z");
    const older = record("older", "2026-12-01T09:00:00.000Z");
    expect(currentTaskSession([older, first, handedOff])).toBe(handedOff);
    expect(blockedTaskSession([older, first, handedOff], () => false)).toBe(handedOff);
    expect(currentTaskSession([first])).toBeNull();
  });

  test("prefers recent activity over a newer start time", () => {
    const builder = record("builder", "2026-12-01T09:00:00.000Z", {
      lastActivityAt: Date.parse("2026-12-01T15:00:00.000Z"),
    });
    const spec = record("spec", "2026-12-01T12:00:00.000Z", {
      lastActivityAt: Date.parse("2026-12-01T13:00:00.000Z"),
    });
    expect(currentTaskSession([spec, builder])).toBe(builder);
    expect(blockedTaskSession([spec, builder], () => false)).toBe(builder);
  });

  test("compares recorded activity with the start time fallback of older records", () => {
    const active = record("active", "2026-12-01T09:00:00.000Z", {
      lastActivityAt: Date.parse("2026-12-01T15:00:00.000Z"),
    });
    const earlierLegacy = record("earlier-legacy", "2026-12-01T12:00:00.000Z");
    expect(currentTaskSession([earlierLegacy, active])).toBe(active);
    expect(blockedTaskSession([earlierLegacy, active], () => false)).toBe(active);

    const laterLegacy = record("later-legacy", "2026-12-01T16:00:00.000Z");
    expect(currentTaskSession([active, laterLegacy])).toBe(laterLegacy);
    expect(blockedTaskSession([active, laterLegacy], () => false)).toBe(laterLegacy);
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
