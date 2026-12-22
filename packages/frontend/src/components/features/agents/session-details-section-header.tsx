import { ChevronDown } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { cn } from "@/lib/utils";

export function SessionDetailsSectionHeader({
  title,
  summary,
  noticeLabel,
  expanded,
  onToggleExpanded,
  action,
}: {
  title: string;
  summary: string | number | null;
  noticeLabel?: string | null;
  expanded: boolean;
  onToggleExpanded: () => void;
  action?: ReactElement | undefined;
}): ReactElement {
  return (
    <div className={cn("flex items-center justify-between gap-2 px-1.5", expanded && "pb-1")}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggleExpanded}
        className="group flex h-7 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors hover:bg-accent/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/80 transition-transform duration-150 ease-out group-hover:text-foreground",
            !expanded && "-rotate-90",
          )}
          aria-hidden="true"
        />
        <span className="text-[11px] font-semibold uppercase leading-none tracking-[0.05em] text-muted-foreground/90 group-hover:text-foreground">
          {title}
        </span>
        {summary !== null ? (
          <span className="font-mono text-[11px] font-medium leading-none tabular-nums text-muted-foreground/75">
            {summary}
          </span>
        ) : null}
        {noticeLabel && !expanded ? (
          <span
            className="size-1.5 shrink-0 rounded-full bg-warning-accent"
            aria-label={noticeLabel}
          />
        ) : null}
      </button>
      {action}
    </div>
  );
}

/** A text button at the end of a section header, such as "Manage". */
export function SessionDetailsHeaderAction(
  props: Omit<ComponentProps<"button">, "className" | "type">,
): ReactElement {
  return (
    <button
      {...props}
      type="button"
      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium leading-none text-muted-foreground transition-colors hover:bg-accent/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
    />
  );
}
