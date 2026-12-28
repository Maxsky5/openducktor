import { describe, expect, test } from "bun:test";
import { createTaskCardFixture } from "../../test-support/shared-test-fixtures";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixtures";
import {
  sessionEntryDotTone,
  sessionEntryIconTone,
  sessionEntryLocation,
  sessionEntryTerminalContext,
  sessionEntryTitleTone,
} from "./session-entry-presentation";
import type { SessionNavigationEntry } from "./session-navigation-read-model";
import { TEST_RUNNER_ID, testWorkspaceRecordCheckouts } from "../../test-support/runner-fixture";

const chat = workspaceSessionRecord("chat");
const task = createTaskCardFixture({ id: "task-1" });

const chatEntry = (overrides: Partial<SessionNavigationEntry> = {}): SessionNavigationEntry => ({
  key: "workspace_session:alpha:chat",
  target: { kind: "workspace_session", workspaceId: "alpha", sessionId: "chat" },
  workspace: {
    workspaceId: "alpha",
    workspaceName: "Alpha",
    checkouts: testWorkspaceRecordCheckouts("/repos/alpha"),
    abbreviation: null,
    tileColor: null,
    iconDataUrl: null,
  },
  title: "Chat",
  runtimeKind: "codex",
  workflowTone: null,
  startedAt: null,
  attention: [],
  status: { kind: "settled", failed: false },
  time: { kind: "none" },
  fault: null,
  chat: { kind: "workspace_session", workspaceId: "alpha", sessionId: "chat" },
  snooze: null,
  context: { kind: "workspace", session: chat },
  ...overrides,
});

const taskSessionEntry = chatEntry({
  key: "task_session:alpha:build",
  target: {
    kind: "task_session",
    workspaceId: "alpha",
    taskId: "task-1",
    role: "build",
    identity: {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "build",
      runtimeKind: "codex",
      workingDirectory: "/wt/build",
    },
  },
  workflowTone: "done",
  context: { kind: "task", task, sessions: [] },
});

describe("session entry presentation", () => {
  test("the icon keeps the attention cue, then follows the status and the workflow", () => {
    expect(sessionEntryIconTone(chatEntry({ attention: ["question"] }), true)).toBe("attention");
    expect(sessionEntryIconTone(chatEntry({ attention: ["question"] }), false)).toBe(
      "attention_read",
    );
    expect(sessionEntryIconTone(chatEntry({ status: { kind: "checking" } }), true)).toBe("muted");
    expect(sessionEntryIconTone(taskSessionEntry, true)).toBe("done");
    expect(sessionEntryIconTone(chatEntry({ status: { kind: "running" } }), true)).toBe(
      "in_progress",
    );
    expect(
      sessionEntryIconTone(chatEntry({ status: { kind: "settled", failed: true } }), true),
    ).toBe("failed");
    expect(sessionEntryIconTone(chatEntry(), true)).toBe("muted");
  });

  test("the title shows attention and dims a read session", () => {
    expect(sessionEntryTitleTone(chatEntry({ attention: ["question"] }), true)).toBe("attention");
    expect(sessionEntryTitleTone(chatEntry({ attention: ["question"] }), false)).toBe(
      "attention_read",
    );
    expect(sessionEntryTitleTone(chatEntry(), false)).toBe("read");
    expect(sessionEntryTitleTone(chatEntry(), true)).toBe("default");
    expect(sessionEntryTitleTone(chatEntry({ status: { kind: "running" } }), false)).toBe(
      "default",
    );
  });

  test("the dot shows the input read state before running", () => {
    const asking = chatEntry({ attention: ["question"], status: { kind: "running" } });
    expect(sessionEntryDotTone(asking, true)).toBe("input_unread");
    expect(sessionEntryDotTone(asking, false)).toBe("input_read");
    expect(sessionEntryDotTone(chatEntry({ status: { kind: "running" } }), true)).toBe("running");
    expect(sessionEntryDotTone(chatEntry(), true)).toBe("unread");
    expect(sessionEntryDotTone(chatEntry(), false)).toBe("read");
  });

  test("a running session that waits on background tasks shows the Background style", () => {
    const waiting = chatEntry({ status: { kind: "running", waitingOnBackground: true } });
    expect(sessionEntryIconTone(waiting, true)).toBe("background");
    expect(sessionEntryDotTone(waiting, true)).toBe("background");

    // Attention always wins over the Background style.
    const asking = chatEntry({
      attention: ["question"],
      status: { kind: "running", waitingOnBackground: true },
    });
    expect(sessionEntryIconTone(asking, true)).toBe("attention");
    expect(sessionEntryDotTone(asking, true)).toBe("input_unread");
  });

  test("the location and terminal context come from the chat or the task session", () => {
    expect(sessionEntryLocation(chatEntry())).toEqual({
      workingDirectory: "/repos/alpha",
      externalSessionId: "native-chat",
    });
    expect(sessionEntryLocation(taskSessionEntry)).toEqual({
      workingDirectory: "/wt/build",
      externalSessionId: "build",
    });
    expect(
      sessionEntryLocation(
        chatEntry({
          target: { kind: "task", workspaceId: "alpha", taskId: "task-1", role: null },
          context: { kind: "task", task, sessions: [] },
        }),
      ),
    ).toEqual({ workingDirectory: null, externalSessionId: null });
    expect(sessionEntryTerminalContext(chatEntry())).toEqual({
      kind: "workspace_session",
      workspaceId: "alpha",
      sessionId: "chat",
    });
    expect(sessionEntryTerminalContext(taskSessionEntry)).toEqual({
      workspaceId: "alpha",
      taskId: "task-1",
    });
  });
});
