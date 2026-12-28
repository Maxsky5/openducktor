import type { AgentSkillReference } from "@openducktor/core";
import { ScrollText } from "lucide-react";
import type { ReactElement } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  AGENT_CHAT_SKILL_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_SKILL_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_SKILL_REFERENCE_CHIP_LABEL_CLASS_NAME,
} from "./agent-chat-skill-reference-chip-markup";

export function AgentChatSkillReferenceChip({
  skill,
  className,
}: {
  skill: AgentSkillReference;
  className: string;
}): ReactElement {
  return (
    <Badge
      variant="secondary"
      className={cn(AGENT_CHAT_SKILL_REFERENCE_CHIP_BASE_CLASS_NAME, "max-w-full", className)}
      title={skill.displayName ?? skill.title ?? skill.name}
    >
      <span className={AGENT_CHAT_SKILL_REFERENCE_CHIP_ICON_CLASS_NAME}>
        <ScrollText className="size-3.5" />
      </span>
      <span className={AGENT_CHAT_SKILL_REFERENCE_CHIP_LABEL_CLASS_NAME}>{skill.name}</span>
    </Badge>
  );
}
