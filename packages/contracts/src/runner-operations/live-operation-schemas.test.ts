import { describe, expect, test } from "bun:test";
import { readWire } from "../wire-reader";
import { LIVE_OPERATIONS } from "./live-operation-schemas";

const sideChatFork = LIVE_OPERATIONS["live.sideChatFork"].result;
const reply = { forkPoint: { messageId: "reply" } };
const active = { activeForkMessageId: "turn-end" };
const anchor = { runtimeHistoryAnchor: "history" };

type ForkTarget = Partial<typeof reply & typeof active & typeof anchor>;

const launch = (target: ForkTarget) =>
  LIVE_OPERATIONS["live.forkSession"].input.safeParse({
    input: {
      runnerId: "00000000-0000-4000-8000-000000000001",
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "repository", workspaceId: "repo" },
      systemPrompt: "Build.",
      parentExternalSessionId: "parent",
      ...target,
    },
    workStart: { guardId: null },
    rolePolicy: null,
    events: [],
  });

describe("runner fork targets", () => {
  test("keeps bounded copies, whole sessions, replies and active targets distinct", () => {
    for (const target of [null, {}, reply, active]) {
      expect(readWire(sideChatFork, target)).toEqual({
        status: "read",
        data: target,
        dropped: false,
      });
    }
    for (const target of [{}, reply, active, anchor]) expect(launch(target).success).toBe(true);
  });

  test("rejects a conflicting selection even when the server reads a newer runner result", () => {
    const conflict = { ...reply, ...active };
    expect(sideChatFork.safeParse(conflict).success).toBe(false);
    expect(readWire(sideChatFork, conflict).status).toBe("invalid");
    expect(readWire(sideChatFork, { ...conflict, extra: true }).status).toBe("invalid");
  });

  test("rejects multiple targets before launching the native fork", () => {
    for (const target of [
      { ...reply, ...active },
      { ...reply, ...anchor },
      { ...active, ...anchor },
    ])
      expect(launch(target).success).toBe(false);
  });
});
