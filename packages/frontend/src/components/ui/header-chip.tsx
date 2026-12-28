import type { ReactElement, ReactNode } from "react";

/** Names the context of a page or a dialog, such as its workspace or its runner, beside the title. */
export function HeaderChip({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs text-muted-foreground">
      {children}
    </span>
  );
}
