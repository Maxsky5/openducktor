import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import type { TerminalExcerpt } from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { badgeVariants } from "@/components/ui/badge-variants";
import { cn } from "@/lib/utils";

export const AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME = cn(
  badgeVariants({ variant: "secondary" }),
  "inline-flex h-6 max-w-72 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-100 px-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-800/(--chip-edge) dark:bg-emerald-500/(--chip-fill) dark:text-emerald-200",
);

export const AGENT_CHAT_TERMINAL_EXCERPT_CHIP_ICON_CLASS_NAME =
  "inline-flex shrink-0 dark:text-emerald-300";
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

export type ComposerTerminalExcerptTooltipState = {
  segmentId: string;
  excerpt: TerminalExcerpt;
  left: number;
  top: number;
  side: "top" | "bottom";
};

const COMPOSER_TERMINAL_EXCERPT_PREVIEW_WIDTH = 544;
const COMPOSER_TERMINAL_EXCERPT_EDGE_PADDING = 12;
const COMPOSER_TERMINAL_EXCERPT_HOVER_CLOSE_MS = 120;

const computeComposerTerminalExcerptTooltipPosition = (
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
  useOnSessionViewHide(clearTooltip);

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
