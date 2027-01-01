import { isGoalSlashCommand } from "@openducktor/contracts";
import type { AgentSlashCommand } from "@openducktor/core";
import type { ReactElement } from "react";
import { chatChipClassName } from "./agent-chat-chip-tone";
import { AgentChatGoalChip } from "./agent-chat-goal-chip";

/** A picked slash command. `/goal` shows as the goal chip, as in the sent message. */
export function AgentChatSlashCommandChip({
  command,
  className,
}: {
  command: AgentSlashCommand;
  className: string;
}): ReactElement {
  if (isGoalSlashCommand(command)) return <AgentChatGoalChip className={className} />;
  return <span className={chatChipClassName("command", className)}>/{command.trigger}</span>;
}
