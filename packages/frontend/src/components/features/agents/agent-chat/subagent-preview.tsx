import { SubagentFacts } from "./subagent-run";
import type { AgentModelCatalog } from "@openducktor/core";
import { agentModelName } from "@openducktor/frontend-core/lib/agent-model-presentation";
import { useSubagentModel } from "@openducktor/frontend-core/sessions/readonly-transcript/use-subagent-model";
import { runOutcome } from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import type { RuntimeKind } from "@openducktor/contracts";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  readSubagentError,
  subagentDisplayName,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import { Bot, UserRound } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  SessionFact,
  SessionFactBadge,
  SessionModelFact,
  SessionPreviewDetails,
  SessionPreviewPopover,
  SESSION_CARD_OPEN_DELAY_MS,
  SESSION_CARD_CLOSE_DELAY_MS,
} from "./session-preview-popover";

function previewText(meta: SubagentMeta) {
  if (meta.managed?.run) return runOutcome(meta.managed.run);
  return meta.status === "completed" ? meta.responsePreview : readSubagentError(meta);
}

function SubagentModelFact({
  target,
  runtimeLabel,
  modelCatalog,
}: {
  target: AgentSessionTranscriptTarget;
  runtimeLabel: string;
  modelCatalog: AgentModelCatalog | null;
}): ReactElement {
  const { model, loading, error } = useSubagentModel(target);
  return (
    <SessionModelFact
      runtimeKind={target.runtimeKind}
      runtimeLabel={runtimeLabel}
      modelName={model ? agentModelName(model, modelCatalog) : loading ? "Loading…" : null}
      variant={model?.variant}
      error={error}
    />
  );
}

export function SubagentPreview({
  task,
  meta,
  runtime,
  target,
  modelCatalog,
  status,
  children,
}: {
  task: string;
  meta: SubagentMeta;
  runtime: { kind: RuntimeKind; label: string } | null;
  target: AgentSessionTranscriptTarget | null;
  modelCatalog: AgentModelCatalog | null;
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
  const excerpt = previewText(meta);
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
            <SessionFact label="Type">
              {meta.managed ? "OpenDucktor subagent" : "Native subagent"}
            </SessionFact>
            {!meta.managed && (
              <SessionFact label="Agent">
                <UserRound className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="wrap-anywhere">{subagentDisplayName(meta)}</span>
                {meta.executionMode && (
                  <SessionFactBadge>
                    <span className="capitalize">{meta.executionMode}</span>
                  </SessionFactBadge>
                )}
              </SessionFact>
            )}
            {meta.managed?.run && <SubagentFacts run={meta.managed.run} />}
            {runtime &&
              (meta.managed ? (
                <SessionFact label="Harness">{runtime.label}</SessionFact>
              ) : target?.sessionScope ? (
                <SubagentModelFact
                  target={target}
                  runtimeLabel={runtime.label}
                  modelCatalog={modelCatalog}
                />
              ) : (
                <SessionModelFact runtimeKind={runtime.kind} runtimeLabel={runtime.label} />
              ))}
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
