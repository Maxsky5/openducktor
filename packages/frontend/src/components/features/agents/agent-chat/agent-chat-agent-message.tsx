import type { SessionKey } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { AgentChatSessionChip } from "./agent-chat-session-chip";
import { AGENT_CHAT_SESSION_CHIP_COMPACT_CLASS_NAME } from "./agent-chat-session-chip-markup";

/** The other side of a message between agents: the agent of a session, or the tools. */
export type AgentParty =
  | {
      kind: "session";
      /** The key of the session, or null for a value that names no session. */
      session: SessionKey | null;
      /** The title that the message holds, or the value that the call names. */
      label: string;
      /** The title that shows while the current title loads. */
      title: string | null;
    }
  | { kind: "tools" };

/**
 * The line above the bubble of a message that another agent or the OpenDucktor tools sent to this
 * session: "Message from" and the chip of the sender session. The card of the chip names its
 * runtime and model.
 */
export function AgentMessageSender({ party }: { party: AgentParty }): ReactElement {
  return (
    <p
      data-testid="agent-message-sender"
      className="mb-1 flex min-w-0 max-w-full items-center justify-end gap-1.5 px-1 text-[11px] font-medium text-muted-foreground"
    >
      <span className="shrink-0">Message from</span>
      {party.kind === "session" && party.session ? (
        <span className="inline-flex min-w-0 max-w-72">
          <AgentChatSessionChip
            address={party.session}
            title={party.title}
            className={AGENT_CHAT_SESSION_CHIP_COMPACT_CLASS_NAME}
          />
        </span>
      ) : (
        <span className="text-foreground">
          {party.kind === "tools" ? "OpenDucktor tools" : party.label}
        </span>
      )}
    </p>
  );
}
