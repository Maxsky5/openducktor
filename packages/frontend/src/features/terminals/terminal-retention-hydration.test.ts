import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ITerminalOptions } from "@xterm/xterm";
import {
  TERMINAL_PROTOCOL_VERSION,
  type TerminalRef,
  type TerminalServerMessage,
} from "@openducktor/contracts";
import { type TerminalViewportMount, mountTerminalViewport } from "./terminal-viewport-mount";
import * as sharedTerminalBinding from "./shared-terminal-binding";
import type { TerminalBinding } from "./shared-terminal-binding";
import type {
  TerminalFrameListener,
  TerminalTransportController,
} from "@openducktor/frontend-core/terminals/terminal-transport-controller";
import { EMPTY_TERMINAL_ACTIVITY } from "@openducktor/frontend-core/terminals/terminal-activity-store";

if (globalThis.document === undefined) {
  GlobalRegistrator.register();
}

// packages/host terminal limits: 32 live sessions + 64 retained exited sessions.
const PRODUCTION_TERMINAL_MOUNT_COUNT = 96;
const STALE_BUFFER_LINES = 4;

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

const createController = () => {
  const listeners = new Map<string, TerminalFrameListener>();
  const controller: TerminalTransportController = {
    acknowledge: async () => undefined,
    closeTerminal: async <Result extends { closed: boolean }>(
      _terminal: TerminalRef,
      closeHostTerminal: () => Promise<Result>,
    ) => closeHostTerminal(),
    connect: async () => undefined,
    subscribeList: () => () => undefined,
    dispose: async () => undefined,
    releaseEmulator: () => undefined,
    resize: async () => undefined,
    readActivity: () => EMPTY_TERMINAL_ACTIVITY,
    subscribeActivity: () => () => undefined,
    subscribe: ({ terminalId }: TerminalRef, listener: TerminalFrameListener) => {
      listeners.set(terminalId, listener);
      return () => {
        listeners.delete(terminalId);
      };
    },
    write: async () => undefined,
  };
  return { controller, listeners };
};

/** Mounts a viewport with inert callbacks. A failed interaction fails the test. */
const mountTestViewport = (
  input: Pick<Parameters<typeof mountTerminalViewport>[0], "container" | "controller"> &
    Partial<Parameters<typeof mountTerminalViewport>[0]>,
): TerminalViewportMount =>
  mountTerminalViewport({
    runnerId: TEST_RUNNER_ID,
    terminalId: "terminal-1",
    isActive: () => false,
    isShown: () => true,
    getPlatform: () => "darwin",
    openExternalUrl: async () => {
      throw new Error("No browser is available in this test.");
    },
    stageFile: async () => "/tmp/image.png",
    preparePathInput: async () => "/tmp/image.png",
    writeClipboard: async () => undefined,
    onAttention: () => undefined,
    onLifecycle: () => undefined,
    onForgotten: () => undefined,
    onTitleChange: () => undefined,
    onHydrated: () => undefined,
    onImageDragActiveChange: () => undefined,
    onInteractionFailure: (_title, cause) => {
      throw cause;
    },
    ...input,
  });

const sendStaleBuffer = (listener: TerminalFrameListener, terminalId: string): void => {
  const payload = new TextEncoder().encode(
    `${terminalId} stale log\r\n`.repeat(STALE_BUFFER_LINES),
  );
  const snapshot: TerminalServerMessage = {
    version: TERMINAL_PROTOCOL_VERSION,
    runnerId: TEST_RUNNER_ID,
    type: "snapshot",
    terminalId,
    earliestRetainedSequence: 0,
    snapshotSequenceEnd: payload.byteLength,
    lifecycle: "running",
    title: terminalId,
    complete: true,
  };
  listener(snapshot, new Uint8Array());
  listener(
    {
      version: TERMINAL_PROTOCOL_VERSION,
      runnerId: TEST_RUNNER_ID,
      type: "output",
      terminalId,
      sequenceStart: 0,
      sequenceEnd: payload.byteLength,
      replay: true,
    },
    payload,
  );
};

const createLightweightBinding = () => {
  let output = "";
  let inputListener: (data: string) => void = () => undefined;
  let keyListener: (event: KeyboardEvent) => boolean = () => true;
  let resizeListener: (grid: { cols: number; rows: number }) => void = () => undefined;
  const parsedCallbacks: Array<() => void> = [];
  const subscription = { dispose: mock(() => undefined) };
  const options: ITerminalOptions = {};
  const terminal = {
    cols: 80,
    rows: 24,
    options,
    _core: { _inputHandler: { _parser: { precedingJoinState: 0 } } },
    write: mock((payload: Uint8Array, parsed: () => void) => {
      output += new TextDecoder().decode(payload);
      parsedCallbacks.push(parsed);
    }),
    onResize: (listener: typeof resizeListener) => {
      resizeListener = listener;
      return subscription;
    },
    onData: (listener: typeof inputListener) => {
      inputListener = listener;
      return subscription;
    },
    onSelectionChange: () => subscription,
    reset: mock(() => {
      output = "";
    }),
    resize: mock((cols: number, rows: number) => {
      terminal.cols = cols;
      terminal.rows = rows;
      resizeListener({ cols, rows });
    }),
    parser: { registerOscHandler: () => subscription },
    attachCustomKeyEventHandler: (listener: typeof keyListener) => {
      keyListener = listener;
    },
    hasSelection: () => false,
    getSelection: () => "",
    getSelectionPosition: () => undefined,
    clearSelection: () => undefined,
    scrollToBottom: mock(() => undefined),
    refresh: mock(() => undefined),
    focus: mock(() => undefined),
  };
  const binding = {
    terminal,
    write: terminal.write,
    fitAddon: {
      fit: mock(() => undefined),
      proposeDimensions: mock(() => ({ cols: 120, rows: 40 })),
    },
    resetLinkState: mock(() => undefined),
    dispose: mock(() => undefined),
  };
  return {
    binding,
    parsedCallbacks,
    readOutput: () => output,
    sendInput: (data: string) => inputListener(data),
    sendKey: (event: KeyboardEvent) => keyListener(event),
  };
};

describe("retained terminal rendering", () => {
  test("flushes the pending viewport and host grid before Ctrl-C input", async () => {
    const lightweight = createLightweightBinding();
    const createBinding = spyOn(sharedTerminalBinding, "createTerminalBinding").mockImplementation(
      // SAFETY: the fake terminal implements every binding method used by this mount test.
      () => Object.assign(Object.create(null), lightweight.binding) as TerminalBinding,
    );
    const { controller } = createController();
    const operations: string[] = [];
    controller.resize = async (_terminalId, columns, rows) => {
      operations.push(`resize:${columns}x${rows}`);
    };
    controller.write = async (_terminalId, data) => {
      operations.push(`input:${[...data].join(",")}`);
    };
    const container = document.createElement("div");
    Object.defineProperties(container, {
      clientWidth: { value: 800 },
      clientHeight: { value: 400 },
    });
    document.body.append(container);
    const nativeResizeObserver = globalThis.ResizeObserver;
    let notifyResize: ResizeObserverCallback = () => undefined;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        notifyResize = callback;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    let mount: TerminalViewportMount | null = null;
    try {
      mount = mountTestViewport({
        container,
        controller,
        isActive: () => true,
      });
      lightweight.binding.fitAddon.fit.mockImplementation(() => {
        lightweight.binding.terminal.resize(120, 40);
      });
      notifyResize([], new nativeResizeObserver(() => undefined));
      expect(lightweight.sendKey(new KeyboardEvent("keydown", { ctrlKey: true, key: "c" }))).toBe(
        false,
      );
      await Bun.sleep(0);

      expect(operations).toEqual(["resize:120x40", "input:3"]);
    } finally {
      globalThis.ResizeObserver = nativeResizeObserver;
      mount?.dispose();
      container.remove();
      createBinding.mockRestore();
    }
  });

  test("reads the first screen of a hidden terminal, then takes output only while it shows", async () => {
    const lightweight = createLightweightBinding();
    const createBinding = spyOn(sharedTerminalBinding, "createTerminalBinding").mockImplementation(
      // SAFETY: the fake terminal implements every binding method used by this mount test.
      () => Object.assign(Object.create(null), lightweight.binding) as TerminalBinding,
    );
    const { controller, listeners } = createController();
    const transport: string[] = [];
    controller.acknowledge = async (_terminalId, sequenceEnd) => {
      transport.push(`ack:${sequenceEnd}`);
    };
    const subscribe = controller.subscribe;
    controller.subscribe = (terminalId, listener) => {
      const unsubscribe = subscribe(terminalId, listener);
      return () => {
        transport.push("detach");
        unsubscribe();
      };
    };
    const container = document.createElement("div");
    document.body.append(container);
    let mount: TerminalViewportMount | null = null;
    try {
      mount = mountTestViewport({
        container,
        controller,
        isShown: () => false,
      });
      const listener = listeners.get("terminal-1");
      if (!listener) throw new Error("Expected the hidden terminal to read its first screen.");
      sendStaleBuffer(listener, "terminal-1");
      for (const parsed of lightweight.parsedCallbacks) parsed();

      expect(listeners.has("terminal-1")).toBe(false);
      // The parsed first screen sends its ACK before the detach, so a show replays nothing.
      const screenBytes = new TextEncoder().encode(
        "terminal-1 stale log\r\n".repeat(STALE_BUFFER_LINES),
      ).byteLength;
      expect(transport).toEqual([`ack:${screenBytes}`, "detach"]);

      mount.setShown(true);
      await Bun.sleep(0);
      expect(listeners.has("terminal-1")).toBe(true);

      mount.setShown(false);
      expect(listeners.has("terminal-1")).toBe(false);
    } finally {
      mount?.dispose();
      container.remove();
      createBinding.mockRestore();
    }
  });

  test("sends no ACK for output of an ended attachment and skips its bytes in the replay", async () => {
    const lightweight = createLightweightBinding();
    const createBinding = spyOn(sharedTerminalBinding, "createTerminalBinding").mockImplementation(
      // SAFETY: the fake terminal implements every binding method used by this mount test.
      () => Object.assign(Object.create(null), lightweight.binding) as TerminalBinding,
    );
    const { controller, listeners } = createController();
    const acknowledge = spyOn(controller, "acknowledge");
    const container = document.createElement("div");
    document.body.append(container);
    const output = (sequenceEnd: number, text: string) =>
      [
        {
          version: TERMINAL_PROTOCOL_VERSION,
          runnerId: TEST_RUNNER_ID,
          type: "output",
          terminalId: "terminal-1",
          sequenceStart: 0,
          sequenceEnd,
          replay: true,
        },
        new TextEncoder().encode(text),
      ] as const;
    let mount: TerminalViewportMount | null = null;
    try {
      mount = mountTestViewport({
        container,
        controller,
      });
      const firstListener = listeners.get("terminal-1");
      if (!firstListener) throw new Error("Expected the shown terminal to attach.");
      firstListener(
        {
          version: TERMINAL_PROTOCOL_VERSION,
          runnerId: TEST_RUNNER_ID,
          type: "snapshot",
          terminalId: "terminal-1",
          earliestRetainedSequence: 0,
          snapshotSequenceEnd: 0,
          lifecycle: "running",
          title: "Shell",
          complete: true,
        },
        new Uint8Array(),
      );
      firstListener(...output(3, "abc"));
      // The terminal hides before xterm parses the output of the first attachment.
      mount.setShown(false);
      for (const parsed of lightweight.parsedCallbacks.splice(0)) parsed();
      await Bun.sleep(0);
      expect(acknowledge).not.toHaveBeenCalled();

      mount.setShown(true);
      const secondListener = listeners.get("terminal-1");
      if (!secondListener) throw new Error("Expected the shown terminal to attach again.");
      // The host replays from the last ACK, so the replay repeats bytes that xterm has already.
      secondListener(...output(5, "abcde"));
      for (const parsed of lightweight.parsedCallbacks.splice(0)) parsed();
      await Bun.sleep(0);

      expect(lightweight.readOutput()).toBe("abcde");
      expect(acknowledge.mock.calls).toEqual([
        [{ runnerId: TEST_RUNNER_ID, terminalId: "terminal-1" }, 5],
      ]);
    } finally {
      mount?.dispose();
      container.remove();
      createBinding.mockRestore();
    }
  });

  test("keeps an exited terminal readable but sends no more input to the host", async () => {
    const lightweight = createLightweightBinding();
    const createBinding = spyOn(sharedTerminalBinding, "createTerminalBinding").mockImplementation(
      // SAFETY: the fake terminal implements every binding method used by this mount test.
      () => Object.assign(Object.create(null), lightweight.binding) as TerminalBinding,
    );
    const { controller, listeners } = createController();
    const inputs: string[] = [];
    const failures: unknown[] = [];
    const lifecycles: string[] = [];
    controller.write = async (_terminalId, data) => {
      inputs.push(new TextDecoder().decode(data));
    };
    const container = document.createElement("div");
    document.body.append(container);
    let mount: TerminalViewportMount | null = null;
    try {
      mount = mountTestViewport({
        container,
        controller,
        isActive: () => true,
        onLifecycle: (lifecycle) => lifecycles.push(lifecycle),
        onInteractionFailure: (_title, cause) => failures.push(cause),
      });
      lightweight.sendInput("ls\r");
      await Bun.sleep(0);
      listeners.get("terminal-1")?.(
        {
          version: TERMINAL_PROTOCOL_VERSION,
          runnerId: TEST_RUNNER_ID,
          type: "lifecycle",
          terminalId: "terminal-1",
          lifecycle: "exited",
          exitCode: 0,
          signal: null,
          finalSequence: 0,
        },
        new Uint8Array(),
      );
      lightweight.sendInput("pwd\r");
      await Bun.sleep(0);

      expect(lifecycles).toEqual(["exited"]);
      expect(inputs).toEqual(["ls\r"]);
      expect(failures).toEqual([]);
      expect(lightweight.binding.terminal.options).toEqual({
        disableStdin: true,
        cursorBlink: false,
      });
    } finally {
      mount?.dispose();
      container.remove();
      createBinding.mockRestore();
    }
  });

  test("skips unusable grids and fits the smallest usable grid", async () => {
    const lightweight = createLightweightBinding();
    const createBinding = spyOn(sharedTerminalBinding, "createTerminalBinding").mockImplementation(
      // SAFETY: the fake terminal implements every binding method used by this mount test.
      () => Object.assign(Object.create(null), lightweight.binding) as TerminalBinding,
    );
    const { controller } = createController();
    const sizes: string[] = [];
    let active = false;
    controller.resize = async (_terminalId, columns, rows) => {
      sizes.push(`${columns}x${rows}`);
    };
    let width = 800;
    let height = 400;
    const container = document.createElement("div");
    Object.defineProperties(container, {
      clientWidth: { get: () => width },
      clientHeight: { get: () => height },
    });
    container.style.padding = "4px 8px";
    document.body.append(container);
    lightweight.binding.fitAddon.fit.mockImplementation(() => {
      lightweight.binding.terminal.resize(
        width <= 17 ? 2 : width <= 18 ? 3 : 120,
        height <= 9 ? 1 : height <= 10 ? 2 : 40,
      );
    });
    lightweight.binding.fitAddon.proposeDimensions.mockImplementation(() => ({
      cols: width <= 17 ? 2 : width <= 18 ? 3 : 120,
      rows: height <= 9 ? 1 : height <= 10 ? 2 : 40,
    }));
    const nativeResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    let mount: TerminalViewportMount | null = null;
    try {
      try {
        mount = mountTestViewport({
          container,
          terminalId: "terminal-hidden-task",
          controller,
          isActive: () => active,
        });
      } finally {
        globalThis.ResizeObserver = nativeResizeObserver;
      }
      active = true;
      for (const [collapsedWidth, collapsedHeight] of [
        [800, 8],
        [8, 400],
        [800, 9],
        [17, 400],
      ] as const) {
        width = collapsedWidth;
        height = collapsedHeight;
        mount.activate(false);
        await Bun.sleep(0);
        expect(lightweight.binding.terminal.cols).toBe(80);
        expect(lightweight.binding.terminal.rows).toBe(24);
        expect(sizes).toEqual([]);
      }

      width = 18;
      height = 10;
      mount.activate(false);
      await Bun.sleep(0);
      expect(lightweight.binding.terminal.cols).toBe(3);
      expect(lightweight.binding.terminal.rows).toBe(2);
      expect(sizes).toEqual(["3x2"]);

      width = 800;
      height = 400;
      mount.activate(false);
      await Bun.sleep(0);
      expect(lightweight.binding.terminal.cols).toBe(120);
      expect(lightweight.binding.terminal.rows).toBe(40);
      expect(sizes).toEqual(["3x2", "120x40"]);
    } finally {
      mount?.dispose();
      container.remove();
      createBinding.mockRestore();
    }
  });

  test("holds input during restore and refits the live viewport after parsing", async () => {
    const lightweight = createLightweightBinding();
    const fit = lightweight.binding.fitAddon.fit;
    fit.mockImplementation(() => {
      lightweight.binding.terminal.resize(120, 40);
    });
    const createBinding = spyOn(sharedTerminalBinding, "createTerminalBinding").mockImplementation(
      // SAFETY: the fake terminal implements each method used by this mount test.
      () => Object.assign(Object.create(null), lightweight.binding) as TerminalBinding,
    );
    const { controller, listeners } = createController();
    const operations: string[] = [];
    controller.resize = async (_terminalId, columns, rows) => {
      operations.push(`resize:${columns}x${rows}`);
    };
    controller.write = async (_terminalId, data) => {
      operations.push(`input:${new TextDecoder().decode(data)}`);
    };
    const container = document.createElement("div");
    Object.defineProperties(container, {
      clientHeight: { value: 400 },
      clientWidth: { value: 800 },
    });
    document.body.append(container);
    const nativeResizeObserver = globalThis.ResizeObserver;
    let notifyResize: ResizeObserverCallback = () => undefined;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        notifyResize = callback;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    let mount: TerminalViewportMount;
    try {
      mount = mountTestViewport({
        container,
        controller,
        isActive: () => true,
      });
    } finally {
      globalThis.ResizeObserver = nativeResizeObserver;
    }
    try {
      await nextFrame();
      operations.length = 0;
      fit.mockClear();
      const listener = listeners.get("terminal-1");
      if (!listener) throw new Error("Expected terminal to subscribe.");
      notifyResize([], new nativeResizeObserver(() => undefined));
      listener(
        {
          version: TERMINAL_PROTOCOL_VERSION,
          runnerId: TEST_RUNNER_ID,
          type: "screen_restore",
          terminalId: "terminal-1",
          sequenceEnd: 1,
          columns: 80,
          rows: 24,
          precedingJoinState: 2,
        },
        new TextEncoder().encode("restored"),
      );
      lightweight.sendInput("a");
      mount.activate(false);
      await nextFrame();
      await Promise.resolve();
      expect(operations).toEqual([]);
      expect(fit).not.toHaveBeenCalled();
      expect(lightweight.binding.terminal.cols).toBe(80);
      expect(lightweight.binding.terminal.rows).toBe(24);
      expect(lightweight.binding.terminal._core._inputHandler._parser.precedingJoinState).toBe(0);
      expect(lightweight.binding.terminal.resize).toHaveBeenCalledWith(80, 24);
      expect(lightweight.readOutput()).toBe("restored");
      lightweight.parsedCallbacks[0]?.();
      await Bun.sleep(0);
      expect(fit).toHaveBeenCalledTimes(1);
      expect(lightweight.binding.terminal._core._inputHandler._parser.precedingJoinState).toBe(2);
      expect(lightweight.readOutput()).toBe("restored");
      expect(operations).toEqual(["resize:120x40", "input:a"]);
    } finally {
      mount.dispose();
      container.remove();
      createBinding.mockRestore();
    }
  });

  test("hydrates and retains 96 terminal identities through the binding boundary", async () => {
    const bindings: ReturnType<typeof createLightweightBinding>[] = [];
    const createBinding = spyOn(sharedTerminalBinding, "createTerminalBinding").mockImplementation(
      () => {
        const lightweight = createLightweightBinding();
        bindings.push(lightweight);
        // SAFETY: the fake terminal and fit add-on cover every member this test exercises.
        return Object.assign(Object.create(null), lightweight.binding) as TerminalBinding;
      },
    );
    const { controller, listeners } = createController();
    const releaseEmulator = spyOn(controller, "releaseEmulator");
    const acknowledge = spyOn(controller, "acknowledge");
    const activeTerminalIds = new Set<string>(["terminal-0"]);
    const hydratedTerminalIds = new Set<string>();
    let finishHydration: () => void = () => undefined;
    const allHydrated = new Promise<void>((resolve) => {
      finishHydration = resolve;
    });
    const retained: Array<{
      container: HTMLDivElement;
      mount: TerminalViewportMount;
      terminalId: string;
    }> = [];

    try {
      for (let index = 0; index < PRODUCTION_TERMINAL_MOUNT_COUNT; index += 1) {
        const terminalId = `terminal-${index}`;
        const container = document.createElement("div");
        Object.defineProperties(container, {
          clientHeight: { value: 400 },
          clientWidth: { value: 800 },
        });
        document.body.append(container);
        const mount = mountTestViewport({
          container,
          terminalId,
          controller,
          isActive: () => activeTerminalIds.has(terminalId),
          onHydrated: () => {
            hydratedTerminalIds.add(terminalId);
            if (hydratedTerminalIds.size === PRODUCTION_TERMINAL_MOUNT_COUNT) finishHydration();
          },
          onInteractionFailure: () => undefined,
        });
        retained.push({ container, mount, terminalId });
        const listener = listeners.get(terminalId);
        if (!listener) throw new Error(`Expected ${terminalId} to subscribe.`);
        sendStaleBuffer(listener, terminalId);
      }
      await Promise.resolve();
      expect(hydratedTerminalIds.size).toBe(0);
      expect(acknowledge).not.toHaveBeenCalled();
      for (const { parsedCallbacks } of bindings) {
        expect(parsedCallbacks).toHaveLength(1);
        for (const parsed of parsedCallbacks) parsed();
      }
      await allHydrated;

      expect(createBinding).toHaveBeenCalledTimes(PRODUCTION_TERMINAL_MOUNT_COUNT);
      expect(listeners.size).toBe(PRODUCTION_TERMINAL_MOUNT_COUNT);
      expect(retained).toHaveLength(PRODUCTION_TERMINAL_MOUNT_COUNT);
      for (const [index, current] of retained.entries()) {
        expect(hydratedTerminalIds.has(current.terminalId)).toBe(true);
        const output = `${current.terminalId} stale log\r\n`.repeat(STALE_BUFFER_LINES);
        expect(bindings[index]?.readOutput()).toBe(output);
        expect(acknowledge).toHaveBeenCalledWith(
          { runnerId: TEST_RUNNER_ID, terminalId: current.terminalId },
          new TextEncoder().encode(output).byteLength,
        );
      }
      for (const index of [0, 31, 32, PRODUCTION_TERMINAL_MOUNT_COUNT - 1]) {
        const current = retained[index];
        if (!current) throw new Error("Expected retained terminal.");
        activeTerminalIds.clear();
        activeTerminalIds.add(current.terminalId);
        const lightweight = bindings[index];
        if (!lightweight) throw new Error("Expected retained binding.");
        const { binding } = lightweight;
        binding.fitAddon.fit.mockClear();
        current.mount.activate(false);
        current.mount.activate(true);
        expect(binding.fitAddon.fit).toHaveBeenCalledTimes(2);
        expect(binding.terminal.refresh).toHaveBeenCalledWith(0, 23);
        expect(binding.terminal.scrollToBottom).toHaveBeenCalledTimes(1);
        expect(binding.terminal.focus).toHaveBeenCalledTimes(1);
        expect(lightweight.readOutput()).toContain(`${current.terminalId} stale log`);
      }
      expect(createBinding).toHaveBeenCalledTimes(PRODUCTION_TERMINAL_MOUNT_COUNT);
      expect(listeners.size).toBe(PRODUCTION_TERMINAL_MOUNT_COUNT);
      expect(releaseEmulator).not.toHaveBeenCalled();
      for (const { binding } of bindings) expect(binding.dispose).not.toHaveBeenCalled();
    } finally {
      for (const { container, mount } of retained) {
        mount.dispose();
        mount.dispose();
        container.remove();
      }
      createBinding.mockRestore();
    }
    expect(listeners.size).toBe(0);
    expect(releaseEmulator).toHaveBeenCalledTimes(PRODUCTION_TERMINAL_MOUNT_COUNT);
    for (const { terminalId } of retained)
      expect(releaseEmulator).toHaveBeenCalledWith({ runnerId: TEST_RUNNER_ID, terminalId });
    for (const { binding } of bindings) expect(binding.dispose).toHaveBeenCalledTimes(1);
  });

  test("renders replay output after activating retained real-xterm mounts", async () => {
    const { controller, listeners } = createController();
    let activeTerminalId: string | null = null;
    const retained: Array<{ container: HTMLDivElement; mount: TerminalViewportMount }> = [];
    try {
      for (const terminalId of ["terminal-first", "terminal-last"]) {
        const container = document.createElement("div");
        Object.defineProperties(container, {
          clientHeight: { value: 400 },
          clientWidth: { value: 800 },
        });
        document.body.append(container);
        let finishHydration: () => void = () => undefined;
        const hydrated = new Promise<void>((resolve) => {
          finishHydration = resolve;
        });
        const mount = mountTestViewport({
          container,
          terminalId,
          controller,
          isActive: () => activeTerminalId === terminalId,
          onHydrated: finishHydration,
          onInteractionFailure: (title, cause) => {
            // Happy DOM has no GPU. The reported standard renderer remains usable.
            if (title !== "Terminal renderer failed") throw cause;
          },
        });
        retained.push({ container, mount });
        expect(container.querySelector(".xterm")).not.toBeNull();
        const listener = listeners.get(terminalId);
        if (!listener) throw new Error(`Expected ${terminalId} to subscribe.`);
        sendStaleBuffer(listener, terminalId);
        await hydrated;
        activeTerminalId = terminalId;
        mount.activate(false);
        await nextFrame();
        expect(container.textContent).toContain(`${terminalId} stale log`);
      }
      expect(listeners.size).toBe(2);
    } finally {
      for (const { container, mount } of retained) {
        mount.dispose();
        container.remove();
      }
    }
    expect(listeners.size).toBe(0);
  });

  test("does not focus a retained terminal after delayed image staging", async () => {
    const { controller } = createController();
    const container = document.createElement("div");
    Object.defineProperties(container, {
      clientHeight: { value: 400 },
      clientWidth: { value: 800 },
    });
    document.body.append(container);
    let active = true;
    let releaseStage: (path: string) => void = () => undefined;
    const stagedPath = new Promise<string>((resolve) => {
      releaseStage = resolve;
    });
    let finishPreparation: () => void = () => undefined;
    const preparationFinished = new Promise<void>((resolve) => {
      finishPreparation = resolve;
    });
    const mount = mountTestViewport({
      container,
      terminalId: "terminal-image-drop",
      controller,
      isActive: () => active,
      stageFile: () => stagedPath,
      preparePathInput: async () => {
        finishPreparation();
        return "/tmp/image.png";
      },
      onInteractionFailure: () => undefined,
    });

    try {
      const drop = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", {
        value: {
          files: [new File([new Uint8Array([1])], "image.png", { type: "image/png" })],
          items: [],
        },
      });
      container.dispatchEvent(drop);
      await Promise.resolve();
      active = false;
      releaseStage("/tmp/image.png");
      await preparationFinished;
      await Promise.resolve();

      expect(container.contains(document.activeElement)).toBe(false);
    } finally {
      mount.dispose();
      container.remove();
    }
  });
});
