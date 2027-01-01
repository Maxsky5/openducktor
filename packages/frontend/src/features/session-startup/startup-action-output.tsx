import { useTerminalLinks } from "@/lib/content-runner";
import "@xterm/xterm/css/xterm.css";
import type { TerminalRef } from "@openducktor/contracts";
import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStartupTerminalOutput } from "@openducktor/frontend-core/terminals/use-startup-terminal-output";
import { createTerminalOutputSequencer } from "@openducktor/frontend-core/terminals/terminal-output-sequencer";
import { restoreTerminalPrecedingJoinState } from "@openducktor/frontend-core/terminals/terminal-rep-state";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useShellPlatform } from "@/lib/shell-platform";
import { useOpenExternalUrl } from "@/lib/open-external-url";
import {
  createTerminalBinding,
  type TerminalBinding,
} from "@/features/terminals/shared-terminal-binding";
import { createTerminalOptions } from "@/features/terminals/terminal-xterm-options";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { StartupPresentation } from "./startup-presentation";

export function StartupActionOutput({
  terminal: { runnerId, terminalId },
  presentation,
}: {
  terminal: TerminalRef;
  presentation: StartupPresentation;
}): ReactElement {
  const { controller, transportError } = useStartupTerminalOutput(useShellPlatform().terminals);
  const links = useTerminalLinks(runnerId);
  const openExternalUrl = useOpenExternalUrl();
  const container = useRef<HTMLDivElement>(null);
  const bindingRef = useRef<TerminalBinding | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [textOutput, setTextOutput] = useState<string | null>(
    () => presentation.terminalText.get(terminalId) ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const readingText = textOutput !== null;
  useLayoutEffect(() => {
    if (textRef.current)
      textRef.current.scrollTop = presentation.terminalTextScroll.get(terminalId) ?? 0;
  }, [presentation, terminalId, readingText]);

  useEffect(() => {
    if (!container.current || !controller) return;
    const element = container.current;
    const ref = { runnerId, terminalId };
    let disposed = false;
    const report = (cause: unknown) => {
      if (!disposed) setError(errorMessage(cause));
    };
    let binding: TerminalBinding;
    try {
      binding = createTerminalBinding(
        element,
        createTerminalOptions(element, {
          disableStdin: true,
          cursorBlink: false,
          scrollOnUserInput: false,
        }),
        report,
        openExternalUrl,
        links,
      );
    } catch (cause) {
      report(cause);
      return;
    }
    bindingRef.current = binding;
    const { terminal } = binding;
    if (terminal.textarea) terminal.textarea.tabIndex = -1;
    let hydrated = false;
    const rememberPosition = () => {
      if (!hydrated) return;
      const buffer = terminal.buffer.active;
      presentation.terminalScroll.set(terminalId, buffer.viewportY);
      presentation.terminalFollowBottom.set(terminalId, buffer.viewportY === buffer.baseY);
    };
    const scrollSubscription = terminal.onScroll(rememberPosition);
    const sequencer = createTerminalOutputSequencer({
      write: binding.write,
      onConsumed: (sequenceEnd) => {
        if (!disposed) void controller.acknowledge(ref, sequenceEnd).catch(report);
      },
      onHydrated: () => {
        if (!disposed && element.clientWidth > 0 && element.clientHeight > 0) {
          binding.fitAddon.fit();
        }
        const position = presentation.terminalScroll.get(terminalId);
        if (presentation.terminalFollowBottom.get(terminalId)) terminal.scrollToBottom();
        else if (position !== undefined) terminal.scrollToLine(position);
        hydrated = true;
        rememberPosition();
      },
    });
    // Ignore OSC clipboard writes. Copy remains available through the browser's selection.
    const clipboard = terminal.parser.registerOscHandler(52, () => true);
    const unsubscribe = controller.subscribe(ref, (message, payload) => {
      if (message.type === "snapshot") sequencer.setSnapshotBoundary(message.snapshotSequenceEnd);
      if (message.type === "screen_restore") {
        void sequencer
          .restore(
            message.sequenceEnd,
            payload,
            () => {
              terminal.reset();
              terminal.resize(message.columns, message.rows);
            },
            (complete) => {
              if (complete) restoreTerminalPrecedingJoinState(terminal, message.precedingJoinState);
            },
          )
          .catch(report);
      } else if (message.type === "protocol_error") {
        setError(message.failure.message);
      } else if (message.type === "terminal_forgotten") {
        setError("This terminal's output is no longer available.");
      } else if (message.type === "output") {
        void sequencer.enqueue(message, payload).catch(report);
      } else if (message.type === "output_overflow") {
        setError(
          "Command output exceeded its retention limit. Open the action terminal to inspect the retained output.",
        );
      }
    });
    binding.fitAddon.fit();
    let fitFrame: number | null = null;
    const resizeObserver = new ResizeObserver(() => {
      if (disposed || fitFrame !== null) return;
      fitFrame = requestAnimationFrame(() => {
        fitFrame = null;
        if (!disposed && element.clientWidth > 0 && element.clientHeight > 0) {
          binding.fitAddon.fit();
        }
      });
    });
    resizeObserver.observe(element);
    return () => {
      disposed = true;
      if (fitFrame !== null) cancelAnimationFrame(fitFrame);
      resizeObserver.disconnect();
      rememberPosition();
      sequencer.dispose();
      unsubscribe();
      controller.releaseEmulator(ref);
      clipboard.dispose();
      scrollSubscription.dispose();
      binding.dispose();
      bindingRef.current = null;
    };
  }, [links, controller, openExternalUrl, presentation, runnerId, terminalId]);

  return (
    <div className="flex min-w-0 max-w-full flex-col overflow-hidden rounded-md border border-border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-muted/50 px-2.5 py-1">
        <span className="text-[11px] font-medium text-muted-foreground">
          {readingText ? "Text snapshot" : "Terminal output"}
        </span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            disabled={!controller}
            onClick={() => {
              const buffer = bindingRef.current?.terminal.buffer.active;
              if (!buffer) return;
              const text = Array.from(
                { length: buffer.length },
                (_, index) => buffer.getLine(index)?.translateToString(true) ?? "",
              ).join("\n");
              presentation.terminalText.set(terminalId, text);
              setTextOutput(text);
            }}
          >
            {textOutput === null ? "Read output as text" : "Update text output"}
          </Button>
          {textOutput !== null ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => {
                presentation.terminalText.delete(terminalId);
                setTextOutput(null);
              }}
            >
              Show terminal output
            </Button>
          ) : null}
        </div>
      </div>
      <div
        ref={container}
        aria-hidden="true"
        className={cn(
          "h-48 w-full min-w-0 overflow-hidden bg-[var(--terminal-panel)] p-2",
          textOutput !== null && "hidden",
        )}
      />
      {textOutput !== null ? (
        <Textarea
          ref={textRef}
          readOnly
          value={textOutput}
          aria-label="Command output text snapshot"
          aria-live="off"
          className="h-48 w-full min-w-0 resize-none rounded-none border-0 bg-background font-mono text-[11px] focus-visible:ring-0"
          onScroll={(event) => {
            presentation.terminalTextScroll.set(terminalId, event.currentTarget.scrollTop);
          }}
        />
      ) : null}
      {transportError || error ? (
        <p
          role="status"
          className="border-t border-border/80 bg-destructive/5 px-2.5 py-1.5 break-words text-xs text-destructive"
        >
          {transportError ?? error}
        </p>
      ) : null}
    </div>
  );
}
