import { describe, expect, test } from "bun:test";
import type { TerminalSummary } from "@openducktor/contracts";
import {
  createTerminalPresentationState,
  terminalPresentationReducer,
} from "./terminal-presentation-state";

const summary = (terminalId: string): TerminalSummary => ({
  terminalId,
  label: terminalId,
  context: { workspaceId: "repo", repoPath: "/repo", taskId: "task-1" },
  initialWorkingDir: "/repo/task-1",
  createdAt: "2026-07-17T00:00:00.000Z",
  lifecycle: "running",
  exit: null,
  startedBy: "user",
});

describe("terminalPresentationReducer", () => {
  test("ignores the command result that an older host sends", () => {
    const scopeKey = "/repo:task-1";
    const terminal = summary("terminal-a");
    const initial = terminalPresentationReducer(createTerminalPresentationState(), {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [terminal],
    });
    const withResult = terminalPresentationReducer(initial, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [
        {
          ...terminal,
          initialCommandResult: { type: "exited", exitCode: 1, signal: null, outputTail: [] },
        },
      ],
    });
    expect(withResult).toBe(initial);
  });

  test("preserves state identity when the host list has no material change", () => {
    const scopeKey = "/repo:task-1";
    const terminal = summary("terminal-a");
    const initial = terminalPresentationReducer(createTerminalPresentationState(), {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [terminal],
    });

    const repeated = terminalPresentationReducer(initial, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [{ ...terminal, context: { ...terminal.context } }],
    });

    expect(repeated).toBe(initial);
    expect(repeated.scopes[scopeKey]).toBe(initial.scopes[scopeKey]);
    expect(repeated.scopes[scopeKey]?.tabs).toBe(initial.scopes[scopeKey]?.tabs);
  });

  test("shows a surviving tab when overlapping closes have mixed outcomes", () => {
    const scopeKey = "/repo:task-1";
    let state = createTerminalPresentationState();
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [summary("terminal-a"), summary("terminal-b")],
    });
    state = terminalPresentationReducer(state, {
      type: "closeStarted",
      scopeKey,
      tabId: "tab:terminal-a",
    });
    state = terminalPresentationReducer(state, {
      type: "closeStarted",
      scopeKey,
      tabId: "tab:terminal-b",
    });
    state = terminalPresentationReducer(state, {
      type: "closeRejected",
      scopeKey,
      tabId: "tab:terminal-a",
    });
    state = terminalPresentationReducer(state, {
      type: "closeCompleted",
      scopeKey,
      tabId: "tab:terminal-b",
    });

    expect(state.scopes[scopeKey]?.tabs.map((tab) => tab.tabId)).toEqual(["tab:terminal-a"]);
    expect(state.scopes[scopeKey]?.closingTabIds).toEqual([]);
  });

  test("does not turn an intentionally closing terminal into a lost tab", () => {
    const scopeKey = "/repo:task-1";
    let state = createTerminalPresentationState();
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [summary("terminal-a")],
    });
    state = terminalPresentationReducer(state, {
      type: "closeStarted",
      scopeKey,
      tabId: "tab:terminal-a",
    });
    state = terminalPresentationReducer(state, {
      type: "terminalForgotten",
      scopeKey,
      terminalId: "terminal-a",
      message: "Terminal terminal-a was forgotten.",
    });

    expect(state.scopes[scopeKey]?.tabs).toMatchObject([
      { tabId: "tab:terminal-a", terminalId: "terminal-a", requestState: "ready" },
    ]);

    state = terminalPresentationReducer(state, {
      type: "closeCompleted",
      scopeKey,
      tabId: "tab:terminal-a",
    });
    expect(state.scopes[scopeKey]?.tabs).toEqual([]);
  });

  test("keeps terminal identity stable when a stale close follows a forgotten event", () => {
    const scopeKey = "/repo:task-1";
    let state = createTerminalPresentationState();
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [summary("terminal-a")],
    });
    state = terminalPresentationReducer(state, {
      type: "terminalForgotten",
      scopeKey,
      terminalId: "terminal-a",
      message: "Terminal terminal-a was forgotten.",
    });

    expect(state.scopes[scopeKey]?.tabs).toMatchObject([
      { tabId: "tab:terminal-a", terminalId: null, requestState: "lost" },
    ]);

    state = terminalPresentationReducer(state, {
      type: "closeStarted",
      scopeKey,
      tabId: "tab:terminal-a",
    });
    state = terminalPresentationReducer(state, {
      type: "closeCompleted",
      scopeKey,
      tabId: "tab:terminal-a",
    });

    expect(state.scopes[scopeKey]?.tabs).toEqual([]);
  });

  test("does not restore a forgotten terminal from a stale host list", () => {
    const scopeKey = "/repo:task-1";
    let state = createTerminalPresentationState();
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [summary("terminal-a")],
    });
    state = terminalPresentationReducer(state, {
      type: "terminalForgotten",
      scopeKey,
      terminalId: "terminal-a",
      message: "Terminal terminal-a was forgotten.",
    });
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [summary("terminal-a")],
    });

    expect(state.scopes[scopeKey]?.tabs).toMatchObject([
      {
        tabId: "tab:terminal-a",
        terminalId: null,
        requestState: "lost",
        sourceTerminalId: "terminal-a",
      },
    ]);
  });

  test("does not restore a forgotten terminal after the host restarts", () => {
    const scopeKey = "/repo:task-1";
    let state = createTerminalPresentationState();
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [summary("terminal-a")],
    });
    state = terminalPresentationReducer(state, {
      type: "terminalForgotten",
      scopeKey,
      terminalId: "terminal-a",
      message: "Terminal terminal-a was forgotten.",
    });
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-2",
      summaries: [summary("terminal-a")],
    });

    expect(state.scopes[scopeKey]?.tabs).toMatchObject([
      {
        tabId: "tab:terminal-a",
        terminalId: null,
        requestState: "lost",
        sourceTerminalId: "terminal-a",
      },
    ]);
  });

  test("does not reactivate a tab removed before close rejection", () => {
    const scopeKey = "/repo:task-1";
    let state = createTerminalPresentationState();
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [summary("terminal-a")],
    });
    state = terminalPresentationReducer(state, {
      type: "closeStarted",
      scopeKey,
      tabId: "tab:terminal-a",
    });
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [],
    });
    state = terminalPresentationReducer(state, {
      type: "closeRejected",
      scopeKey,
      tabId: "tab:terminal-a",
    });

    expect(state.scopes[scopeKey]?.tabs).toEqual([]);
    expect(state.scopes[scopeKey]?.closingTabIds).toEqual([]);
  });

  test("gives no second tab to a new user terminal that a restarted host lists during a start", () => {
    const scopeKey = "/repo:task-1";
    let state = terminalPresentationReducer(createTerminalPresentationState(), {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-1",
      summaries: [],
    });
    state = terminalPresentationReducer(state, {
      type: "creationStarted",
      scopeKey,
      tabId: "creating:1",
      label: "/repo",
      actionId: null,
      retry: false,
    });
    state = terminalPresentationReducer(state, {
      type: "hostSynced",
      scopeKey,
      hostInstanceId: "host-2",
      summaries: [summary("new-shell"), { ...summary("worktree-action"), startedBy: "host" }],
    });

    expect(state.scopes[scopeKey]?.tabs.map((tab) => tab.tabId)).toEqual([
      "creating:1",
      "tab:worktree-action",
    ]);
  });
});
