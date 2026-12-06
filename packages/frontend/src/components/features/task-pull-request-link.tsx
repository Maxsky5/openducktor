import type { PullRequest } from "@openducktor/contracts";
import {
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from "lucide-react";
import type { ReactElement } from "react";
import { toast } from "sonner";
import { badgeVariants } from "@/components/ui/badge-variants";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useOpenExternalUrl } from "@/lib/open-external-url";
import { cn } from "@/lib/utils";
import {
  PULL_REQUEST_OPEN_FAILED_TITLE,
  pullRequestLabel,
} from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";

const PULL_REQUEST_STATUS_STYLES = {
  open: "text-success-icon",
  draft: "text-zinc-600 dark:text-zinc-400",
  merged: "text-violet-600 dark:text-violet-400",
  closed_unmerged: "text-rose-600 dark:text-rose-400",
} satisfies Record<PullRequest["state"], string>;

const PULL_REQUEST_STATUS_ICONS = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed_unmerged: GitPullRequestClosed,
} satisfies Record<PullRequest["state"], typeof GitPullRequest>;

export function TaskPullRequestLink({
  pullRequest,
  className,
}: {
  pullRequest: PullRequest;
  className?: string;
}): ReactElement {
  const openExternalUrl = useOpenExternalUrl();
  const StatusIcon = PULL_REQUEST_STATUS_ICONS[pullRequest.state];

  const openPullRequest = (): void => {
    void openExternalUrl(pullRequest.url).catch((error) => {
      toast.error(PULL_REQUEST_OPEN_FAILED_TITLE, {
        description: errorMessage(error),
      });
    });
  };

  return (
    <button
      type="button"
      onClick={openPullRequest}
      className={cn(
        badgeVariants({ variant: "outline" }),
        "inline-flex text-muted-foreground items-center gap-1.5 rounded-full border-border bg-card dark:border-foreground/15 dark:bg-transparent px-2.5 py-1 text-[11px] font-semibold hover:bg-muted",
        className,
      )}
    >
      <StatusIcon className={cn("size-3.5", PULL_REQUEST_STATUS_STYLES[pullRequest.state])} />
      <span>{pullRequestLabel(pullRequest)}</span>
      <ExternalLink className="size-3" />
    </button>
  );
}
