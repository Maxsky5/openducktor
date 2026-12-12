import {
  TERMINAL_PROTOCOL_MAX_INPUT_BYTES,
  type AppPlatform,
  type RunnerId,
  type TerminalFailure,
  type TerminalLifecycle,
  type TerminalServerMessage,
} from "@openducktor/contracts";
import {
  createLatestResizeScheduler,
  createLiveTerminalFitScheduler,
  createTerminalInputSequencer,
  createTerminalViewportActivator,
  handleTerminalMetadataFrame,
} from "@openducktor/frontend-core/terminals/terminal-viewport-policy";
import {
  containsTransferredImage,
  createTerminalImagePasteHandler,
  extractTransferredImageFiles,
  pasteDroppedTerminalImages,
} from "./terminal-image-transfer-policy";
import {
  createTerminalKeyEventHandler,
  encodeTerminalTextInput,
} from "@openducktor/frontend-core/terminals/terminal-keyboard-policy";
import type { TerminalTransportController } from "@openducktor/frontend-core/terminals/terminal-transport-controller";
import { createTerminalOptions } from "./terminal-xterm-options";
import { restoreTerminalPrecedingJoinState } from "@openducktor/frontend-core/terminals/terminal-rep-state";
import { createTerminalBinding } from "./shared-terminal-binding";
import { createTerminalOutputSequencer } from "@openducktor/frontend-core/terminals/terminal-output-sequencer";
import {
  captureTerminalSelectionExcerpt,
  type TerminalExcerpt,
  type TerminalSelectionMode,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import type { ExternalUrlOpener } from "@/lib/open-external-url";

export type TerminalViewportMount = {
  activate(focus: boolean): void;
  /**
   * A hidden terminal takes no output after its first screen, so it costs no work while other
   * content shows. When it shows again, it attaches again and catches up from its last ACK.
   */
  setShown(shown: boolean): void;
  /** Reads the offered selection at activation without mutating terminal state. */
  readSelectionOffer(offerToken: number, terminalName: string): TerminalExcerpt | null;
  /** Clears the current terminal selection. */
  clearSelection(): void;
  dispose(): void;
};

type MountTerminalViewportInput = {
  container: HTMLDivElement;
  /** The runner of the terminal. */
  runnerId: RunnerId;
  terminalId: string;
  controller: TerminalTransportController;
  isActive: () => boolean;
  isShown: () => boolean;
  getPlatform: () => AppPlatform | undefined;
  openExternalUrl: ExternalUrlOpener;
  stageFile: (file: File) => Promise<string>;
  preparePathInput: (paths: readonly string[]) => Promise<string>;
  writeClipboard: (text: string) => Promise<void>;
  onAttention: (message: string | null) => void;
  onLifecycle: (lifecycle: TerminalLifecycle, exit: string | null) => void;
  onForgotten: (message: string, failure: TerminalFailure | null) => void;
  onTitleChange: (title: string) => void;
  onHydrated: () => void;
  onImageDragActiveChange: (active: boolean) => void;
  onInteractionFailure: (title: string, cause: unknown) => void;
  onSelectionOfferChange?: (offerToken: number | null) => void;
};

export const mountTerminalViewport = ({
  container,
  runnerId,
  terminalId,
  controller,
  isActive,
  isShown,
  getPlatform,
  openExternalUrl,
  stageFile,
  preparePathInput,
  writeClipboard,
  onAttention,
  onLifecycle,
  onForgotten,
  onTitleChange,
  onHydrated,
  onImageDragActiveChange,
  onInteractionFailure,
  onSelectionOfferChange,
}: MountTerminalViewportInput): TerminalViewportMount => {
  const terminalRef = { runnerId, terminalId };
  let disposed = false;
  let shown = isShown();
  let hydrated = false;
  let detachOutput: (() => void) | null = null;
  let selectionToken = 0;
  let selectionMode: TerminalSelectionMode = "linear";
  let pointerSelectionActive = false;
  let selectionSyncedInPointerGesture = false;
  const reportFailure = (title: string, cause: unknown): void => {
    if (!disposed) onInteractionFailure(title, cause);
  };
  const binding = createTerminalBinding(
    container,
    createTerminalOptions(container, { cursorBlink: true }),
    (cause) => reportFailure("Terminal renderer failed", cause),
    openExternalUrl,
  );
  const { fitAddon, terminal } = binding;
  // An exited terminal keeps its output for reading, but its process can no longer take input.
  let processExited = false;
  let restoringScreen = false;
  let restoreGeneration = 0;
  let inputGate: Promise<void> | null = null;
  let releaseInput: (() => void) | null = null;
  let deferredInputBytes = 0;
  const invalidateSelectionOffer = (): void => {
    selectionToken += 1;
    if (!disposed) onSelectionOfferChange?.(null);
  };
  const syncSelectionOffer = (): void => {
    if (pointerSelectionActive) {
      selectionSyncedInPointerGesture = true;
    }
    selectionToken += 1;
    if (disposed) return;
    if (
      terminal.hasSelection() &&
      terminal.getSelection().length > 0 &&
      terminal.getSelectionPosition() !== undefined
    ) {
      onSelectionOfferChange?.(selectionToken);
      return;
    }
    onSelectionOfferChange?.(null);
  };
  const resetTerminal = (): void => {
    selectionMode = "linear";
    pointerSelectionActive = false;
    selectionSyncedInPointerGesture = false;
    invalidateSelectionOffer();
    binding.resetLinkState();
    terminal.reset();
  };
  const fitViewport = (): void => {
    if (restoringScreen) return;
    const style = getComputedStyle(container);
    const contentWidth =
      container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const contentHeight =
      container.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    // FitAddon clamps a collapsed panel to 2x1, which can erase screen output.
    if (contentWidth <= 0 || contentHeight <= 0) return;
    const proposed = fitAddon.proposeDimensions();
    if (!proposed || proposed.cols <= 2 || proposed.rows <= 1) return;
    fitAddon.fit();
  };
  const activateViewport = createTerminalViewportActivator({
    fit: fitViewport,
    scrollToBottom: () => terminal.scrollToBottom(),
    refresh: (start, end) => terminal.refresh(start, end),
    readRows: () => terminal.rows,
  });
  const fitScheduler = createLiveTerminalFitScheduler({
    fit: fitViewport,
    isActive,
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (frameId) => cancelAnimationFrame(frameId),
  });
  const outputSequencer = createTerminalOutputSequencer({
    write: binding.write,
    onConsumed: (sequenceEnd) => {
      if (disposed) return;
      void controller
        .acknowledge(terminalRef, sequenceEnd)
        .catch((cause) => reportFailure("Terminal output sync failed", cause));
    },
    onHydrated: () => {
      if (disposed) return;
      hydrated = true;
      onHydrated();
      syncAttachment();
    },
  });
  const resizeScheduler = createLatestResizeScheduler((columns, rows) => {
    void controller
      .resize(terminalRef, columns, rows)
      .catch((cause) => reportFailure("Terminal resize failed", cause));
  });
  const enqueueInput = createTerminalInputSequencer({
    isActive: () => !processExited && isActive(),
    writeInput: async (data) => {
      if (inputGate) await inputGate;
      if (disposed) return;
      fitScheduler.flush();
      resizeScheduler.flush();
      await controller.write(terminalRef, data);
    },
    reportFailure: (cause) => reportFailure("Terminal input failed", cause),
  });
  const resizeSubscription = terminal.onResize(({ cols, rows }) => {
    if (restoringScreen) return;
    resizeScheduler.schedule(cols, rows);
  });
  const dataSubscription = terminal.onData((data) => {
    const input = encodeTerminalTextInput(data);
    if (!input) return;
    if (restoringScreen) {
      deferredInputBytes += input.byteLength;
      if (deferredInputBytes > TERMINAL_PROTOCOL_MAX_INPUT_BYTES) {
        deferredInputBytes -= input.byteLength;
        reportFailure(
          "Terminal input failed",
          new Error("Terminal input during screen restore exceeds the 64 KiB limit."),
        );
        return;
      }
    }
    void enqueueInput(() => input);
  });
  const oscClipboardSubscription = terminal.parser.registerOscHandler(52, () => true);
  const selectionSubscription = terminal.onSelectionChange(syncSelectionOffer);
  const ownerWindow = container.ownerDocument?.defaultView ?? null;
  const handleSelectionMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    if (!event.shiftKey || !terminal.hasSelection()) {
      selectionMode = event.detail <= 1 && event.altKey ? "rectangular" : "linear";
    }
    pointerSelectionActive = true;
    selectionSyncedInPointerGesture = false;
    invalidateSelectionOffer();
  };
  // xterm skips onSelectionChange at mouseup when a new drag lands on the exact previous cells.
  // Listening on window bubble phase runs after xterm's document mouseup handler, so we issue a
  // fresh offer token when the gesture ends with a valid selection without a selection event.
  const handleSelectionMouseUp = (): void => {
    if (!pointerSelectionActive) return;
    pointerSelectionActive = false;
    if (!selectionSyncedInPointerGesture) {
      syncSelectionOffer();
    }
  };
  container.addEventListener("mousedown", handleSelectionMouseDown, true);
  ownerWindow?.addEventListener("mouseup", handleSelectionMouseUp);
  terminal.attachCustomKeyEventHandler(
    createTerminalKeyEventHandler({
      getPlatform,
      hasSelection: () => terminal.hasSelection(),
      getSelection: () => terminal.getSelection(),
      writeClipboard,
      enqueueInput,
      reportFailure: (cause) => reportFailure("Clipboard action failed", cause),
    }),
  );

  const handleImagePaste = createTerminalImagePasteHandler({ enqueueInput });
  const handleImageDragEnter = (event: DragEvent): void => {
    if (!containsTransferredImage(event.dataTransfer)) return;
    event.preventDefault();
    onImageDragActiveChange(true);
  };
  const handleImageDragOver = (event: DragEvent): void => {
    if (!containsTransferredImage(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const handleImageDragLeave = (event: DragEvent): void => {
    if (event.relatedTarget instanceof Node && container.contains(event.relatedTarget)) return;
    onImageDragActiveChange(false);
  };
  const handleImageDrop = (event: DragEvent): void => {
    const files = extractTransferredImageFiles(event.dataTransfer);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    onImageDragActiveChange(false);
    void pasteDroppedTerminalImages({
      files,
      stageFile,
      prepareInput: preparePathInput,
      paste: (value) => {
        if (disposed || !isActive()) return;
        terminal.paste(value);
        terminal.focus();
      },
    }).catch((cause) => reportFailure("Image drop failed", cause));
  };
  container.addEventListener("paste", handleImagePaste, true);
  container.addEventListener("dragenter", handleImageDragEnter);
  container.addEventListener("dragover", handleImageDragOver);
  container.addEventListener("dragleave", handleImageDragLeave);
  container.addEventListener("drop", handleImageDrop);

  const handleFrame = (message: TerminalServerMessage, payload: Uint8Array): void => {
    if (message.type === "snapshot") {
      outputSequencer.setSnapshotBoundary(message.snapshotSequenceEnd);
    }
    if (message.type === "screen_restore") {
      const generation = ++restoreGeneration;
      restoringScreen = true;
      if (!inputGate) {
        inputGate = new Promise<void>((resolve) => {
          releaseInput = resolve;
        });
      }
      void outputSequencer
        .restore(
          message.sequenceEnd,
          payload,
          () => {
            resetTerminal();
            terminal.resize(message.columns, message.rows);
          },
          (completed) => {
            if (generation !== restoreGeneration) return;
            restoringScreen = false;
            try {
              if (completed)
                restoreTerminalPrecedingJoinState(terminal, message.precedingJoinState);
              if (isActive()) fitViewport();
              resizeScheduler.flush();
            } finally {
              deferredInputBytes = 0;
              releaseInput?.();
              releaseInput = null;
              inputGate = null;
            }
          },
        )
        .catch((cause) => reportFailure("Terminal output failed", cause));
      return;
    }
    if (
      handleTerminalMetadataFrame(message, {
        onAttention,
        onLifecycle: (lifecycle, exit) => {
          if (lifecycle === "exited" && !processExited) {
            processExited = true;
            terminal.options.disableStdin = true;
            terminal.options.cursorBlink = false;
          }
          onLifecycle(lifecycle, exit);
        },
        onTitle: onTitleChange,
        onForgotten,
        onFailure: onAttention,
      })
    ) {
      return;
    }
    void outputSequencer
      .enqueue(message, payload)
      .catch((cause) => reportFailure("Terminal output failed", cause));
  };
  // A terminal reads its first screen while hidden, so it shows at once. After that, only a
  // shown terminal takes output.
  const syncAttachment = (): void => {
    if (disposed) return;
    const takesOutput = shown || !hydrated;
    if (takesOutput && !detachOutput) {
      detachOutput = controller.subscribe(terminalRef, handleFrame);
      return;
    }
    if (!takesOutput && detachOutput) {
      // The ACK of the parsed output goes out before the detach frame.
      outputSequencer.detach();
      detachOutput();
      detachOutput = null;
    }
  };
  syncAttachment();
  const observer = new ResizeObserver(() => fitScheduler.schedule());
  observer.observe(container);
  if (isActive()) fitViewport();

  return {
    setShown: (nextShown) => {
      shown = nextShown;
      syncAttachment();
    },
    activate: (focus) => {
      binding.resetLinkState();
      activateViewport(focus ? () => terminal.focus() : null);
    },
    readSelectionOffer: (offerToken, terminalName) => {
      if (disposed || !isActive() || offerToken !== selectionToken) return null;
      if (!terminal.hasSelection()) return null;
      const text = terminal.getSelection();
      const position = terminal.getSelectionPosition();
      return captureTerminalSelectionExcerpt({
        terminalName,
        text,
        position,
        mode: selectionMode,
      });
    },
    clearSelection: () => {
      if (disposed) return;
      terminal.clearSelection();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      outputSequencer.dispose();
      releaseInput?.();
      releaseInput = null;
      inputGate = null;
      controller.releaseEmulator(terminalRef);
      detachOutput?.();
      detachOutput = null;
      observer.disconnect();
      fitScheduler.dispose();
      container.removeEventListener("mousedown", handleSelectionMouseDown, true);
      ownerWindow?.removeEventListener("mouseup", handleSelectionMouseUp);
      container.removeEventListener("paste", handleImagePaste, true);
      container.removeEventListener("dragenter", handleImageDragEnter);
      container.removeEventListener("dragover", handleImageDragOver);
      container.removeEventListener("dragleave", handleImageDragLeave);
      container.removeEventListener("drop", handleImageDrop);
      selectionSubscription.dispose();
      oscClipboardSubscription.dispose();
      dataSubscription.dispose();
      resizeSubscription.dispose();
      binding.dispose();
    },
  };
};
