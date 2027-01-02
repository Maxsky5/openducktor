import { ROLES_TEXT } from "@openducktor/frontend-core/models/model-page-text";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { type ReactElement, type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { CssPresenceList, useCssPresence } from "@/components/ui/css-presence";
import { cn } from "@/lib/utils";

/** The model defaults of one level: one row for the default, the naming and each role model. */
export function ModelDefaultsTable({
  title,
  listKey,
  children,
}: {
  title: string;
  /** Another list shows its rows at once. Within a list, a row opens and closes. */
  listKey?: string;
  children: ReactElement[];
}): ReactElement {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="@container overflow-hidden rounded-xl border border-border bg-card"
    >
      <h3
        id={titleId}
        className="flex h-10 items-center bg-well-30 px-4 text-sm font-semibold text-foreground"
      >
        {title}
      </h3>
      <ul>
        <CssPresenceList key={listKey}>{children}</CssPresenceList>
      </ul>
    </section>
  );
}

/**
 * The row over the roles that use the default model. It shows or hides their rows, which follow it
 * in the list. A direct child of `ModelDefaultsTable`.
 */
export function FoldedRolesRow({
  isPartial,
  isExpanded,
  onToggle,
}: {
  /** Other roles have a row above, because they have their own model. */
  isPartial: boolean;
  isExpanded: boolean;
  onToggle: () => void;
}): ReactElement {
  return (
    <li className="border-t border-border">
      <button
        type="button"
        aria-expanded={isExpanded}
        className="flex min-h-11 w-full items-center gap-4 px-4 text-left text-sm outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={onToggle}
      >
        <span className="shrink-0 font-medium text-foreground @[44rem]:w-44">
          {isPartial ? ROLES_TEXT.some : ROLES_TEXT.all}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {isExpanded ? null : ROLES_TEXT.model}
        </span>
        <ChevronDown
          aria-hidden
          data-open={isExpanded}
          className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-(--motion-ease-out) data-[open=true]:rotate-180 motion-reduce:transition-none"
        />
      </button>
    </li>
  );
}

/** A direct child of `ModelDefaultsTable`, or the only element that such a child renders. */
export function ModelDefaultRow({
  label,
  detail,
  source,
  problem,
  clearLabel,
  onClear,
  disabled,
  actions,
  hint,
  children,
}: {
  label: string;
  /** A line under the label, such as what the model names. */
  detail?: string | undefined;
  /** The level that gives the model, in a column of its own. */
  source?: string | undefined;
  /** Why the model cannot start a session, with what corrects it. */
  problem?: ReactNode;
  clearLabel: string;
  /** Removes the own value. Null while the row has none. */
  onClear: (() => void) | null;
  disabled: boolean;
  actions?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}): ReactElement {
  const { presenceProps } = useCssPresence();
  return (
    <li
      {...presenceProps}
      aria-label={label}
      className="css-presence css-presence-reveal-padded min-w-0"
    >
      <div
        className={cn(
          "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-t border-border px-4 py-2.5",
          source === undefined
            ? "@[44rem]:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_10.5rem]"
            : "@[44rem]:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,6rem)_11rem]",
        )}
      >
        <div className="min-w-0">
          <p className="text-sm font-medium wrap-anywhere text-foreground">{label}</p>
          {detail ? <p className="text-xs text-muted-foreground">{detail}</p> : null}
        </div>
        <div className="col-span-2 min-w-0 @[44rem]:col-span-1">{children}</div>
        {source === undefined ? null : (
          <p className="col-span-2 min-w-0 text-xs wrap-anywhere text-muted-foreground @[44rem]:col-span-1">
            <span className="@[44rem]:sr-only">Source: </span>
            {source}
          </p>
        )}
        <div
          className={cn(
            "col-start-2 row-start-1 flex min-w-0 items-center justify-end gap-1 @[44rem]:col-start-auto @[44rem]:row-start-auto",
            // The text of the last button, and not its padding, ends at the edge of the card.
            !onClear && "[&>button:last-child]:-mr-1.5",
          )}
        >
          {actions}
          {onClear ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              // The text, and not its padding, ends at the edge of the card. One width lines the rows up.
              className="-mr-2 w-12 shrink-0 justify-end text-muted-foreground hover:text-foreground"
              aria-label={`${clearLabel}: ${label}`}
              disabled={disabled}
              onClick={onClear}
            >
              {clearLabel}
            </Button>
          ) : null}
        </div>
        {problem ? (
          <div
            role="status"
            className="col-span-2 flex min-w-0 items-start gap-1.5 text-xs wrap-anywhere text-warning-muted @[44rem]:col-start-2"
          >
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            <p className="min-w-0">{problem}</p>
          </div>
        ) : null}
        {hint ? (
          <div className="col-span-2 min-w-0 empty:hidden @[44rem]:col-start-2">{hint}</div>
        ) : null}
      </div>
    </li>
  );
}
