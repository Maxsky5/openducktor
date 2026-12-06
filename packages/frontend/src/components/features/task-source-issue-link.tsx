import type { SourceIssueReference } from "@openducktor/contracts";
import { ExternalLink, CircleDot } from "lucide-react";
import type { ReactElement } from "react";
import { toast } from "sonner";
import { badgeVariants } from "@/components/ui/badge-variants";
import { sourceIssueLabel } from "@openducktor/frontend-core/git/git-provider-label";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useOpenExternalUrl } from "@/lib/open-external-url";
import { cn } from "@/lib/utils";

export function TaskSourceIssueLink({
  sourceIssue,
  className,
}: {
  sourceIssue: SourceIssueReference;
  className?: string;
}): ReactElement {
  const openExternalUrl = useOpenExternalUrl();
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        void openExternalUrl(sourceIssue.url).catch((cause) =>
          toast.error("Failed to open source item", { description: errorMessage(cause) }),
        );
      }}
      className={cn(
        badgeVariants({ variant: "outline" }),
        "inline-flex items-center gap-1.5 rounded-full border-border bg-card dark:border-foreground/15 dark:bg-transparent px-2.5 py-1 text-[11px] font-semibold text-muted-foreground hover:bg-muted",
        className,
      )}
    >
      <CircleDot className="size-3.5" aria-hidden="true" />
      <span>{sourceIssueLabel(sourceIssue)}</span>
      <ExternalLink className="size-3" aria-hidden="true" />
    </button>
  );
}
