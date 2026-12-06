import { useSessionDirectoryEntry } from "@openducktor/frontend-core/queries/session-directory";
import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SessionMentionChip, useOpenSession } from "@/features/session/session-mention-chip";
import { sansWeight } from "@/theme/tokens";
import { Text } from "@/ui/text";
import { type AgentParty, agentPartySession, agentPartyTitle } from "./agent-message-label";

/** The other agent of a message, as its views show it. */
type AgentPartyView = {
  /** The current title of its session, or the title that the message holds while it loads. */
  title: string;
  /** Opens its session once the session entry loads, else null. */
  openSession: (() => void) | null;
};

/** The desktop `useAgentParty`: the title and the session action of the other agent. */
export const useAgentParty = (party: AgentParty): AgentPartyView => {
  const session = agentPartySession(party);
  const lookup = useSessionDirectoryEntry(session);
  const openSessionKey = useOpenSession();
  return {
    title: agentPartyTitle(party, lookup),
    openSession:
      session !== null && lookup.status === "available" ? () => openSessionKey(session) : null,
  };
};

/**
 * The desktop `AgentMessageSender`: the line above the bubble of a message that another agent or
 * the OpenDucktor tools sent to this session: "Message from" and the chip of the sender session.
 * A long press on the chip shows its runtime and model.
 */
export function AgentMessageSender({ party }: { party: AgentParty }): ReactElement {
  const session = agentPartySession(party);
  return (
    <View style={styles.sender}>
      <Text style={styles.senderText}>Message from</Text>
      {party.kind === "session" && session ? (
        <View style={styles.senderChip}>
          <SessionMentionChip session={session} title={party.title} size="compact" />
        </View>
      ) : (
        <Text numberOfLines={1} style={[styles.senderText, styles.senderName]}>
          {party.kind === "tools" ? "OpenDucktor tools" : party.label}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The desktop `mb-1 flex max-w-full items-center justify-end gap-1.5 px-1`.
  sender: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    maxWidth: "100%",
    marginBottom: theme.space.xs,
    paddingHorizontal: theme.space.xs,
  },
  // The desktop `text-[11px] font-medium text-muted-foreground`.
  senderText: {
    ...sansWeight("medium"),
    flexShrink: 0,
    fontSize: 11.5,
    lineHeight: 16,
    color: theme.desktop.mutedForeground,
  },
  senderName: { flexShrink: 1, color: theme.desktop.foreground },
  // The desktop `inline-flex min-w-0 max-w-72`.
  senderChip: { flexShrink: 1, minWidth: 0, maxWidth: 288 },
}));
