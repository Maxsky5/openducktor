import type { AgentSubagentReference } from "@openducktor/core";
import { Bot } from "lucide-react";
import type { ReactElement } from "react";
import { ChatChipContent } from "./agent-chat-chip";
import { chatChipClassName } from "./agent-chat-chip-tone";

export function AgentChatSubagentReferenceChip({
  subagent,
  className,
}: {
  subagent: AgentSubagentReference;
  className: string;
}): ReactElement {
  return (
    <span
      className={chatChipClassName("subagent", className)}
      title={subagent.label ?? subagent.name}
    >
      <ChatChipContent
        tone="subagent"
        icon={<Bot className="size-3.5" aria-hidden="true" />}
        label={subagent.name}
      />
    </span>
  );
}
