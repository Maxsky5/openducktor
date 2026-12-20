import type { RunnerId } from "@openducktor/contracts";
import type { ToolImageSource } from "@openducktor/frontend-core/sessions/messages/tool-images";
import { ChevronDown, ImageIcon, type LucideIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { cn } from "@/lib/utils";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { AgentChatImageStripFrame } from "./agent-chat-image-strip";
import { ToolMessageTiming, type ToolMessageActivity } from "./agent-chat-tool-message-timing";
import { FullToolPartDetails } from "./agent-chat-tool-part-details";
import { readToolCallError } from "@openducktor/frontend-core/sessions/messages/tool-call-error";
import { compactText } from "@openducktor/frontend-core/sessions/messages/tool-text-utils";
import { getToolDuration } from "@openducktor/frontend-core/sessions/messages/tool-duration";
import {
  getToolLifecyclePhase,
  isToolMessageActive,
  isToolMessageFailure,
} from "@openducktor/frontend-core/sessions/messages/tool-lifecycle";

/** A detail of an action tool call. A section with no text does not show. */
export type ActionToolSection = { label: string; text: string; tone?: "error" };

type ChevronState = "none" | "open" | "closed";

const resolveChevronState = (hasSections: boolean, detailsOpen: boolean): ChevronState => {
  if (!hasSections) return "none";
  return detailsOpen ? "open" : "closed";
};

/** A section that the card shows, and whether it is open at first. */
type ShownActionToolSection = ActionToolSection & { open: boolean };

/** The screenshots of an action card, resolved once for both the summary pill and inline strip. */
type ActionToolScreenshotsConfig = {
  readonly images: readonly ToolImageSource[];
  readonly runnerId: RunnerId | null;
  readonly stripLabel: string;
  readonly dialogTitle: string;
  readonly missingRunnerError?: string | undefined;
};

type ActionToolScreenshotsSummary = {
  count: number;
  onOpen?: (() => void) | undefined;
  error?: string | null | undefined;
};

type ActionToolCardProps = {
  meta: ToolMeta;
  messageTimestamp: string;
  timeLabel: string;
  icon: LucideIcon;
  /** The kind of action, such as `Browser`. */
  label: string;
  title: string;
  screenshots: ActionToolScreenshotsConfig;
  /** The details of the call. Compact history can cut them, so the card reads the full call. */
  sections: (meta: ToolMeta) => readonly ActionToolSection[];
};

/**
 * One tool call that acts on a screen, such as Computer Use or a browser action: a card with the
 * action, its screenshots, the error message of a failed call, and its details.
 */
export const ActionToolCard = ({
  meta,
  messageTimestamp,
  timeLabel,
  icon,
  label,
  title,
  screenshots,
  sections,
}: ActionToolCardProps): ReactElement => {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const isFailed = isToolMessageFailure(meta);
  // The message of a failed call shows under the row, so its Error box stays closed. Other error
  // text, such as the reason of a cancelled call, shows at once.
  const error = readToolCallError(meta);
  const showSections = (shown: ToolMeta): readonly ShownActionToolSection[] =>
    sections(shown).flatMap((section) =>
      section.text.length > 0
        ? [{ ...section, open: error === null && section.tone === "error" }]
        : [],
    );
  const shownSections = showSections(meta);
  const canExpand = shownSections.length > 0 || meta.detailsOmitted?.input === true;

  return (
    <AgentChatImageStripFrame
      images={screenshots.images}
      runnerId={screenshots.runnerId}
      label={screenshots.stripLabel}
      dialogTitle={screenshots.dialogTitle}
      missingRunnerError={screenshots.missingRunnerError}
    >
      {({ count, readyCount, allFailedError, openGallery, strip }) => {
        const screenshotSummary: ActionToolScreenshotsSummary = {
          count,
          onOpen: readyCount > 0 ? openGallery : undefined,
          error: allFailedError,
        };
        const summary = (
          <ActionToolSummary
            meta={meta}
            messageTimestamp={messageTimestamp}
            timeLabel={timeLabel}
            icon={icon}
            label={label}
            title={title}
            isFailed={isFailed}
            screenshots={screenshotSummary}
            chevron={resolveChevronState(canExpand, detailsOpen)}
          />
        );

        return (
          <div
            className={cn(
              "my-2 min-w-0 rounded-lg border px-3 py-2 shadow-sm",
              isFailed
                ? "border-destructive-border bg-destructive-surface"
                : "border-border bg-card",
            )}
          >
            {canExpand ? (
              <details
                className="group"
                onToggle={(event) => {
                  if (event.target === event.currentTarget) {
                    setDetailsOpen(event.currentTarget.open);
                  }
                }}
              >
                <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  {summary}
                </summary>
                {detailsOpen ? (
                  <div className="mt-2 space-y-2">
                    {meta.detailsOmitted ? (
                      <FullToolPartDetails meta={meta}>
                        {(full) => <ActionToolDetails sections={showSections(full)} />}
                      </FullToolPartDetails>
                    ) : (
                      <ActionToolDetails sections={shownSections} />
                    )}
                  </div>
                ) : null}
              </details>
            ) : (
              summary
            )}
            {error ? (
              // The Error box holds all of a long error, so the line shows its start.
              <p className="mt-1 break-words text-xs font-medium text-destructive-surface-foreground">
                {compactText(error.message, 220)}
              </p>
            ) : null}
            {strip}
            {allFailedError ? (
              <p role="alert" className="mt-1 text-xs text-destructive">
                Screenshot could not be loaded: {allFailedError}
              </p>
            ) : null}
          </div>
        );
      }}
    </AgentChatImageStripFrame>
  );
};

const ActionToolDetails = ({
  sections,
}: {
  sections: readonly ShownActionToolSection[];
}): ReactElement => (
  <>
    {sections.map((section) => (
      <ActionToolDetail key={section.label} section={section} />
    ))}
  </>
);

/** The row of a card: the action, its Screenshot button, its timing, and the details cue. */
const ActionToolSummary = ({
  meta,
  messageTimestamp,
  timeLabel,
  icon: Icon,
  label,
  title,
  isFailed,
  screenshots,
  chevron,
}: Pick<
  ActionToolCardProps,
  "meta" | "messageTimestamp" | "timeLabel" | "icon" | "label" | "title"
> & {
  screenshots: ActionToolScreenshotsSummary;
  isFailed: boolean;
  chevron: ChevronState;
}): ReactElement => (
  // The texts share one baseline, so the small label sits on the line of the title.
  <div className="flex min-w-0 items-baseline gap-2">
    <Icon
      aria-hidden="true"
      className={cn(
        "size-4 shrink-0 self-center",
        isFailed ? "text-destructive-accent" : "text-muted-foreground",
      )}
    />
    <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
      {label}
    </span>
    <p
      className={cn(
        "min-w-0 truncate text-sm font-medium",
        isFailed ? "text-destructive-surface-foreground" : "text-foreground",
      )}
    >
      {title}
    </p>
    {screenshots.count > 0 && !screenshots.error ? (
      <button
        type="button"
        disabled={!screenshots.onOpen}
        className="inline-flex shrink-0 items-center gap-1 self-center rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-60"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          screenshots.onOpen?.();
        }}
      >
        <ImageIcon aria-hidden="true" className="size-3" />
        {screenshots.count > 1 ? `Screenshots (${screenshots.count})` : "Screenshot"}
      </button>
    ) : null}
    <ToolMessageTiming
      activity={toolActivity(meta)}
      durationMs={getToolDuration(meta, messageTimestamp)}
      timeLabel={timeLabel}
      className="text-muted-foreground"
    />
    {chevron === "none" ? null : (
      <ChevronDown
        aria-hidden="true"
        className={cn(
          "size-3.5 shrink-0 self-center text-muted-foreground transition-transform motion-reduce:transition-none",
          chevron === "open" && "rotate-180",
        )}
      />
    )}
  </div>
);

/** What the tool does now: it prepares its input, it runs, or it has ended. */
const toolActivity = (meta: ToolMeta): ToolMessageActivity => {
  if (!isToolMessageActive(meta)) return null;
  return getToolLifecyclePhase(meta) === "executing" ? "running" : "preparing";
};

const SECTION_APPEARANCE = {
  default: {
    frameClassName: "border-border bg-muted/50",
    textClassName: "text-foreground",
  },
  error: {
    frameClassName: "border-destructive-border bg-destructive-surface",
    textClassName: "text-destructive-surface-foreground",
  },
} as const;

/** A detail that the user opens, such as a long page snapshot. */
const ActionToolDetail = ({ section }: { section: ShownActionToolSection }): ReactElement => {
  const { frameClassName, textClassName } = SECTION_APPEARANCE[section.tone ?? "default"];
  return (
    <details className={cn("rounded border", frameClassName)} open={section.open}>
      <summary className={cn("cursor-pointer px-2 py-1 text-xs font-medium", textClassName)}>
        {section.label}
      </summary>
      <pre
        className={cn("overflow-x-auto whitespace-pre-wrap px-2 pb-2 text-[11px]", textClassName)}
      >
        {section.text}
      </pre>
    </details>
  );
};
