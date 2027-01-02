import type { SourceIssueReference } from "@openducktor/contracts";
import { ExternalLink, CircleDot } from "lucide-react";
import type { ReactElement } from "react";
import { badgeVariants } from "@/components/ui/badge-variants";
import { sourceIssueLabel } from "@openducktor/frontend-core/git/git-provider-label";
import { cn } from "@/lib/utils";
import { useOpenSourceIssue } from "./use-open-source-issue";

export function TaskSourceIssueLink({
  sourceIssue,
}: {
  sourceIssue: SourceIssueReference;
}): ReactElement {
  const openSourceIssue = useOpenSourceIssue();
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        openSourceIssue(sourceIssue);
      }}
      className={cn(
        badgeVariants({ variant: "outline" }),
        "inline-flex items-center gap-1.5 rounded-full border-border bg-card dark:border-foreground/15 dark:bg-transparent px-2.5 py-1 text-[11px] font-semibold text-muted-foreground hover:bg-muted",
      )}
    >
      <CircleDot className="size-3.5" aria-hidden="true" />
      <span>{sourceIssueLabel(sourceIssue)}</span>
      <ExternalLink className="size-3" aria-hidden="true" />
    </button>
  );
}
