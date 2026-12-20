import { CheckCheck, ChevronDown, LoaderCircle, Square, TriangleAlert } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { SubagentRun } from "@openducktor/contracts";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import {
  type SubagentModel,
  useRunPresentation,
} from "@openducktor/frontend-core/sessions/session-view/use-run-presentation";
import {
  type SubagentControls,
  useSubagentAction,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-action";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AgentRuntimeIcon } from "../agent-runtime-icon";
import { ModelMention } from "./agent-chat-model-mention";
import { SessionFactBadge } from "./session-preview-popover";

export function SubagentHeading({
  title,
  status,
  children,
}: {
  title: string;
  status: ReactNode;
  children: ReactNode;
}) {
  return (
    <header className="space-y-1.5 border-b border-border px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="min-w-0 flex-1 basis-36 text-sm leading-5 font-semibold text-pretty wrap-anywhere">
          {title}
        </h3>
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          {status}
        </span>
      </div>
      {children}
    </header>
  );
}

export function RunText({
  label,
  children,
  error = false,
}: {
  label: ReactNode;
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
        {label}
      </div>
      <p
        className={cn(
          "text-[13px] leading-5 wrap-anywhere whitespace-pre-wrap select-text",
          error && "text-destructive",
        )}
      >
        {children}
      </p>
    </div>
  );
}

type Presentation = ReturnType<typeof useRunPresentation>;

function RunPrompt({ prompt, original }: Pick<Presentation, "prompt" | "original">) {
  const [raw, setRaw] = useState(false);
  return (
    <RunText
      label={
        <>
          Prompt
          {original && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="-my-1 -mr-1.5 text-xs"
              onClick={() => setRaw(!raw)}
            >
              {raw ? "Show formatted" : "Show original"}
            </Button>
          )}
        </>
      }
    >
      {raw && original
        ? original
        : prompt.map((part) =>
            part.kind === "text" ? (
              part.text
            ) : (
              <ModelMention
                key={part.start}
                compact
                target={part.target}
                display={{ label: part.label, unavailable: false }}
              />
            ),
          )}
    </RunText>
  );
}

export function RunModel({ model }: { model: SubagentModel }) {
  return (
    <>
      <span
        className="inline-flex min-w-0 items-center gap-1.5 font-medium"
        title={model.description}
      >
        <span role="img" aria-label={model.runtimeLabel} aria-description={model.description}>
          <AgentRuntimeIcon runtimeKind={model.runtimeKind} className="size-4" />
        </span>
        <span className="wrap-anywhere">{model.label}</span>
      </span>
      {model.effort && <SessionFactBadge>{model.effort}</SessionFactBadge>}
      {model.speed && <SessionFactBadge>{model.speed}</SessionFactBadge>}
    </>
  );
}

export function SubagentRunDetails({
  run,
  status,
  modelScope,
  prompt,
  preview = false,
}: {
  run: SubagentRun;
  status: ReactNode;
  modelScope: SessionMentionScope | null;
  prompt?: string | undefined;
  preview?: boolean;
}) {
  const details = useRunPresentation(modelScope, run, prompt);
  const { model, sections, delivery } = details;
  return (
    <>
      <SubagentHeading title={run.title} status={status}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
          <RunModel model={model} />
        </div>
      </SubagentHeading>
      <div className="space-y-3 px-4 py-3 empty:hidden">
        {sections.map((section) => (
          <RunText key={section.label} label={section.label} error={!!section.error}>
            {section.text}
          </RunText>
        ))}
        {details.prompt.length > 0 ? (
          <RunPrompt prompt={details.prompt} original={details.original} />
        ) : (
          !preview && <p className="text-xs text-muted-foreground">Prompt history unavailable</p>
        )}
      </div>
      {(preview || delivery) && (
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {preview && <span>OpenDucktor subagent</span>}
          {delivery && (
            <span
              className={cn(
                "inline-flex items-center gap-1.5",
                run.delivery === "failed" && "text-destructive",
                run.delivery === "unknown" && "text-warning-muted",
              )}
            >
              {run.delivery === "delivered" && <CheckCheck className="size-3.5" aria-hidden />}
              {delivery}
            </span>
          )}
        </footer>
      )}
    </>
  );
}

export function SubagentAction({ controls }: { controls: SubagentControls }) {
  const { run } = controls;
  const action = useSubagentAction(controls);
  const warningId = useId();
  if (!action) return null;
  if (action.inlineStop) {
    return (
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="mr-1.5 size-7 border border-border text-destructive hover:bg-destructive/10 hover:text-destructive"
        aria-label={`Stop subagent · ${run.title}`}
        title="Stop subagent"
        disabled={action.pending}
        onClick={action.submit}
      >
        {action.pending ? (
          <LoaderCircle aria-hidden className="size-3 animate-spin" />
        ) : (
          <Square className="size-3 fill-current" aria-hidden />
        )}
      </Button>
    );
  }
  return (
    <div className="col-span-full flex flex-wrap items-center justify-end gap-x-3 gap-y-1 border-t border-border px-3 py-1.5 text-xs">
      {action.review && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-mx-1.5 -my-1 h-7 flex-1 basis-full justify-start text-xs text-warning-muted"
          aria-expanded={action.expanded}
          aria-label={`${action.review} · ${run.title}`}
          onClick={action.toggle}
        >
          <TriangleAlert aria-hidden className="size-3.5" />
          {action.review}
          <ChevronDown
            aria-hidden
            className={cn("ml-auto size-3.5", action.expanded && "rotate-180")}
          />
        </Button>
      )}
      {action.expanded && (
        <>
          {action.issue && (
            <p className="w-full wrap-anywhere whitespace-pre-line text-muted-foreground">
              {action.issue}
            </p>
          )}
          {action.error && (
            <p role="alert" className="w-full wrap-anywhere whitespace-pre-line text-destructive">
              {action.error}
            </p>
          )}
          {action.warning && (
            <p id={warningId} className="min-w-32 flex-1 text-warning-muted">
              {action.warning}
            </p>
          )}
          {action.label && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-label={`${action.label} · ${run.title}`}
              aria-describedby={action.warning ? warningId : undefined}
              disabled={action.pending}
              onClick={action.submit}
            >
              {action.pending ? "Please wait…" : action.label}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
