import { describe, expect, test } from "bun:test";
import type { TerminalSummary } from "@openducktor/contracts";
import {
  createTerminalPresentationState,
  type TerminalPresentationState,
  terminalPresentationReducer,
} from "./terminal-presentation-state";
import { terminalSummaryFixture } from "../test-support/terminal-summary-fixture";

const summary = (terminalId: string): TerminalSummary =>
  terminalSummaryFixture(terminalId, { label: terminalId });

const scopeKey = "/repo:task-1";
const sync = (
  state: TerminalPresentationState,
  summaries: TerminalSummary[],
  hostInstanceId = "host-1",
): TerminalPresentationState =>
  terminalPresentationReducer(state, { type: "hostSynced", scopeKey, hostInstanceId, summaries });
/** The state after the first terminal list of the host. */
const synced = (...terminalIds: string[]): TerminalPresentationState =>
  sync(createTerminalPresentationState(), terminalIds.map(summary));

describe("terminalPresentationReducer", () => {
  test("preserves state identity when the host list has no material change", () => {
    const terminal = summary("terminal-a");
    const initial = sync(createTerminalPresentationState(), [terminal]);

    const repeated = sync(initial, [{ ...terminal, context: { ...terminal.context } }]);

    expect(repeated).toBe(initial);
  });

  test("shows a surviving tab when overlapping closes have mixed outcomes", () => {
    let state = synced("terminal-a", "terminal-b");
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
    let state = synced("terminal-a");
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
    let state = synced("terminal-a");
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
    let state = synced("terminal-a");
    state = terminalPresentationReducer(state, {
      type: "terminalForgotten",
      scopeKey,
      terminalId: "terminal-a",
      message: "Terminal terminal-a was forgotten.",
    });
    state = sync(state, [summary("terminal-a")]);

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
    let state = synced("terminal-a");
    state = terminalPresentationReducer(state, {
      type: "terminalForgotten",
      scopeKey,
      terminalId: "terminal-a",
      message: "Terminal terminal-a was forgotten.",
    });
    state = sync(state, [summary("terminal-a")], "host-2");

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
    let state = synced("terminal-a");
    state = terminalPresentationReducer(state, {
      type: "closeStarted",
      scopeKey,
      tabId: "tab:terminal-a",
    });
    state = sync(state, []);
    state = terminalPresentationReducer(state, {
      type: "closeRejected",
      scopeKey,
      tabId: "tab:terminal-a",
    });

    expect(state.scopes[scopeKey]?.tabs).toEqual([]);
    expect(state.scopes[scopeKey]?.closingTabIds).toEqual([]);
  });

  test("gives no second tab to a new user terminal that a restarted host lists during a start", () => {
    let state = synced();
    state = terminalPresentationReducer(state, {
      type: "creationStarted",
      scopeKey,
      tabId: "creating:1",
      label: "/repo",
      actionId: null,
      retry: false,
    });
    state = sync(
      state,
      [summary("new-shell"), { ...summary("worktree-action"), startedBy: "host" }],
      "host-2",
    );

    expect(state.scopes[scopeKey]?.tabs.map((tab) => tab.tabId)).toEqual([
      "creating:1",
      "tab:worktree-action",
    ]);
  });
});
