import { Target } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

/** Shows the `/goal` command as a goal chip, at the size of the other chips. */
export function AgentChatGoalChip({ className }: { className: string }): ReactElement {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-full border border-info-border bg-info-surface px-2.5 text-xs font-medium text-info-surface-foreground",
        className,
      )}
    >
      <Target className="size-3.5 shrink-0" aria-hidden="true" />
      Goal
    </span>
  );
}
