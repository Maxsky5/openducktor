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
import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { Badge } from "@/components/ui/badge";
import { badgeVariants } from "@/components/ui/badge-variants";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export const AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME = cn(
  badgeVariants({ variant: "secondary" }),
  "inline-flex h-6 max-w-72 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-100 px-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200",
);

export const AGENT_CHAT_TERMINAL_EXCERPT_CHIP_ICON_CLASS_NAME = "inline-flex shrink-0";
export const AGENT_CHAT_TERMINAL_EXCERPT_CHIP_NAME_CLASS_NAME = "min-w-0 truncate";
export const AGENT_CHAT_TERMINAL_EXCERPT_CHIP_RANGE_CLASS_NAME =
  "shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums opacity-75";
export const AGENT_CHAT_TERMINAL_EXCERPT_CHIP_REMOVE_CLASS_NAME =
  "-mr-1 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-65 transition-opacity hover:bg-emerald-500/20 hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500";

export const getAgentChatTerminalExcerptIconMarkup = (className = "size-3.5"): string => {
  const classes = ["lucide", "lucide-square-terminal", className].filter(Boolean).join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${classes}" aria-hidden="true"><path d="m7 11 2-2-2-2"></path><path d="M11 13h4"></path><rect width="18" height="18" x="3" y="3" rx="2" ry="2"></rect></svg>`;
};

export const getAgentChatTerminalExcerptCloseIconMarkup = (className = "size-3"): string => {
  const classes = ["lucide", "lucide-x", className].filter(Boolean).join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${classes}" aria-hidden="true"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg>`;
};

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

export function TerminalExcerptLogPreview({ excerpt }: { excerpt: TerminalExcerpt }): ReactElement {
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

export type ComposerTerminalExcerptTooltipState = {
  segmentId: string;
  excerpt: TerminalExcerpt;
  left: number;
  top: number;
  side: "top" | "bottom";
};

const COMPOSER_TERMINAL_EXCERPT_PREVIEW_WIDTH = 544;
const COMPOSER_TERMINAL_EXCERPT_EDGE_PADDING = 12;

/** Clamps the floating terminal-log preview inside the viewport so it never clips off-screen. */
export const computeComposerTerminalExcerptTooltipPosition = (
  chipBounds: DOMRect,
  viewportWidth: number,
): Pick<ComposerTerminalExcerptTooltipState, "left" | "top" | "side"> => {
  const previewWidth = Math.min(
    COMPOSER_TERMINAL_EXCERPT_PREVIEW_WIDTH,
    Math.max(240, viewportWidth - COMPOSER_TERMINAL_EXCERPT_EDGE_PADDING * 2),
  );
  const maxLeft = Math.max(
    COMPOSER_TERMINAL_EXCERPT_EDGE_PADDING,
    viewportWidth - previewWidth - COMPOSER_TERMINAL_EXCERPT_EDGE_PADDING,
  );
  const left = Math.max(COMPOSER_TERMINAL_EXCERPT_EDGE_PADDING, Math.min(chipBounds.left, maxLeft));
  const side: "top" | "bottom" = chipBounds.top >= 220 ? "top" : "bottom";
  const top = side === "top" ? chipBounds.top - 8 : chipBounds.bottom + 8;
  return { left, top, side };
};

const COMPOSER_TERMINAL_EXCERPT_HOVER_CLOSE_MS = 120;

const readTerminalExcerptChipElement = (target: EventTarget | null): HTMLElement | null => {
  if (!(target instanceof Element)) return null;
  const chip = target.closest("[data-terminal-excerpt-segment-id]");
  return chip instanceof HTMLElement ? chip : null;
};

/** Hoverable portal preview state for inline terminal excerpt chips inside the composer editor. */
export function useComposerTerminalExcerptHover(draft: AgentChatComposerDraft) {
  const [tooltip, setTooltip] = useState<ComposerTerminalExcerptTooltipState | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);

  const cancelPendingClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const clearTooltip = useCallback(() => {
    cancelPendingClose();
    setTooltip(null);
  }, [cancelPendingClose]);

  const scheduleClose = useCallback(() => {
    cancelPendingClose();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setTooltip(null);
    }, COMPOSER_TERMINAL_EXCERPT_HOVER_CLOSE_MS);
  }, [cancelPendingClose]);

  const activeTooltip = useMemo(() => {
    if (!tooltip) return null;
    const stillPresent = draft.segments.some(
      (segment) => segment.kind === "terminal_excerpt" && segment.id === tooltip.segmentId,
    );
    return stillPresent ? tooltip : null;
  }, [draft.segments, tooltip]);

  useEffect(() => cancelPendingClose, [cancelPendingClose]);

  useEffect(() => {
    if (!activeTooltip) return;
    const handleResize = (): void => clearTooltip();
    const handleScroll = (event: Event): void => {
      if (event.target instanceof Node && previewRef.current?.contains(event.target)) return;
      clearTooltip();
    };
    window.addEventListener("resize", handleResize);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [activeTooltip, clearTooltip]);

  const handleChipMouseOver = useCallback(
    (target: EventTarget | null): void => {
      const chip = readTerminalExcerptChipElement(target);
      const segmentId = chip?.dataset.terminalExcerptSegmentId;
      if (!chip || !segmentId) return;
      const segment = draft.segments.find(
        (entry) => entry.kind === "terminal_excerpt" && entry.id === segmentId,
      );
      if (segment?.kind !== "terminal_excerpt") return;
      cancelPendingClose();
      const position = computeComposerTerminalExcerptTooltipPosition(
        chip.getBoundingClientRect(),
        window.innerWidth,
      );
      setTooltip((current) => {
        if (
          current?.segmentId === segmentId &&
          current.left === position.left &&
          current.top === position.top &&
          current.side === position.side
        ) {
          return current;
        }
        return { segmentId, excerpt: segment.excerpt, ...position };
      });
    },
    [cancelPendingClose, draft.segments],
  );

  const handleChipMouseOut = useCallback(
    (target: EventTarget | null, relatedTarget: EventTarget | null): void => {
      const currentChip = readTerminalExcerptChipElement(target);
      if (!currentChip) return;
      if (readTerminalExcerptChipElement(relatedTarget) === currentChip) return;
      if (relatedTarget instanceof Node && previewRef.current?.contains(relatedTarget)) return;
      scheduleClose();
    },
    [scheduleClose],
  );

  return {
    tooltip: activeTooltip,
    previewRef,
    clearTooltip,
    handleChipMouseOver,
    handleChipMouseOut,
    handlePreviewMouseEnter: cancelPendingClose,
    handlePreviewMouseLeave: scheduleClose,
  };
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
