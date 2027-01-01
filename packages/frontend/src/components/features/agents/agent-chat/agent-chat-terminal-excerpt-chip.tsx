import { parseTerminalPreviewLines } from "@openducktor/frontend-core/sessions/messages/terminal-text";
import {
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
  type TerminalExcerpt,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { SquareTerminal, X } from "lucide-react";
import { type ReactElement, useMemo } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { chatChipClassName } from "./agent-chat-chip";
import { TerminalSegment } from "./agent-chat-terminal-segment";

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
  const lines = useMemo(() => parseTerminalPreviewLines(previewText), [previewText]);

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
                    : segments.map((segment, segmentIndex) => (
                        <TerminalSegment key={segmentIndex} segment={segment} />
                      ))}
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
 * A terminal excerpt, with a terminal-styled log preview on hover or focus. With `onRemove`, the
 * chip has a remove button.
 */
export function AgentChatTerminalExcerptChip({
  excerpt,
  className,
  onRemove,
}: {
  excerpt: TerminalExcerpt;
  className?: string;
  onRemove?: () => void;
}): ReactElement {
  const source = formatTerminalExcerptSource(excerpt);

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={onRemove ? undefined : 0}
            aria-label={`Terminal output: ${source}`}
            data-testid="terminal-excerpt-chip"
            className={chatChipClassName(
              "terminal",
              cn(
                "max-w-72 outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                className,
              ),
            )}
          >
            <span className="inline-flex shrink-0 dark:text-emerald-300">
              <SquareTerminal className="size-3.5" aria-hidden="true" />
            </span>
            <span className="min-w-0 truncate">
              {formatTerminalExcerptName(excerpt.terminalName)}
            </span>
            <span className="shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums opacity-75">
              {formatTerminalExcerptRowRange(excerpt.firstRow, excerpt.lastRow)}
            </span>
            {onRemove ? (
              <button
                type="button"
                aria-label={`Remove terminal excerpt from ${source}`}
                className="-mr-1 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-65 transition-opacity hover:bg-emerald-500/20 hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500"
                onClick={onRemove}
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            ) : null}
          </span>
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
