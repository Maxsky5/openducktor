import { Lock } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "@/lib/utils";
import type { StatusText, StatusTone } from "./workflow-status-text";

const DOT_CLASS = {
  draft: "bg-amber-500",
  published: "bg-green-500",
} satisfies Record<Exclude<StatusTone, "locked">, string>;

/** The look of the status pill. The version picker of the editor uses it for its button. */
export const STATUS_PILL_CLASS =
  "inline-flex h-6 max-w-full shrink-0 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs font-medium text-muted-foreground";

/** A coloured dot for a draft or a live version, a lock otherwise. */
export function StatusMark({ tone }: { tone: StatusTone }): ReactElement {
  return tone === "locked" ? (
    <Lock aria-hidden="true" className="size-3 shrink-0" />
  ) : (
    <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", DOT_CLASS[tone])} />
  );
}

/** The label of a status. A narrow editor header shows its short form. */
export function StatusLabel({ status }: { status: StatusText }): ReactElement {
  return (
    <>
      <span className="truncate @max-[38rem]/editor-header:hidden">{status.label}</span>
      <span className="hidden truncate @max-[38rem]/editor-header:inline">{status.short}</span>
    </>
  );
}

/** The status as a quiet pill: a coloured dot for a draft or a live version, a lock otherwise. */
export function StatusPill({
  status,
  className,
}: {
  status: StatusText;
  className?: string;
}): ReactElement {
  return (
    <span className={cn(STATUS_PILL_CLASS, className)}>
      <StatusMark tone={status.tone} />
      <StatusLabel status={status} />
    </span>
  );
}
