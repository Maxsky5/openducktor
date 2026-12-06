import { X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { FEEDBACK_KIND_ICONS, type FeedbackKind } from "./feedback-kind";

const FEEDBACK_KIND_NAMES = {
  passage: "Comment",
  diff: "Diff comment",
  page: "Page annotation",
} satisfies Record<FeedbackKind, string>;

/**
 * One feedback item as a compact chip: a dot for its kind, its target, and the start of its text.
 * A click opens `children`, the details of the item, in a popover. `onRemove` adds a cross.
 */
export function FeedbackChip({
  kind,
  target,
  text,
  onRemove,
  children,
}: {
  kind: FeedbackKind;
  target: string;
  /** The comment, or the quote of an item without a comment. */
  text: string;
  onRemove?: (() => void) | null;
  children: ReactNode;
}): ReactElement {
  const label = `${FEEDBACK_KIND_NAMES[kind]} on ${target}`;
  const { icon: Icon, className: iconClassName } = FEEDBACK_KIND_ICONS[kind];
  return (
    <Popover>
      <span
        className="inline-flex h-7 min-w-0 max-w-80 shrink items-center rounded-lg border border-border bg-card text-xs transition-colors hover:bg-muted has-[[data-state=open]]:bg-muted dark:bg-foreground/[0.04] dark:hover:bg-foreground/[0.08] dark:has-[[data-state=open]]:bg-foreground/[0.08]"
        data-testid="feedback-chip"
        data-feedback-kind={kind}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`${label}: ${text}`}
            className={cn(
              "flex h-full min-w-0 items-center gap-1.5 rounded-lg pl-2 outline-none focus-visible:ring-2 focus-visible:ring-ring",
              onRemove ? "pr-0.5" : "pr-2.5",
            )}
          >
            <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", iconClassName)} />
            <span className="max-w-[65%] shrink-0 truncate font-medium text-muted-foreground">
              {target}
            </span>
            <span className="min-w-0 truncate text-foreground">{text}</span>
          </button>
        </PopoverTrigger>
        {onRemove ? (
          <button
            type="button"
            title="Remove"
            aria-label={`Remove the ${label.toLowerCase()}`}
            className="mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onRemove}
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        ) : null}
      </span>
      <PopoverContent align="start" side="top" className="w-96 max-w-[calc(100vw-2rem)] p-0">
        {children}
      </PopoverContent>
    </Popover>
  );
}
