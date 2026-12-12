import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, spyOn, test } from "bun:test";
import { createTerminalTransportController } from "@openducktor/frontend-core/terminals/terminal-transport-controller";
import type { TerminalChatTarget } from "@openducktor/frontend-core/terminals/terminal-chat-target";
import type { TerminalExcerpt } from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import * as sharedTerminalBinding from "./shared-terminal-binding";
import type { TerminalBinding } from "./shared-terminal-binding";
import { mountTerminalViewport } from "./terminal-viewport-mount";
import { TerminalViewport } from "./terminal-viewport";

type FakeSelectionState = {
  text: string;
  position:
    | {
        start: { x: number; y: number };
        end: { x: number; y: number };
      }
    | undefined;
};

const createFakeTerminalBinding = (initial: FakeSelectionState) => {
  const state: FakeSelectionState = { ...initial };
  let onSelectionChangeHandler: (() => void) | null = null;
  let clearCount = 0;

  const terminal = {
    rows: 24,
    cols: 80,
    options: { disableStdin: false, cursorBlink: true },
    parser: { registerOscHandler: () => ({ dispose: () => {} }) },
    onResize: () => ({ dispose: () => {} }),
    onData: () => ({ dispose: () => {} }),
    onSelectionChange: (listener: () => void) => {
      onSelectionChangeHandler = listener;
      return { dispose: () => {} };
    },
    attachCustomKeyEventHandler: () => {},
    hasSelection: () => state.position !== undefined,
    getSelection: () => (state.position !== undefined ? state.text : ""),
    getSelectionPosition: () => state.position,
    clearSelection: () => {
      clearCount += 1;
      state.text = "";
      state.position = undefined;
      onSelectionChangeHandler?.();
    },
    reset: () => {},
    resize: () => {},
    scrollToBottom: () => {},
    refresh: () => {},
    focus: () => {},
    paste: () => {},
    write: (_payload: Uint8Array, parsed?: () => void) => parsed?.(),
  };

  return {
    state,
    get clearCount() {
      return clearCount;
    },
    fireSelectionChange: () => onSelectionChangeHandler?.(),
    binding: {
      terminal,
      fitAddon: {
        proposeDimensions: () => ({ cols: 80, rows: 24 }),
        fit: () => {},
      },
      write: (_payload: Uint8Array, parsed: () => void) => parsed(),
      resetLinkState: () => {},
      dispose: () => {},
    },
  };
};

const createIdleTransportController = () =>
  createTerminalTransportController(
    {
      connect: async () => ({
        send: async () => {},
        close: () => {},
      }),
    },
    () => {},
  );

describe("mountTerminalViewport selection capture", () => {
  test("invalidates stale offers across gestures, captures shifted scrollback rows, and distinguishes linear vs rectangular mode", () => {
    const fake = createFakeTerminalBinding({ text: "", position: undefined });
    const bindingSpy = spyOn(sharedTerminalBinding, "createTerminalBinding").mockImplementation(
      // SAFETY: the fake binding implements every terminal and fitAddon method used by mountTerminalViewport.
      () => Object.assign(Object.create(null), fake.binding) as TerminalBinding,
    );

    const container = document.createElement("div");
    document.body.appendChild(container);
    const offers: Array<number | null> = [];
    const controller = createIdleTransportController();
    const mount = mountTerminalViewport({
      container,
      runnerId: TEST_RUNNER_ID,
      terminalId: "term-1",
      controller,
      isActive: () => true,
      isShown: () => true,
      getPlatform: () => "darwin",
      openExternalUrl: async () => {},
      stageFile: async () => "/tmp/file",
      preparePathInput: async () => "",
      writeClipboard: async () => {},
      onAttention: () => {},
      onLifecycle: () => {},
      onForgotten: () => {},
      onTitleChange: () => {},
      onHydrated: () => {},
      onImageDragActiveChange: () => {},
      onInteractionFailure: () => {},
      onSelectionOfferChange: (token) => offers.push(token),
    });

    try {
      // Linear selection ending at column 0 of row 12 ends on displayed row 12 (1-based).
      container.dispatchEvent(new MouseEvent("mousedown", { button: 0, detail: 1, altKey: false }));
      fake.state.text = "  Error line 1\nError line 2\n";
      fake.state.position = { start: { x: 0, y: 10 }, end: { x: 0, y: 12 } };
      fake.fireSelectionChange();

      const firstToken = offers.at(-1);
      expect(firstToken).not.toBeNull();
      expect(firstToken).toBeGreaterThan(0);

      // Scrollback trims 3 lines without firing onSelectionChange: endpoints shift, offer survives.
      fake.state.position = { start: { x: 0, y: 7 }, end: { x: 0, y: 9 } };
      const captured = mount.readSelectionOffer(firstToken!, "vitest");
      expect(captured).toEqual({
        terminalName: "vitest",
        firstRow: 8,
        lastRow: 9,
        text: "  Error line 1\nError line 2\n",
      });
      // Pure read does not clear xterm's selection until clearSelection is explicitly called.
      expect(fake.clearCount).toBe(0);
      mount.clearSelection();
      expect(fake.clearCount).toBe(1);

      // Re-selecting identical text & endpoints starts a new gesture and invalidates earlier token.
      container.dispatchEvent(new MouseEvent("mousedown", { button: 0, detail: 1, altKey: false }));
      fake.state.text = "same";
      fake.state.position = { start: { x: 1, y: 2 }, end: { x: 5, y: 2 } };
      fake.fireSelectionChange();
      const tokenA = offers.at(-1)!;

      container.dispatchEvent(new MouseEvent("mousedown", { button: 0, detail: 1, altKey: true }));
      expect(offers.at(-1)).toBeNull();
      fake.state.text = "col1\ncol2";
      fake.state.position = { start: { x: 4, y: 2 }, end: { x: 0, y: 4 } };
      fake.fireSelectionChange();
      const tokenB = offers.at(-1)!;

      expect(mount.readSelectionOffer(tokenA, "Shell")).toBeNull();
      // Rectangular selection includes both endpoint rows (2->3, 4->5).
      expect(mount.readSelectionOffer(tokenB, "Shell")).toEqual({
        terminalName: "Shell",
        firstRow: 3,
        lastRow: 5,
        text: "col1\ncol2",
      });
      mount.clearSelection();

      // A fresh Shift+drag linear selection after Alt+drag resets selectionMode to linear.
      container.dispatchEvent(
        new MouseEvent("mousedown", { button: 0, detail: 1, altKey: false, shiftKey: true }),
      );
      fake.state.text = "shift-line\n";
      fake.state.position = { start: { x: 0, y: 10 }, end: { x: 0, y: 12 } };
      fake.fireSelectionChange();
      const shiftLinearToken = offers.at(-1)!;
      expect(mount.readSelectionOffer(shiftLinearToken, "Shell")).toEqual({
        terminalName: "Shell",
        firstRow: 11,
        lastRow: 12,
        text: "shift-line\n",
      });

      // Repeating an identical selection where xterm skips onSelectionChange at mouseup still
      // invalidates the previous token on mousedown and issues a fresh offer token at mouseup.
      container.dispatchEvent(
        new MouseEvent("mousedown", { button: 0, detail: 1, altKey: false, bubbles: true }),
      );
      fake.state.text = "repeated error\nline 2";
      fake.state.position = { start: { x: 0, y: 1 }, end: { x: 6, y: 2 } };
      fake.fireSelectionChange();
      container.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
      const repeatToken1 = offers.at(-1);
      expect(repeatToken1).not.toBeNull();
      const offerCountAfterFirst = offers.length;

      container.dispatchEvent(
        new MouseEvent("mousedown", { button: 0, detail: 1, altKey: false, bubbles: true }),
      );
      expect(offers.at(-1)).toBeNull();
      container.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
      const repeatToken2 = offers.at(-1);
      expect(repeatToken2).not.toBeNull();
      expect(repeatToken2).not.toBe(repeatToken1);
      expect(offers.length).toBe(offerCountAfterFirst + 2);
      expect(mount.readSelectionOffer(repeatToken1!, "Shell")).toBeNull();
      expect(mount.readSelectionOffer(repeatToken2!, "Shell")).toEqual({
        terminalName: "Shell",
        firstRow: 2,
        lastRow: 3,
        text: "repeated error\nline 2",
      });
    } finally {
      mount.dispose();
      controller.dispose();
      container.remove();
      bindingSpy.mockRestore();
    }
  });
});

describe("TerminalViewport Add to chat action", () => {
  test("offers Add to chat through the real viewport mount, preserves selection on rejected commit, and invalidates on destination or activity change", () => {
    const fake = createFakeTerminalBinding({ text: "", position: undefined });
    const bindingSpy = spyOn(sharedTerminalBinding, "createTerminalBinding").mockImplementation(
      // SAFETY: the fake binding implements every terminal and fitAddon method used by mountTerminalViewport.
      () => Object.assign(Object.create(null), fake.binding) as TerminalBinding,
    );

    const appended: TerminalExcerpt[] = [];
    let allowCommit = true;
    const targetA: TerminalChatTarget = {
      bindingKey: "chat-a",
      appendExcerpt: (excerpt) => {
        if (!allowCommit) return false;
        appended.push(excerpt);
        return true;
      },
    };
    const targetB: TerminalChatTarget = {
      bindingKey: "chat-b",
      appendExcerpt: (excerpt) => {
        appended.push(excerpt);
        return true;
      },
    };

    const controller = createIdleTransportController();
    const connection = createTestClientConnection();
    const attachSpy = spyOn(controller, "subscribe").mockImplementation((_id, listener) => {
      listener(
        {
          version: 3,
          type: "snapshot",
          runnerId: TEST_RUNNER_ID,
          terminalId: "term-1",
          earliestRetainedSequence: 0,
          snapshotSequenceEnd: 0,
          lifecycle: "running",
          title: "build",
          complete: true,
        },
        new Uint8Array(0),
      );
      return () => {};
    });

    const renderViewport = (props: {
      active: boolean;
      terminalName: string;
      chatTarget: TerminalChatTarget | null;
    }) => (
      <QueryProvider connection={connection}>
        <TerminalViewport
          runnerId={TEST_RUNNER_ID}
          terminalId="term-1"
          terminalName={props.terminalName}
          controller={controller}
          platform="darwin"
          active={props.active}
          shown={props.active}
          focusRequest={0}
          chatTarget={props.chatTarget}
          onAttention={() => {}}
          onLifecycle={() => {}}
          onForgotten={() => {}}
          onTitleChange={() => {}}
        />
      </QueryProvider>
    );

    const view = render(renderViewport({ active: true, terminalName: "build", chatTarget: null }));
    try {
      // Without an editable destination, selection offers nothing.
      fake.state.text = "ERR!";
      fake.state.position = { start: { x: 0, y: 4 }, end: { x: 4, y: 6 } };
      act(() => fake.fireSelectionChange());
      expect(screen.queryByRole("button", { name: "Add to chat" })).toBeNull();

      // With an editable destination, rejected commit keeps xterm's selection and offer intact.
      view.rerender(renderViewport({ active: true, terminalName: "build", chatTarget: targetA }));
      act(() => fake.fireSelectionChange());
      allowCommit = false;
      fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
      expect(appended).toEqual([]);
      expect(fake.clearCount).toBe(0);
      expect(screen.getByRole("button", { name: "Add to chat" })).toBeTruthy();

      // Accepted commit appends the excerpt, clears xterm selection, and hides the button.
      allowCommit = true;
      fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
      expect(appended).toEqual([{ terminalName: "build", firstRow: 5, lastRow: 7, text: "ERR!" }]);
      expect(fake.clearCount).toBe(1);
      expect(screen.queryByRole("button", { name: "Add to chat" })).toBeNull();

      // Changing destination invalidates an existing offered selection.
      fake.state.text = "ERR2";
      fake.state.position = { start: { x: 0, y: 1 }, end: { x: 4, y: 1 } };
      act(() => fake.fireSelectionChange());
      expect(screen.getByRole("button", { name: "Add to chat" })).toBeTruthy();
      view.rerender(renderViewport({ active: true, terminalName: "build", chatTarget: targetB }));
      expect(screen.queryByRole("button", { name: "Add to chat" })).toBeNull();

      // Becoming inactive invalidates an existing offered selection.
      act(() => fake.fireSelectionChange());
      expect(screen.getByRole("button", { name: "Add to chat" })).toBeTruthy();
      view.rerender(renderViewport({ active: false, terminalName: "build", chatTarget: targetB }));
      expect(screen.queryByRole("button", { name: "Add to chat" })).toBeNull();
    } finally {
      view.unmount();
      attachSpy.mockRestore();
      controller.dispose();
      bindingSpy.mockRestore();
    }
  });
});
