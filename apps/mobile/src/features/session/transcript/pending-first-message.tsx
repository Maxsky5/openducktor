import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { usePendingFirstMessage } from "@openducktor/frontend-core/sessions/startup/use-pending-first-message";
import type { ReactElement } from "react";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { RISE_IN } from "@/theme/tokens";
import { UserMessageRow } from "./rows/user-message-row";
import { BOTTOM_EDGE_HEIGHT } from "./transcript-follow";
import { messageTimeLabel } from "./transcript-text";

/**
 * The first message of a session that starts. It uses the row of the transcript, so the message
 * that the runtime reports takes its place without a visible change.
 */
export function PendingFirstMessage({
  composer,
  arrives = false,
}: {
  composer: AgentChatComposerDraft;
  /** The user just sent the message, so it comes in as a new row does. Its session shows it still. */
  arrives?: boolean;
}): ReactElement {
  const reducedMotion = useReducedMotion();
  const message = usePendingFirstMessage(composer);
  return (
    <Animated.View style={[styles.row, arrives && !reducedMotion ? RISE_IN : null]}>
      <UserMessageRow message={message} rowKey={message.id} timeLabel={messageTimeLabel(message)} />
    </Animated.View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The row of `TranscriptRow`.
  row: {
    width: "100%",
    maxWidth: theme.layout.readableWidth + 2 * theme.layout.screenPadding,
    alignSelf: "center",
    paddingHorizontal: theme.layout.screenPadding,
    // The bottom edge of the transcript list.
    paddingBottom: BOTTOM_EDGE_HEIGHT,
  },
}));
