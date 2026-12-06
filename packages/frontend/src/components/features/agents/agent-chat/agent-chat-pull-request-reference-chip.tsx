import type { PullRequestReference } from "@openducktor/contracts";
import { pullRequestChipLabel } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { GitPullRequest } from "lucide-react";
import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useOpenPullRequest } from "@/components/features/use-open-pull-request";
import {
  AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_LABEL_CLASS_NAME,
} from "./agent-chat-pull-request-reference-chip-markup";

/** A pull request of a sent message. A click opens its page in the browser. */
export function AgentChatPullRequestReferenceChip({
  pullRequest,
  className,
}: {
  pullRequest: PullRequestReference;
  className?: string;
}): ReactElement {
  const openPullRequest = useOpenPullRequest();
  const label = pullRequestChipLabel(pullRequest);

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`Open pull request ${label}: ${pullRequest.title}`}
            onClick={() => openPullRequest(pullRequest)}
            className={cn(
              AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_BASE_CLASS_NAME,
              "max-w-full cursor-pointer hover:brightness-95 dark:hover:brightness-125",
              className,
            )}
          >
            <span className={AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_ICON_CLASS_NAME}>
              <GitPullRequest className="size-3.5" aria-hidden="true" />
            </span>
            <span className={AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_LABEL_CLASS_NAME}>{label}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">
          <p>{pullRequest.title}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
