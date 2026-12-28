import {
  RunModel,
  RunText,
  SubagentAction,
  SubagentHeading,
  SubagentRunDetails,
} from "./subagent-run";
import { ModelMentionScopeContext } from "./agent-chat-model-mention-context";
import type { AgentModelCatalog } from "@openducktor/core";
import { subagentControls } from "@openducktor/frontend-core/sessions/session-view/use-subagent-action";
import { useNativeModelPresentation } from "@openducktor/frontend-core/sessions/session-view/use-run-presentation";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import type { RuntimeKind } from "@openducktor/contracts";
import { type ReactElement, type ReactNode, use, useEffect, useRef, useState } from "react";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  readSubagentError,
  subagentDisplayName,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AgentRuntimeIcon } from "../agent-runtime-icon";
import {
  SessionFactBadge,
  SessionPreviewPopover,
  SESSION_CARD_OPEN_DELAY_MS,
  SESSION_CARD_CLOSE_DELAY_MS,
} from "./session-preview-popover";

type Runtime = { kind: RuntimeKind; label: string };

function RuntimeIcon({ runtime }: { runtime: Runtime }) {
  return (
    <span role="img" aria-label={runtime.label} title={runtime.label}>
      <AgentRuntimeIcon runtimeKind={runtime.kind} className="size-4" />
    </span>
  );
}

function NativeModel({
  target,
  modelCatalog,
  runtime,
}: {
  target: AgentSessionTranscriptTarget;
  modelCatalog: AgentModelCatalog | null;
  runtime: Runtime;
}): ReactElement {
  const { model, loading, error } = useNativeModelPresentation(target, modelCatalog);
  if (model) return <RunModel model={model} />;
  return (
    <>
      <RuntimeIcon runtime={runtime} />
      {error ? (
        <span className="text-destructive" title={error}>
          Could not load model
        </span>
      ) : (
        loading && "Loading…"
      )}
    </>
  );
}

type DetailsProps = {
  task: string;
  meta: SubagentMeta;
  runtime: Runtime | null;
  target: AgentSessionTranscriptTarget | null;
  modelCatalog: AgentModelCatalog | null;
  status: ReactNode;
};

function PreviewDetails({ task, meta, target, runtime, modelCatalog, status }: DetailsProps) {
  const modelScope = use(ModelMentionScopeContext);
  if (meta.managed?.run)
    return (
      <SubagentRunDetails run={meta.managed.run} status={status} modelScope={modelScope} preview />
    );
  const agent = subagentDisplayName(meta);
  const excerpt = meta.status === "completed" ? meta.responsePreview : readSubagentError(meta);
  return (
    <>
      <SubagentHeading title={task} status={status}>
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          {runtime &&
            (!meta.managed && target?.sessionScope ? (
              <NativeModel runtime={runtime} target={target} modelCatalog={modelCatalog} />
            ) : (
              <RuntimeIcon runtime={runtime} />
            ))}
          {!meta.managed && (
            <>
              {task !== agent && <span className="wrap-anywhere">{agent}</span>}
              {meta.executionMode && (
                <SessionFactBadge>
                  <span className="capitalize">{meta.executionMode}</span>
                </SessionFactBadge>
              )}
            </>
          )}
        </div>
      </SubagentHeading>
      <div className="space-y-3 px-4 py-3 empty:hidden">
        {excerpt && (
          <RunText
            label={meta.status === "error" ? "Error" : "Result"}
            error={meta.status === "error"}
          >
            {excerpt}
          </RunText>
        )}
        {!meta.managed && meta.prompt && meta.prompt !== task && (
          <RunText label="Prompt">{meta.prompt}</RunText>
        )}
      </div>
      <footer className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
        {meta.managed ? "OpenDucktor subagent" : "Native subagent"}
      </footer>
    </>
  );
}

export function SubagentPreview({
  descriptionId,
  openSession,
  children,
  ...details
}: DetailsProps & {
  descriptionId: string;
  openSession: (() => void) | null;
  children: ReactNode;
}): ReactElement {
  const card = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  const dismiss = () => {
    cancel();
    setAnchor(null);
  };
  useOnSessionViewHide(dismiss);
  const showSoon = () => {
    cancel();
    if (!anchor)
      timer.current = setTimeout(() => setAnchor(card.current), SESSION_CARD_OPEN_DELAY_MS);
  };
  const closeSoon = () => {
    cancel();
    if (anchor) timer.current = setTimeout(dismiss, SESSION_CARD_CLOSE_DELAY_MS);
  };

  const managed = details.meta.managed;
  const controls = subagentControls(managed?.controls, managed?.run, true);
  return (
    <>
      <div
        ref={card}
        className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center rounded-lg border border-muted-foreground/25 bg-chat-surface"
      >
        <Button
          type="button"
          variant="ghost"
          className="group h-auto min-h-9 w-full min-w-0 gap-1.5 rounded-[inherit] px-2.5 py-1.5 text-left whitespace-normal hover:bg-foreground/4"
          aria-label={openSession ? "View subagent session" : "Show subagent details"}
          aria-expanded={openSession ? undefined : !!anchor}
          aria-describedby={descriptionId}
          onPointerEnter={(event) => {
            if (event.pointerType !== "touch") showSoon();
          }}
          onPointerLeave={closeSoon}
          onFocus={(event) => {
            if (event.target.matches(":focus-visible")) showSoon();
          }}
          onBlur={anchor ? undefined : cancel}
          onClick={(event) => {
            event.stopPropagation();
            dismiss();
            if (openSession) openSession();
            else if (!anchor) setAnchor(card.current);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") dismiss();
          }}
        >
          {children}
          {openSession && (
            <ChevronRight
              className="size-3.5 text-muted-foreground group-hover:text-foreground"
              aria-hidden
            />
          )}
        </Button>
        {controls && <SubagentAction controls={controls} />}
      </div>
      {anchor && (
        <SessionPreviewPopover
          anchor={anchor}
          label="Subagent details"
          dismiss={dismiss}
          keepOpen={cancel}
          closeSoon={closeSoon}
          className="w-[25rem]"
        >
          <PreviewDetails {...details} />
        </SessionPreviewPopover>
      )}
    </>
  );
}
