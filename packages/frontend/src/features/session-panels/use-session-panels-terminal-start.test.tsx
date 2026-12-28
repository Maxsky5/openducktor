import { expect, test } from "bun:test";
import {
  TERMINAL_PROTOCOL_VERSION,
  type TerminalCreateResponse,
  type TerminalSummary,
} from "@openducktor/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  createTerminalBridgeFake,
  observeTerminalList,
  terminalCreation,
} from "@openducktor/frontend-core/test-support/terminal-bridge-fake";
import { SessionViewContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { useTerminals } from "@openducktor/frontend-core/terminals/use-terminals";
import type { PanelId } from "./panel-tab-kinds";
import { sessionPanelOwnerKey } from "./session-panel-layout";
import { entryIdOf, newTaskOwner, WITHOUT_CI_CHECKS } from "./session-panels-test-harness";
import { type SessionPanelModel, useSessionPanels } from "./use-session-panels";
import { terminalSummaryFixture } from "@openducktor/frontend-core/test-support/terminal-summary-fixture";

type PanelFrame = { models: Record<PanelId, SessionPanelModel>; isBottomOpen: boolean };

const terminalIdsOf = (model: SessionPanelModel): string[] =>
  model.tabs.flatMap((tab) => (tab.kind === "terminal" ? [tab.id] : []));

// The host lists a new terminal before it answers the create command, so the panels see the live
// list event first.
test.each(["right", "bottom"] as const)(
  "a terminal started in the %s panel shows one tab in that panel only",
  async (panel: PanelId) => {
    const owner = newTaskOwner();
    const context = { workspaceId: owner.workspaceId, taskId: "task-1" };
    const scope = {
      key: sessionPanelOwnerKey(owner),
      runnerId: TEST_RUNNER_ID,
      context,
      workingDirectory: "/repo",
      workingDirectoryError: "Missing worktree",
    };
    const terminal: TerminalSummary = {
      ...terminalSummaryFixture("new-shell"),
      context,
      lifecycle: "starting",
    };
    const running: TerminalSummary = { ...terminal, lifecycle: "running" };
    const creating = Promise.withResolvers<TerminalCreateResponse>();
    const connection = createTestClientConnection({
      client: {
        systemGetPlatform: async () => "darwin",
        terminalList: async () => ({ hostInstanceId: "host-1", revision: 1, terminals: [] }),
        terminalCreate: () => creating.promise,
      },
    });
    const bridge = createTerminalBridgeFake();
    const frames: PanelFrame[] = [];
    const view = renderHook(
      () => {
        const terminals = useTerminals(
          { scope, isScopeLoading: false },
          { terminalBridge: bridge.terminalBridge },
        );
        const panels = useSessionPanels({
          owner,
          selectionKey: "build",
          unavailableKinds: WITHOUT_CI_CHECKS,
          terminals,
        });
        frames.push({
          models: { right: panels.right, bottom: panels.bottom },
          isBottomOpen: panels.bottomToggle.isOpen,
        });
        return { terminals, panels };
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <ClientConnectionProvider connection={connection}>
            <SessionViewContext value={{ id: "view", isActive: true }}>
              {children}
            </SessionViewContext>
          </ClientConnectionProvider>
        ),
      },
    );
    try {
      await waitFor(() => expect(view.result.current.terminals.isSynced).toBe(true));
      const { emit, emitEmptySnapshot, subscriptionId } = await observeTerminalList(bridge);
      act(() => emitEmptySnapshot("host-1"));
      const isBottomOpen = panel === "bottom";
      const other: PanelId = panel === "right" ? "bottom" : "right";
      act(() => view.result.current.panels[panel].onAddTab());
      act(() => view.result.current.panels[panel].onPick("terminal"));
      const entryId = entryIdOf(view.result.current.panels[panel].tabs, "terminal");
      const firstFrame = frames.length;

      act(() => {
        emit(
          { version: TERMINAL_PROTOCOL_VERSION, type: "list_updated", subscriptionId, revision: 2 },
          terminal,
        );
        emit(
          { version: TERMINAL_PROTOCOL_VERSION, type: "list_updated", subscriptionId, revision: 3 },
          running,
        );
      });
      // The query cache tells its observers on the next tick. The panels render the list event then.
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      await act(async () => {
        creating.resolve(terminalCreation(running, [running], 3));
        await creating.promise;
      });

      expect(view.result.current.terminals.tabs).toMatchObject([
        { terminalId: terminal.terminalId },
      ]);
      const shown = frames.slice(firstFrame);
      // Only the reply changes what the panels show: the tab of the new terminal becomes ready.
      for (const id of ["right", "bottom"] as const) {
        expect(new Set(shown.map((frame) => frame.models[id])).size).toBe(2);
      }
      for (const frame of shown) {
        expect(terminalIdsOf(frame.models[panel])).toEqual([entryId]);
        expect(terminalIdsOf(frame.models[other])).toEqual([]);
        expect(frame.isBottomOpen).toBe(isBottomOpen);
      }
    } finally {
      creating.resolve(terminalCreation(terminal));
      view.unmount();
      await connection.dispose();
    }
  },
);
