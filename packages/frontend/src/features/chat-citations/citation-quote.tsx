import { ChevronDown } from "lucide-react";
import { type ReactElement, useId, useLayoutEffect, useState } from "react";
import { MarkdownRenderer } from "@/components/ui/markdown-renderer";
import { cn } from "@/lib/utils";

/** The line height of quote text, so a folded quote ends on a whole line. */
const LINE_HEIGHT_PX = 20;

/**
 * The Markdown of a cited passage in muted text, with a bar at its start edge. A long quote folds
 * on a whole line with a fade until the user expands it.
 */
export function CitationQuote({
  markdown,
  foldedLines,
  className,
}: {
  markdown: string;
  /** The number of quote lines that a folded quote shows. */
  foldedLines: number;
  className?: string;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  const quoteId = useId();
  const foldedHeight = foldedLines * LINE_HEIGHT_PX;
  // The content keeps its full height, so its size changes when images or math load. The observer
  // reports the first size before the frame paints, so the quote never shows unfolded first.
  useLayoutEffect(() => {
    if (!content) return;
    const observer = new ResizeObserver(() =>
      setOverflows(content.scrollHeight > foldedHeight + LINE_HEIGHT_PX / 2),
    );
    observer.observe(content);
    return () => observer.disconnect();
  }, [content, foldedHeight]);
  const folded = overflows && !expanded;
  return (
    <div className={cn("relative min-w-0 pl-3", className)}>
      <span
        aria-hidden="true"
        className="absolute inset-y-0.5 left-0 w-0.5 rounded-full bg-[var(--citation-accent)]"
      />
      <div
        id={quoteId}
        className={cn(
          "citation-quote",
          folded &&
            "overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-28px),transparent_calc(100%-2px))]",
        )}
        style={folded ? { maxHeight: foldedHeight } : undefined}
      >
        <div ref={setContent}>
          <MarkdownRenderer
            markdown={markdown}
            variant="compact"
            className="text-[13px] leading-5 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
          />
        </div>
      </div>
      {overflows ? (
        <button
          type="button"
          className="inline-flex h-6 items-center gap-1 rounded-sm text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={expanded}
          aria-controls={quoteId}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : "Show all"}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
              expanded && "rotate-180",
            )}
          />
        </button>
      ) : null}
    </div>
  );
}
