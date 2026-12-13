import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  readSubagentError,
  subagentDisplayName,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import {
  SessionFact,
  SessionPreviewPopover,
  SESSION_CARD_OPEN_DELAY_MS,
  SESSION_CARD_CLOSE_DELAY_MS,
} from "./session-preview-popover";

export function SubagentPreview({
  task,
  meta,
  runtimeLabel,
  status,
  children,
}: {
  task: string;
  meta: SubagentMeta;
  runtimeLabel: string | undefined;
  status: string;
  children: ReactNode;
}): ReactElement {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  const dismiss = () => {
    cancel();
    setAnchor(null);
  };
  const showSoon = (element: HTMLElement) => {
    cancel();
    if (!anchor) timer.current = setTimeout(() => setAnchor(element), SESSION_CARD_OPEN_DELAY_MS);
  };
  const closeSoon = () => {
    cancel();
    if (anchor) timer.current = setTimeout(dismiss, SESSION_CARD_CLOSE_DELAY_MS);
  };
  const error = readSubagentError(meta);
  return (
    <>
      <div
        className="w-full rounded-lg border border-muted-foreground/25 bg-chat-surface"
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") showSoon(event.currentTarget);
        }}
        onPointerLeave={closeSoon}
        onFocus={(event) => {
          if (event.target.matches(":focus-visible")) showSoon(event.currentTarget);
        }}
        onBlur={dismiss}
        onClickCapture={dismiss}
        onKeyDown={(event) => {
          if (event.key === "Escape") dismiss();
        }}
      >
        {children}
      </div>
      {anchor && (
        <SessionPreviewPopover
          anchor={anchor}
          label="Subagent details"
          dismiss={dismiss}
          keepOpen={cancel}
          closeSoon={closeSoon}
        >
          <header className="px-3.5 py-3">
            <p className="line-clamp-3 break-words text-sm font-semibold text-foreground">{task}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{status}</p>
          </header>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5 border-t border-border px-3.5 py-3 text-xs">
            <SessionFact label="Agent">
              <span className="break-all">{subagentDisplayName(meta)}</span>
            </SessionFact>
            {meta.executionMode && (
              <SessionFact label="Mode">
                <span className="capitalize">{meta.executionMode}</span>
              </SessionFact>
            )}
            {runtimeLabel && (
              <SessionFact label="Runtime">
                <span className="break-words">{runtimeLabel}</span>
              </SessionFact>
            )}
          </dl>
          {error && (
            <p className="max-h-40 overflow-auto border-t border-border px-3.5 py-3 text-xs whitespace-pre-wrap break-words text-destructive select-text">
              {error}
            </p>
          )}
        </SessionPreviewPopover>
      )}
    </>
  );
}
