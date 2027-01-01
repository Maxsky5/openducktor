import type { AgentSkillReference } from "@openducktor/core";
import { ScrollText } from "lucide-react";
import type { ReactElement } from "react";
import { ChatChipContent } from "./agent-chat-chip";
import { chatChipClassName } from "./agent-chat-chip-tone";

export function AgentChatSkillReferenceChip({
  skill,
  className,
}: {
  skill: AgentSkillReference;
  className: string;
}): ReactElement {
  return (
    <span
      className={chatChipClassName("skill", className)}
      title={skill.displayName ?? skill.title ?? skill.name}
    >
      <ChatChipContent
        tone="skill"
        icon={<ScrollText className="size-3.5" aria-hidden="true" />}
        label={skill.name}
      />
    </span>
  );
}
