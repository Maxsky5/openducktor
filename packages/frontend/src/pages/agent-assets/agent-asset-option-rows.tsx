import type { ReactElement, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A group of option rows with a heading, as in the settings. */
export function OptionGroup({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h4 className="text-sm font-semibold">{title}</h4>
        {subtitle ? <span className="text-xs text-muted-foreground">{subtitle}</span> : null}
      </div>
      <div className="divide-y divide-border rounded-md border border-border bg-card">
        {children}
      </div>
    </section>
  );
}

/**
 * One row of an option group: the label with the native key and `extras` after it, the
 * description under them, and the control (`children`) on the right on a wide page.
 */
export function OptionRowFrame({
  labelId,
  label,
  nativeKey,
  extras,
  description,
  className,
  children,
}: {
  labelId: string;
  label: string;
  nativeKey: string | undefined;
  extras?: ReactNode;
  description: ReactNode;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-x-6 gap-y-2 px-4 py-3 @lg:grid-cols-[minmax(0,1fr)_16rem] @lg:items-center",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span id={labelId} className="text-sm font-medium">
            {label}
          </span>
          {nativeKey ? (
            <code className="font-mono text-[11px] text-muted-foreground">{nativeKey}</code>
          ) : null}
          {extras}
        </span>
        {description}
      </div>
      {children}
    </div>
  );
}
