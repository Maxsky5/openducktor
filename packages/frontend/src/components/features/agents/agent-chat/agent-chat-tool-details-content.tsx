import type { RunnerId } from "@openducktor/contracts";
import { formatRawJsonLikeText } from "@openducktor/frontend-core/sessions/messages/message-formatting";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  formatToolInput,
  readToolDetailAvailability,
  readToolDetailsError,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-tool-presentation";
import { getToolDuration } from "@openducktor/frontend-core/sessions/messages/tool-duration";
import { extractToolCallImages } from "@openducktor/frontend-core/sessions/messages/tool-images";
import { getToolLifecyclePhase } from "@openducktor/frontend-core/sessions/messages/tool-lifecycle";
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
import { ChevronRight, TriangleAlert } from "lucide-react";
import { Fragment, type ReactElement, type ReactNode, useMemo } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { AgentChatImageStrip } from "./agent-chat-image-strip";
import { AgentChatMarkdownRenderer } from "./agent-chat-markdown-renderer";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { cn } from "@/lib/utils";
import { AgentToolResultContentView } from "./agent-tool-result-content";
import { ToolStatusLabel } from "./agent-chat-tool-status";

export type ToolDetailsTiming = { messageTimestamp: string; timeLabel: string };

/**
 * The call that the details show: the icon of its kind, its name, its status and run facts, and
 * the reason that the agent gave for it. Details that are not a panel tab also get a close control.
 */
export const DetailsHeading = ({
  icon,
  title,
  titleClassName,
  meta,
  messageTimestamp,
  timeLabel,
  exitCode = null,
  description = null,
  closeAction,
}: {
  icon: ReactNode;
  title: string;
  titleClassName?: string;
  meta: ToolMeta;
  exitCode?: number | null;
  description?: string | null;
  closeAction?: ReactNode;
} & ToolDetailsTiming): ReactElement => (
  <header className="shrink-0 space-y-2.5">
    <div className="flex items-start gap-3">
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60 text-muted-foreground [&_svg]:size-4"
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <h2 className={cn("truncate text-[13px] leading-5 font-semibold", titleClassName)}>
          {title}
        </h2>
        <DetailsStatusLine
          meta={meta}
          messageTimestamp={messageTimestamp}
          timeLabel={timeLabel}
          exitCode={exitCode}
        />
      </div>
      {closeAction ? <div className="-mt-0.5 -mr-1.5 shrink-0">{closeAction}</div> : null}
    </div>
    {description ? <p className="text-xs leading-5 text-muted-foreground">{description}</p> : null}
  </header>
);

/**
 * The status of a call and its run facts, such as `Failed · exit 2 · 1.2s · 09:28:50 PM`. Each
 * fact shows only when the runtime gave it.
 */
const DetailsStatusLine = ({
  meta,
  messageTimestamp,
  timeLabel,
  exitCode,
}: {
  meta: ToolMeta;
  exitCode: number | null;
} & ToolDetailsTiming): ReactElement => {
  const phase = getToolLifecyclePhase(meta);
  const durationMs = getToolDuration(meta, messageTimestamp);
  const failedExit = exitCode !== null && exitCode !== 0 ? `exit ${exitCode}` : null;
  const facts = [
    failedExit,
    durationMs === null ? null : formatAgentDuration(durationMs),
    timeLabel || null,
  ].filter((fact) => fact !== null);
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4">
      <ToolStatusLabel phase={phase} />
      {facts.map((fact) => (
        <Fragment key={fact}>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <span
            className={cn(
              "tabular-nums",
              fact === failedExit ? "font-mono text-destructive-muted" : "text-muted-foreground",
            )}
          >
            {fact}
          </span>
        </Fragment>
      ))}
    </p>
  );
};

/** A part of the details: its label, its facts and actions, then its content. */
export const DetailsSection = ({
  label,
  facts,
  actions,
  className,
  children,
}: {
  label: string;
  facts?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}): ReactElement => (
  <section aria-label={label} className={cn("flex shrink-0 flex-col gap-1.5", className)}>
    <div className="flex h-7 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="text-xs font-medium">{label}</h3>
        {facts}
      </div>
      {actions}
    </div>
    {children}
  </section>
);

/** The input and the output of a call, each in a block that the reader can copy. */
const ToolCallInputOutput = ({
  meta,
  workingDirectory,
}: {
  meta: ToolMeta;
  workingDirectory: string | null;
}): ReactElement => {
  const { hasInput, hasOutput } = readToolDetailAvailability(meta);
  const input = useMemo(
    () => (meta.input && hasInput ? formatToolInput(meta.input, workingDirectory) : ""),
    [meta.input, hasInput, workingDirectory],
  );
  return (
    <>
      {input ? (
        <DetailsBlock label="Input" copyText={input} kind="input">
          <pre className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{input}</pre>
        </DetailsBlock>
      ) : null}
      {hasOutput ? (
        <DetailsBlock
          label="Output"
          copyText={meta.resultContent?.length ? "" : (meta.output ?? "")}
          kind="output"
        >
          <AgentToolResultContentView content={meta.resultContent} output={meta.output} />
        </DetailsBlock>
      ) : null}
    </>
  );
};

/** The raw input and output of the call, closed at first, for a reader who needs the exact data. */
export const RawCallData = ({
  meta,
  workingDirectory,
}: {
  meta: ToolMeta;
  workingDirectory: string | null;
}): ReactNode => {
  const { hasInput, hasOutput } = readToolDetailAvailability(meta);
  if (!hasInput && !hasOutput) return null;
  return (
    <Collapsible className="group/raw space-y-2">
      <CollapsibleTrigger className="-ml-1 flex h-7 items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 transition-transform group-data-[state=open]/raw:rotate-90"
        />
        Raw input and output
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4">
        <ToolCallInputOutput meta={meta} workingDirectory={workingDirectory} />
      </CollapsibleContent>
    </Collapsible>
  );
};

/** The input, output, and error of a tool call that is not a shell command. */
export const ToolCallDetails = ({
  meta,
  title,
  icon,
  note = null,
  runnerId = null,
  workingDirectory,
  closeAction,
  messageTimestamp,
  timeLabel,
}: {
  meta: ToolMeta;
  /** The name of the tool, as the transcript shows it. */
  title: string;
  /** The icon of the tool, as the transcript shows it. */
  icon: ReactNode;
  /** The Markdown note of a workflow event, which shows before its input. */
  note?: string | null;
  /** Runner that owns local image reads for this call. */
  runnerId?: RunnerId | null | undefined;
  workingDirectory: string | null;
  /** The close control of details that are not a panel tab. */
  closeAction?: ReactNode;
} & ToolDetailsTiming): ReactElement => {
  const { hasInput, hasOutput } = readToolDetailAvailability(meta);
  const error = readToolDetailsError(meta);
  const previewImages = useMemo(
    () => extractToolCallImages(meta, workingDirectory),
    [meta, workingDirectory],
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pt-4 pb-5">
        <DetailsHeading
          icon={icon}
          title={title}
          meta={meta}
          messageTimestamp={messageTimestamp}
          timeLabel={timeLabel}
          closeAction={closeAction}
        />
        {error ? <DetailsError error={error} /> : null}
        {previewImages.length > 0 ? (
          <DetailsSection label="Preview">
            <AgentChatImageStrip
              images={previewImages}
              runnerId={runnerId}
              label="Tool image preview"
              dialogTitle={title}
              className="mt-0"
            />
          </DetailsSection>
        ) : null}
        {note ? (
          <DetailsSection label="Note">
            <AgentChatMarkdownRenderer markdown={note} variant="compact" />
          </DetailsSection>
        ) : null}
        <ToolCallInputOutput meta={meta} workingDirectory={workingDirectory} />
        {hasInput || hasOutput || error || note || previewImages.length > 0 ? null : (
          <p className="text-xs leading-5 text-muted-foreground">
            The tool call has no input or output.
          </p>
        )}
      </div>
    </div>
  );
};

/** The error of a failed call, which the reader can copy. */
export const DetailsError = ({ error }: { error: string }): ReactElement => (
  <section
    aria-label="Error"
    className="flex gap-2.5 rounded-lg border border-destructive-border bg-destructive-surface py-2.5 pr-1.5 pl-3 text-destructive-surface-foreground"
  >
    <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
    <pre className="m-0 min-w-0 flex-1 font-mono text-[11.5px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
      {formatRawJsonLikeText(error)}
    </pre>
    <DetailsCopyButton text={error} what="error" className="-my-1" />
  </section>
);

/**
 * The input or the output of a call, under its label. The input shows in a filled block and the
 * output in an outlined block, as in the details of a shell command.
 */
const DetailsBlock = ({
  label,
  copyText,
  kind,
  children,
}: {
  label: string;
  copyText: string;
  kind: "input" | "output";
  children: ReactNode;
}): ReactElement => (
  <DetailsSection
    label={label}
    actions={
      copyText ? (
        <DetailsCopyButton text={copyText} what={label.toLowerCase()} className="-mr-1.5" />
      ) : null
    }
  >
    <div
      className={cn(
        "max-h-[60vh] min-w-0 overflow-auto rounded-lg px-3 py-2.5 font-mono text-[12px] leading-5 text-foreground",
        kind === "input" ? "bg-muted" : "border border-border",
      )}
    >
      {children}
    </div>
  </DetailsSection>
);

export const DetailsCopyButton = ({
  text,
  what,
  className,
}: {
  text: string;
  what: string;
  className?: string;
}): ReactElement => {
  const { copied, copyToClipboard } = useCopyToClipboard({ successMessage: `Copied the ${what}` });
  return (
    <CopyIconButton
      copied={copied}
      ariaLabel={`Copy ${what}`}
      tooltipLabel={copied ? "Copied" : `Copy ${what}`}
      onClick={() => void copyToClipboard(text)}
      className={cn("size-7 shrink-0 border-transparent bg-transparent shadow-none", className)}
    />
  );
};
