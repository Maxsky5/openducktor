import type { ReactElement } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/** Marks a workflow that the files of a repository share, next to its name. */
export function RepositoryWorkflowBadge({ className }: { className?: string }): ReactElement {
  return (
    <Badge
      variant="secondary"
      className={cn("shrink-0 px-2 py-0 leading-4", className)}
      title="Shared in the repository"
    >
      Repository
    </Badge>
  );
}
