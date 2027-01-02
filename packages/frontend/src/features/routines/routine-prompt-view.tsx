import { routinePromptDraft } from "@openducktor/frontend-core/routines/routine-prompt";
import type { AgentChatComposerSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { Fragment, type ReactElement, useMemo } from "react";
import { MessageModelMention } from "@/components/features/agents/agent-chat/agent-chat-model-mention";
import { AgentChatSlashCommandChip } from "@/components/features/agents/agent-chat/agent-chat-slash-command-chip";
import {
  renderUserMessagePullRequestChip,
  renderUserMessageReferenceChip,
} from "@/components/features/agents/agent-chat/agent-chat-user-message-reference-chip";
import { cn } from "@/lib/utils";

const renderSegment = (segment: AgentChatComposerSegment): ReactElement | null => {
  const key = segment.id;
  switch (segment.kind) {
    case "text":
      return <Fragment key={key}>{segment.text}</Fragment>;
    case "slash_command":
      return (
        <AgentChatSlashCommandChip
          key={key}
          command={segment.command}
          className="mr-1 align-middle"
        />
      );
    case "file_reference":
    case "skill_mention":
    case "subagent_reference":
      return renderUserMessageReferenceChip(segment, key);
    case "model_mention":
      return <MessageModelMention key={key} target={segment.target} />;
    case "pull_request_reference":
      return renderUserMessagePullRequestChip(segment.pullRequest, key);
    // The host refuses a prompt with the context of a chat.
    case "session_mention":
    case "terminal_excerpt":
      return null;
  }
};

/** A saved prompt, with its files, skills, and commands as the chips of the chat. */
export function RoutinePromptView({
  prompt,
  className,
}: {
  prompt: string;
  className?: string;
}): ReactElement {
  const { segments } = useMemo(() => routinePromptDraft(prompt), [prompt]);
  return (
    <p className={cn("text-sm leading-6 whitespace-pre-wrap wrap-anywhere", className)}>
      {segments.map(renderSegment)}
    </p>
  );
}
