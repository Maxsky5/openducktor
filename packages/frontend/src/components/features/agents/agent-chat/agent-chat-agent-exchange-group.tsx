import { readSessionToolLine } from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { memo, type ReactElement } from "react";
import { type AgentExchangeCall, SessionExchange } from "./agent-chat-session-tool-message";
import type { AgentExchangeItem } from "@openducktor/frontend-core/sessions/transcript/agent-exchange";

const readExchangeCall = (message: AgentChatMessage): AgentExchangeCall | null => {
  const meta = message.meta;
  if (meta?.kind !== "tool") return null;
  const line = readSessionToolLine(meta);
  return line ? { message, meta, line } : null;
};

/** A message that this agent sent to another agent and the wait for its reply, in one frame. */
export const AgentExchangeGroup = memo(function AgentExchangeGroup({
  item,
}: {
  item: AgentExchangeItem;
}): ReactElement {
  return (
    <div data-row-key={item.send.key} className="agent-chat-row-motion flow-root">
      <SessionExchange
        send={readExchangeCall(item.send.message)}
        wait={readExchangeCall(item.wait.message)}
      />
    </div>
  );
});
