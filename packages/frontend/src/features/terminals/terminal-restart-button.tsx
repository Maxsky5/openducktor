import {
  ShortcutScope,
  ShortcutText,
  ShortcutButton,
} from "@/features/shortcuts/shortcut-controls";

import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import type {
  RunnerId,
  TerminalRestartRequest,
  TerminalRestartResponse,
  TerminalSummary,
} from "@openducktor/contracts";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { Loader2, RotateCw } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DismissButton } from "./terminal-notice";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { terminalActivityOwnerKey } from "@openducktor/frontend-core/terminals/terminal-activity-store";
import {
  findTerminalActivity,
  restartTerminalCommand,
} from "@openducktor/frontend-core/terminals/terminal-command-restart";
import type { TerminalTransportController } from "@openducktor/frontend-core/terminals/terminal-transport-controller";

export function TerminalRestartButton({
  runnerId,
  summary,
  controller,
  onRestart,
  isVisible = true,
}: {
  isVisible?: boolean;
  /** The runner that runs the terminal. */
  runnerId: RunnerId;
  summary: TerminalSummary;
  controller: Pick<TerminalTransportController, "readActivity" | "subscribeActivity">;
  onRestart: (request: TerminalRestartRequest) => Promise<TerminalRestartResponse>;
}) {
  const ownerKey = terminalActivityOwnerKey(summary.context);
  const read = useCallback(() => controller.readActivity(ownerKey), [controller, ownerKey]);
  const state = useSyncExternalStore(controller.subscribeActivity, read, read);
  const activity = findTerminalActivity(state, summary.terminalId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A restart result that arrives after the view hides belongs to the hidden view.
  const restartGenerationRef = useRef(0);
  // The notice stays mounted with its kept view, so a switch closes it and drops its result.
  useOnSessionViewHide(() => {
    restartGenerationRef.current += 1;
    setError(null);
  });
  const [lastCommand, setLastCommand] = useState(activity?.command);
  const restartDisabled = pending || !activity?.restartable || state.status !== "ready";

  if (activity?.command !== lastCommand) {
    setLastCommand(activity?.command);
    setError(null);
  }

  const restart = async () => {
    if (!activity?.restartable || pending) return;
    const generation = restartGenerationRef.current;
    setPending(true);
    setError(null);
    try {
      await restartTerminalCommand(runnerId, activity, read, onRestart);
    } catch (cause) {
      if (restartGenerationRef.current === generation) {
        setError(errorMessage(cause));
      }
    } finally {
      setPending(false);
    }
  };

  const root = useRef<HTMLSpanElement>(null);
  const shortcutOwner = useLocalShortcuts(
    root,
    [
      {
        id: "terminal-restart" as const,
        run: () => {
          void restart();
        },
        disabledReason: restartDisabled ? "The command cannot restart now." : null,
      },
    ],
    "[data-panel-owner]",
  );
  if (!activity?.restartable && !pending && error === null) return null;
  const label = pending ? "Restarting command…" : "Restart command";
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <Popover
        open={isVisible && error !== null}
        onOpenChange={(open) => {
          if (!open) setError(null);
        }}
      >
        <PopoverAnchor asChild>
          <span
            ref={root}
            hidden={!isVisible}
            className={isVisible ? "ml-auto inline-flex shrink-0" : "hidden"}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <ShortcutButton
                  shortcutId="terminal-restart"
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label={label}
                  aria-busy={pending}
                  disabled={restartDisabled}
                  onClick={() => void restart()}
                >
                  {pending ? (
                    <Loader2
                      className="size-3.5 animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : (
                    <RotateCw className="size-3.5" aria-hidden="true" />
                  )}
                </ShortcutButton>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <ShortcutText id="terminal-restart" available={!restartDisabled}>
                  {label}
                </ShortcutText>
              </TooltipContent>
            </Tooltip>
          </span>
        </PopoverAnchor>
        <PopoverContent
          side="bottom"
          align="end"
          className="flex w-72 items-start gap-2 p-3"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <p role="alert" className="min-w-0 flex-1 text-xs text-destructive">
            {error}
          </p>
          <DismissButton
            label="Dismiss restart error"
            className="-mt-1 -mr-1"
            onClick={() => setError(null)}
          />
        </PopoverContent>
      </Popover>
    </ShortcutScope>
  );
}
