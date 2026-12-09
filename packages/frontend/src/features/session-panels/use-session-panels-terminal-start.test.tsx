import { expect, test } from "bun:test";
import {
  decodeTerminalProtocolFrame,
  encodeTerminalListSummary,
  encodeTerminalProtocolFrame,
  TERMINAL_PROTOCOL_VERSION,
  type TerminalCreateResponse,
  type TerminalListMessage,
  type TerminalSummary,
} from "@openducktor/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { SessionViewContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import type { TerminalBridge } from "@openducktor/frontend-core/terminals/terminal-bridge";
import { useTerminals } from "@openducktor/frontend-core/terminals/use-terminals";
import type { PanelId } from "./panel-tab-kinds";
import { sessionPanelOwnerKey } from "./session-panel-layout";
import { newTaskOwner, WITHOUT_CI_CHECKS } from "./session-panels-test-harness";
import { type SessionPanelModel, useSessionPanels } from "./use-session-panels";

type PanelFrame = {
  right: string[];
  bottom: string[];
  isBottomOpen: boolean;
  models: Record<PanelId, SessionPanelModel>;
};

const terminalIdsOf = (tabs: readonly { kind: string; id: string }[]): string[] =>
  tabs.flatMap((tab) => (tab.kind === "terminal" ? [tab.id] : []));

// The host lists a new terminal before it answers the create command, so the panels see the live
// list event first.
test.each(["right", "bottom"] as const)(
  "a terminal started in the %s panel shows one tab in that panel only",
  async (panel: PanelId) => {
    const owner = newTaskOwner();
    const context = { workspaceId: owner.workspaceId, repoPath: "/repo", taskId: "task-1" };
    const scope = {
      key: sessionPanelOwnerKey(owner),
      context,
      workingDirectory: "/repo",
      workingDirectoryError: "Missing worktree",
    };
    const terminal: TerminalSummary = {
      terminalId: "new-shell",
      label: "/repo",
      context,
      initialWorkingDir: "/repo",
      createdAt: "2026-12-10T00:00:00.000Z",
      lifecycle: "starting",
      exit: null,
      startedBy: "user",
    };
    const creating = Promise.withResolvers<TerminalCreateResponse>();
    const connection = createTestClientConnection({
      client: {
        systemGetPlatform: async () => "darwin",
        terminalList: async () => ({ hostInstanceId: "host", revision: 1, terminals: [] }),
        terminalCreate: () => creating.promise,
      },
    });
    const transport = Promise.withResolvers<(frame: Uint8Array) => void>();
    const sentFrames: Uint8Array[] = [];
    const terminalBridge: TerminalBridge = {
      connect: async (onFrame, onStateChange) => {
        transport.resolve(onFrame);
        onStateChange("connected");
        return {
          send: async (frame) => {
            sentFrames.push(frame);
          },
          close: () => undefined,
        };
      },
    };
    const frames: PanelFrame[] = [];
    const view = renderHook(
      () => {
        const terminals = useTerminals(
          { scope, isScopeLoading: false },
          { hostClient: connection.host.client, terminalBridge },
        );
        const panels = useSessionPanels({
          owner,
          selectionKey: "build",
          unavailableKinds: WITHOUT_CI_CHECKS,
          terminals,
        });
        frames.push({
          right: terminalIdsOf(panels.right.tabs),
          bottom: terminalIdsOf(panels.bottom.tabs),
          isBottomOpen: panels.bottomToggle.isOpen,
          models: { right: panels.right, bottom: panels.bottom },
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
      await waitFor(() =>
        expect(
          sentFrames.map((frame) => decodeTerminalProtocolFrame(frame).message.type),
        ).toContain("observe_list"),
      );
      const request = sentFrames
        .map((frame) => decodeTerminalProtocolFrame(frame).message)
        .find((message) => message.type === "observe_list");
      if (request?.type !== "observe_list") throw new Error("The terminal list did not subscribe.");
      const { subscriptionId } = request;
      const onFrame = await transport.promise;
      const emit = (message: TerminalListMessage, summary?: TerminalSummary) =>
        onFrame(
          encodeTerminalProtocolFrame({
            message,
            payload: summary ? encodeTerminalListSummary(summary) : new Uint8Array(),
          }),
        );
      act(() => {
        emit({
          version: TERMINAL_PROTOCOL_VERSION,
          type: "list_snapshot_start",
          subscriptionId,
          hostInstanceId: "host",
          revision: 1,
        });
        emit({ version: TERMINAL_PROTOCOL_VERSION, type: "list_snapshot_end", subscriptionId });
      });
      const isBottomOpen = panel === "bottom";
      const other: PanelId = panel === "right" ? "bottom" : "right";
      act(() => view.result.current.panels[panel].onAddTab());
      act(() => view.result.current.panels[panel].onPick("terminal"));
      const [entryId] = terminalIdsOf(view.result.current.panels[panel].tabs);
      expect(entryId).toBeDefined();
      const firstFrame = frames.length;

      act(() => {
        emit(
          { version: TERMINAL_PROTOCOL_VERSION, type: "list_updated", subscriptionId, revision: 2 },
          terminal,
        );
        emit(
          { version: TERMINAL_PROTOCOL_VERSION, type: "list_updated", subscriptionId, revision: 3 },
          { ...terminal, lifecycle: "running" },
        );
      });
      // The query cache tells its observers on the next tick. The panels render the list event then.
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      const running = { ...terminal, lifecycle: "running" as const };
      await act(async () => {
        creating.resolve({
          ref: { terminalId: terminal.terminalId },
          summary: running,
          list: { hostInstanceId: "host", revision: 3, terminals: [running] },
        });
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
        expect(frame[panel]).toEqual([entryId ?? ""]);
        expect(frame[other]).toEqual([]);
        expect(frame.isBottomOpen).toBe(isBottomOpen);
      }
    } finally {
      creating.resolve({
        ref: { terminalId: terminal.terminalId },
        summary: terminal,
        list: { hostInstanceId: "host", revision: 2, terminals: [terminal] },
      });
      view.unmount();
      await connection.dispose();
    }
  },
);
