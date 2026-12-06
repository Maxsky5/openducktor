import type { PullRequest } from "@openducktor/contracts";
import { ExternalLink } from "lucide-react";
import {
  PULL_REQUEST_STATE_ICON_CLASS_NAMES,
  PULL_REQUEST_STATE_ICONS,
} from "./pull-request-state-icon";
import type { ReactElement } from "react";
import { badgeVariants } from "@/components/ui/badge-variants";
import { useOpenPullRequest } from "./use-open-pull-request";
import { cn } from "@/lib/utils";
import { pullRequestLabel } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";

export function TaskPullRequestLink({
  pullRequest,
  className,
}: {
  pullRequest: PullRequest;
  className?: string;
}): ReactElement {
  const openPullRequest = useOpenPullRequest();
  const StatusIcon = PULL_REQUEST_STATE_ICONS[pullRequest.state];

  return (
    <button
      type="button"
      onClick={() => openPullRequest(pullRequest)}
      className={cn(
        badgeVariants({ variant: "outline" }),
        "inline-flex text-muted-foreground items-center gap-1.5 rounded-full border-border bg-card dark:border-foreground/15 dark:bg-transparent px-2.5 py-1 text-[11px] font-semibold hover:bg-muted",
        className,
      )}
    >
      <StatusIcon
        className={cn("size-3.5", PULL_REQUEST_STATE_ICON_CLASS_NAMES[pullRequest.state])}
      />
      <span>{pullRequestLabel(pullRequest)}</span>
      <ExternalLink className="size-3" />
    </button>
  );
}
