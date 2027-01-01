import { Info } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

/** A notice of the chat with its actions, such as an interrupted turn or a missing worktree. */
export function AgentChatNoticeRow({
  title,
  detail,
  error,
  children,
}: {
  title: string;
  detail: ReactNode;
  error: string | null;
  /** The actions at the end of the row. */
  children: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-info-border bg-info-surface px-3 py-2">
      <Info className="size-4 shrink-0 text-info-accent" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-sm text-info-surface-foreground">
        <p className="font-medium">{title}</p>
        <p className="text-xs wrap-anywhere">{detail}</p>
      </div>
      <div className="ml-auto flex items-center gap-2">{children}</div>
      {error ? (
        <p
          role="alert"
          className="w-full text-xs whitespace-pre-line wrap-anywhere text-destructive-muted"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
