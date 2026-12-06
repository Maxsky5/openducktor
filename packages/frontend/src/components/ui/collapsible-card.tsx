import { ChevronDown } from "lucide-react";
import { Activity, type ReactElement, type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible";

type CollapsibleCardProps = {
  title: string;
  icon: ReactElement;
  /** Short text beside the title, such as a count or a date. */
  summary?: string | null;
  /** Small marks after the summary, such as a badge. */
  marks?: ReactNode;
  /** Opens the card the first time it is true, until the user toggles the card. */
  defaultExpanded?: boolean;
  /** Controls at the end of the header. A click on them does not toggle the card. */
  headerAction?: ReactNode;
  children: ReactNode;
};

/**
 * A card section with a header that expands and collapses it.
 * The trigger covers the full header. Header actions stay above it.
 * A closed card keeps its content state in a hidden `Activity`, which pauses its effects.
 */
export function CollapsibleCard({
  title,
  icon,
  summary = null,
  marks,
  defaultExpanded = false,
  headerAction,
  children,
}: CollapsibleCardProps): ReactElement {
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  // A default can open the card later, such as when data arrives, but never closes it.
  const [openedByDefault, setOpenedByDefault] = useState(defaultExpanded);
  if (defaultExpanded && !openedByDefault) setOpenedByDefault(true);
  const isExpanded = expandedOverride ?? openedByDefault;

  return (
    <Collapsible
      open={isExpanded}
      onOpenChange={setExpandedOverride}
      className="group/card rounded-xl border border-border/90 bg-card shadow-sm"
    >
      <div className="relative flex min-h-10 items-center gap-2 rounded-xl px-3 py-1.5 transition-colors hover:bg-muted/60 group-data-[state=open]/card:rounded-b-none">
        <h3 className="min-w-0 flex-1">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex w-full min-w-0 items-center gap-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground outline-none after:absolute after:inset-0 after:rounded-xl group-data-[state=open]/card:after:rounded-b-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
            >
              {icon}
              <span className="truncate">{title}</span>
              {summary ? (
                <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium normal-case tracking-normal text-foreground dark:border-violet-800/(--chip-edge) dark:bg-violet-500/(--chip-fill) dark:text-violet-200">
                  {summary}
                </span>
              ) : null}
              {marks}
            </button>
          </CollapsibleTrigger>
        </h3>
        {headerAction ? (
          <div className="relative flex shrink-0 items-center gap-1">{headerAction}</div>
        ) : null}
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]/card:rotate-180"
        />
      </div>

      <CollapsibleContent forceMount className="px-3 pb-3 data-[state=closed]:hidden">
        <Activity mode={isExpanded ? "visible" : "hidden"}>{children}</Activity>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The one-line empty state of a card section. */
export function CollapsibleCardEmpty({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <p
      className={cn(
        "rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground",
        className,
      )}
    >
      {children}
    </p>
  );
}
