import type { RuntimeKind } from "@openducktor/contracts";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import type { ReactElement, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";

/** The pointer rests this long on the anchor before its card opens. */
export const SESSION_CARD_OPEN_DELAY_MS = 500;

/** The card stays this long after the pointer leaves, so the pointer can move onto it. */
export const SESSION_CARD_CLOSE_DELAY_MS = 100;

export function SessionPreviewDetails({
  kind,
  icon,
  title,
  subtitle,
  children,
}: {
  kind: "session" | "subagent";
  icon: ReactNode;
  title: string;
  subtitle: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <header className="flex items-start gap-3 px-3.5 pt-3.5 pb-3">
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset",
            kind === "session"
              ? "bg-indigo-100 text-indigo-700 ring-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-400/25"
              : "bg-teal-100 text-teal-800 ring-teal-200 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/25",
          )}
        >
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <p
            className={cn(
              "text-sm font-semibold leading-5 break-words text-foreground",
              kind === "session" ? "line-clamp-2" : "line-clamp-3",
            )}
          >
            {title}
          </p>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            {subtitle}
          </div>
        </div>
      </header>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5 border-t border-border px-3.5 py-3 text-xs">
        {children}
      </dl>
    </>
  );
}

export function SessionFactBadge({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="shrink-0 rounded-md border border-border bg-secondary px-1.5 py-0.5 text-[11px] font-medium leading-none text-secondary-foreground">
      {children}
    </span>
  );
}

/** One labeled fact of a session: its label, then its icon and value. */
export function SessionFact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center gap-2 font-medium text-foreground">{children}</dd>
    </>
  );
}

export function SessionModelFact({
  runtimeKind,
  runtimeLabel,
  modelName,
  variant,
  error,
}: {
  runtimeKind: RuntimeKind;
  runtimeLabel: string;
  modelName?: string | null | undefined;
  variant?: string | undefined;
  error?: string | null | undefined;
}): ReactElement {
  return (
    <SessionFact label="Model">
      <span role="img" aria-label={runtimeLabel} title={runtimeLabel} className="shrink-0">
        <AgentRuntimeIcon runtimeKind={runtimeKind} className="size-3.5" />
      </span>
      <span
        className={cn("truncate", error && "text-destructive")}
        title={error ?? modelName ?? runtimeLabel}
      >
        {error ? "Could not load model" : (modelName ?? runtimeLabel)}
      </span>
      {variant ? <SessionFactBadge>{variant}</SessionFactBadge> : null}
    </SessionFact>
  );
}

export function SessionPreviewPopover({
  anchor,
  label,
  dismiss,
  keepOpen,
  closeSoon,
  children,
}: {
  anchor: HTMLElement;
  label: string;
  dismiss: () => void;
  keepOpen: (() => void) | undefined;
  closeSoon: (() => void) | undefined;
  children: ReactNode;
}): ReactElement {
  return (
    <Popover open onOpenChange={(open) => !open && dismiss()}>
      <PopoverAnchor virtualRef={{ current: anchor }} />
      <PopoverContent
        aria-label={label}
        side="top"
        align="center"
        className="w-[22rem] max-w-[calc(100vw-2rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onPointerEnter={keepOpen}
        onPointerLeave={closeSoon}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
