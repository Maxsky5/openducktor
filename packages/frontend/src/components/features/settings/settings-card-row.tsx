import { type ReactElement, type ReactNode, useId } from "react";
import { cn } from "@/lib/utils";

/** A titled card of settings rows, with a line between the rows. */
export function SettingsCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}): ReactElement {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="grid gap-2">
      <h3 id={titleId} className="text-sm font-semibold text-foreground">
        {title}
      </h3>
      <div className="divide-y divide-border rounded-md border border-border bg-card">
        {children}
      </div>
    </section>
  );
}

/**
 * One setting of a card: the label and its description on the left, and the control in a fixed
 * column on the right. The control goes under the text in a narrow pane.
 */
export function SettingsCardRow({
  label,
  description,
  descriptionId,
  className,
  children,
}: {
  label: ReactNode;
  description: ReactNode;
  descriptionId?: string;
  className?: string;
  children?: ReactNode;
}): ReactElement {
  return (
    <div
      className={cn(
        "grid gap-3 p-4 md:grid-cols-[minmax(0,1fr)_16rem] md:items-center md:gap-6",
        className,
      )}
    >
      <div className="grid min-w-0 gap-1">
        {label}
        <div id={descriptionId} className="min-w-0 text-xs text-muted-foreground">
          {description}
        </div>
      </div>
      {children === undefined ? null : <div className="min-w-0">{children}</div>}
    </div>
  );
}
