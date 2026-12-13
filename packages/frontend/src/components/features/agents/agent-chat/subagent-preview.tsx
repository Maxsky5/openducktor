import type { RuntimeKind } from "@openducktor/contracts";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  readSubagentError,
  subagentDisplayName,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import { Bot, UserRound } from "lucide-react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { cn } from "@/lib/utils";
import {
  SessionFact,
  SessionFactBadge,
  SessionPreviewDetails,
  SessionPreviewPopover,
  SESSION_CARD_OPEN_DELAY_MS,
  SESSION_CARD_CLOSE_DELAY_MS,
} from "./session-preview-popover";

export function SubagentPreview({
  task,
  meta,
  runtime,
  status,
  children,
}: {
  task: string;
  meta: SubagentMeta;
  runtime: { kind: RuntimeKind; label: string } | null;
  status: ReactNode;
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
  const excerpt = meta.status === "completed" ? meta.responsePreview : readSubagentError(meta);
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
        onBlur={anchor ? undefined : cancel}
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
          <SessionPreviewDetails
            kind="subagent"
            icon={<Bot className="size-4" aria-hidden="true" />}
            title={task}
            subtitle={status}
          >
            <SessionFact label="Agent">
              <UserRound className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="wrap-anywhere">{subagentDisplayName(meta)}</span>
              {meta.executionMode && (
                <SessionFactBadge>
                  <span className="capitalize">{meta.executionMode}</span>
                </SessionFactBadge>
              )}
            </SessionFact>
            {runtime && (
              <SessionFact label="Runtime">
                <AgentRuntimeIcon runtimeKind={runtime.kind} className="size-3.5" />
                <span className="wrap-anywhere">{runtime.label}</span>
              </SessionFact>
            )}
          </SessionPreviewDetails>
          {excerpt && (
            <footer
              className={cn(
                "max-h-40 overflow-auto border-t border-border bg-muted/30 px-3.5 py-2.5 text-xs leading-5 whitespace-pre-wrap break-words select-text",
                meta.status === "error" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {excerpt}
            </footer>
          )}
        </SessionPreviewPopover>
      )}
    </>
  );
}
