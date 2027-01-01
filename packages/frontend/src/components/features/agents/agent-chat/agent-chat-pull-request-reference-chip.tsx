import type { PullRequestReference } from "@openducktor/contracts";
import { pullRequestChipLabel } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { GitPullRequest } from "lucide-react";
import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useOpenPullRequest } from "@/components/features/use-open-pull-request";
import { ChatChipContent } from "./agent-chat-chip";
import { chatChipClassName } from "./agent-chat-chip-tone";

type PullRequestChipProps = { pullRequest: PullRequestReference; className?: string };

/** A pull request with its title in a tooltip. With `onOpen`, the chip is a button. */
export function PullRequestChip({
  pullRequest,
  className,
  onOpen,
}: PullRequestChipProps & { onOpen?: () => void }): ReactElement {
  const label = pullRequestChipLabel(pullRequest);
  const content = (
    <ChatChipContent
      tone="pull_request"
      icon={<GitPullRequest className="size-3.5" aria-hidden="true" />}
      label={label}
    />
  );
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          {onOpen ? (
            <button
              type="button"
              aria-label={`Open pull request ${label}: ${pullRequest.title}`}
              onClick={onOpen}
              className={chatChipClassName(
                "pull_request",
                cn("cursor-pointer hover:brightness-95 dark:hover:brightness-125", className),
              )}
            >
              {content}
            </button>
          ) : (
            <span className={chatChipClassName("pull_request", className)}>{content}</span>
          )}
        </TooltipTrigger>
        <TooltipContent side="top">
          <p>{pullRequest.title}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** A pull request of a sent message. A click opens its page in the browser. */
export function AgentChatPullRequestReferenceChip(props: PullRequestChipProps): ReactElement {
  const openPullRequest = useOpenPullRequest();
  return <PullRequestChip {...props} onOpen={() => openPullRequest(props.pullRequest)} />;
}
