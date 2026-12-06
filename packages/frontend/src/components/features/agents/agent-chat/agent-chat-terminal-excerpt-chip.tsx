import {
  isPlainUnifiedDiff,
  parseTerminalLines,
  readDiffLineTone,
  type TerminalTextSegment,
  terminalColorValue,
} from "@openducktor/frontend-core/sessions/messages/terminal-text";
import {
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
  type TerminalExcerpt,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { SquareTerminal } from "lucide-react";
import { type CSSProperties, type ReactElement, type ReactNode, useMemo } from "react";
import { createPortal } from "react-dom";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_NAME_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_RANGE_CLASS_NAME,
  type ComposerTerminalExcerptTooltipState,
} from "./agent-chat-terminal-excerpt-chip-markup";

const segmentStyle = (segment: TerminalTextSegment): CSSProperties | undefined => {
  if (!segment.fg && !segment.bg) return undefined;
  return {
    color: segment.fg ? terminalColorValue(segment.fg) : undefined,
    backgroundColor: segment.bg ? terminalColorValue(segment.bg) : undefined,
  };
};

const isPlainSegment = (segment: TerminalTextSegment): boolean =>
  !segment.fg &&
  !segment.bg &&
  !segment.bold &&
  !segment.dim &&
  !segment.italic &&
  !segment.underline &&
  !segment.strikethrough;

const renderTerminalSegment = (segment: TerminalTextSegment, key: number): ReactNode =>
  isPlainSegment(segment) ? (
    segment.text
  ) : (
    <span
      key={key}
      style={segmentStyle(segment)}
      className={cn(
        segment.bold && "font-semibold",
        segment.dim && "opacity-60",
        segment.italic && "italic",
        segment.underline && "underline",
        segment.strikethrough && "line-through",
      )}
    >
      {segment.text}
    </span>
  );

/**
 * Strips one trailing line break that xterm appends to full-line selections so the line gutter
 * matches `firstRow..lastRow` without adding an extra empty line beyond `lastRow`.
 */
const previewTextForLines = (excerpt: TerminalExcerpt): string => {
  const expectedLineCount = excerpt.lastRow - excerpt.firstRow + 1;
  const raw = excerpt.text.replace(/\r\n/g, "\n");
  if (!raw.endsWith("\n")) return raw;
  const withoutTrailingBreak = raw.slice(0, -1);
  return withoutTrailingBreak.split("\n").length === expectedLineCount ? withoutTrailingBreak : raw;
};

function TerminalExcerptLogPreview({ excerpt }: { excerpt: TerminalExcerpt }): ReactElement {
  const name = formatTerminalExcerptName(excerpt.terminalName);
  const range = formatTerminalExcerptRowRange(excerpt.firstRow, excerpt.lastRow);
  const isWhitespaceOnly = excerpt.text.trim().length === 0;
  const previewText = useMemo(() => previewTextForLines(excerpt), [excerpt]);
  const lines = useMemo(() => {
    const isDiff = isPlainUnifiedDiff(previewText);
    return parseTerminalLines(previewText).map((segments) => {
      if (!isDiff) return segments;
      const lineText = segments.map((segment) => segment.text).join("");
      const tone = readDiffLineTone(lineText);
      if (!tone) return segments;
      return segments.map((segment) => ({
        ...segment,
        fg: { kind: "tone" as const, tone, bright: false },
      }));
    });
  }, [previewText]);

  return (
    <div data-testid="terminal-excerpt-log-preview" className="flex flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--terminal-border)] bg-white/[0.03] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-1.5">
          <SquareTerminal className="size-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
          <span className="truncate font-medium text-[var(--terminal-foreground)]">{name}</span>
          {isWhitespaceOnly ? (
            <span className="shrink-0 italic text-[var(--terminal-muted)]">(whitespace only)</span>
          ) : null}
        </div>
        <span className="shrink-0 whitespace-nowrap font-mono text-[10.5px] tabular-nums text-[var(--terminal-muted)]">
          {range}
        </span>
      </div>
      <div
        role="region"
        aria-label={`Terminal logs from ${name} (${range})`}
        className="max-h-72 overflow-auto overscroll-contain py-2 font-mono text-[11.5px] leading-[1.45] text-[color-mix(in_oklch,var(--terminal-foreground)_90%,transparent)] [scrollbar-color:var(--terminal-border)_transparent] [scrollbar-width:thin]"
      >
        <div className="min-w-max">
          {lines.map((segments, index) => {
            const rowNumber = excerpt.firstRow + index;
            return (
              <div key={rowNumber} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-3">
                <span
                  aria-hidden="true"
                  className="min-w-[2ch] select-none text-right text-[10.5px] tabular-nums text-[var(--terminal-muted)]/60"
                >
                  {rowNumber}
                </span>
                <span className="whitespace-pre">
                  {segments.length === 0
                    ? "\u200b"
                    : segments.map((segment, segmentIndex) =>
                        renderTerminalSegment(segment, segmentIndex),
                      )}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Inline terminal excerpt chip rendered inside sent user messages, with a terminal-styled log
 * preview on hover or focus.
 */
export function AgentChatTerminalExcerptChip({
  excerpt,
  className,
}: {
  excerpt: TerminalExcerpt;
  className?: string;
}): ReactElement {
  const name = formatTerminalExcerptName(excerpt.terminalName);
  const range = formatTerminalExcerptRowRange(excerpt.firstRow, excerpt.lastRow);
  const source = formatTerminalExcerptSource(excerpt);

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge
            variant="secondary"
            tabIndex={0}
            aria-label={`Terminal output: ${source}`}
            data-testid="terminal-excerpt-chip"
            className={cn(
              AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME,
              "outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              className,
            )}
          >
            <span className={AGENT_CHAT_TERMINAL_EXCERPT_CHIP_ICON_CLASS_NAME}>
              <SquareTerminal className="size-3.5" aria-hidden="true" />
            </span>
            <span className={AGENT_CHAT_TERMINAL_EXCERPT_CHIP_NAME_CLASS_NAME}>{name}</span>
            <span className={AGENT_CHAT_TERMINAL_EXCERPT_CHIP_RANGE_CLASS_NAME}>{range}</span>
          </Badge>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="w-[min(34rem,calc(100vw-2rem))] max-w-none overflow-hidden rounded-lg border border-[var(--terminal-border)] bg-[var(--terminal-panel)] p-0 text-[var(--terminal-foreground)] shadow-xl"
          arrowClassName="bg-[var(--terminal-panel)] fill-[var(--terminal-panel)]"
        >
          <TerminalExcerptLogPreview excerpt={excerpt} />
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Hoverable portal preview for inline terminal excerpt chips inside the contenteditable composer. */
export function ComposerTerminalExcerptPortalTooltip({
  tooltip,
  previewRef,
  onMouseEnter,
  onMouseLeave,
}: {
  tooltip: ComposerTerminalExcerptTooltipState;
  previewRef: React.RefObject<HTMLDivElement | null>;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}): ReactElement {
  return createPortal(
    <div
      ref={previewRef}
      data-page-occluder=""
      role="tooltip"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={cn(
        "fixed z-50 w-[min(34rem,calc(100vw-1.5rem))] overflow-hidden rounded-lg border border-[var(--terminal-border)] bg-[var(--terminal-panel)] text-[var(--terminal-foreground)] shadow-xl",
        tooltip.side === "top" && "-translate-y-full",
      )}
      style={{
        left: `${tooltip.left}px`,
        top: `${tooltip.top}px`,
      }}
    >
      <TerminalExcerptLogPreview excerpt={tooltip.excerpt} />
    </div>,
    document.body,
  );
}
