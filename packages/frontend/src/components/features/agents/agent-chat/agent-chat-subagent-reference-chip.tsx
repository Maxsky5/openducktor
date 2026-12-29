import type { AgentSubagentReference } from "@openducktor/core";
import { Bot } from "lucide-react";
import type { ReactElement } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_LABEL_CLASS_NAME,
} from "./agent-chat-subagent-reference-chip-markup";

export function AgentChatSubagentReferenceChip({
  subagent,
  className,
}: {
  subagent: AgentSubagentReference;
  className: string;
}): ReactElement {
  return (
    <Badge
      variant="secondary"
      className={cn(AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_BASE_CLASS_NAME, "max-w-full", className)}
      title={subagent.label ?? subagent.name}
    >
      <span className={AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_ICON_CLASS_NAME}>
        <Bot className="size-3.5" />
      </span>
      <span className={AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_LABEL_CLASS_NAME}>{subagent.name}</span>
    </Badge>
  );
}
