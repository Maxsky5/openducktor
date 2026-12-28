import { useSessionTarget } from "@/features/session/session-target";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { formatElapsedAgo, useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import type { SideChatRow, useSideChats } from "@openducktor/frontend-core/sessions/side-chats";
import { type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RuntimeIcon } from "@/ui/brand-icons";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useChildNavigation } from "../child-navigation";
import { SessionNoticeRow } from "../session-notice-row";

const stateLabels = {
  running: "Running",
  waiting_for_input: "Waiting for input",
  idle: "Idle",
  failed: "Failed",
  archived: "Archived",
} satisfies Record<SideChatRow["state"], string>;

export function SessionSideChatsSheet({
  visible,
  onClose,
  chats,
}: {
  visible: boolean;
  onClose: () => void;
  chats: ReturnType<typeof useSideChats>;
}): ReactElement {
  const { feedback } = useClientConnection();
  const { openSideChat, preload } = useChildNavigation();
  const profiles = useHostRuntimeProfiles(useSessionTarget().identity.runnerId);
  const now = useMinuteClock();
  const start = () => {
    void chats.start().then(onClose, (cause: unknown) => {
      feedback.show("error", "Could not start side chat", { description: errorMessage(cause) });
    });
  };
  return (
    <InPlaceSheet
      visible={visible}
      title="Side chats"
      onClose={onClose}
      loading={!chats.ready && !chats.error}
      loadingLabel="Loading side chats"
    >
      <View style={styles.body}>
        <Button
          command
          icon="message-circle-plus"
          label={chats.starting ? "Starting side chat…" : "New side chat"}
          loading={chats.starting}
          disabled={chats.blockedReason !== null}
          onPress={start}
        />
        {chats.error ? (
          <SessionNoticeRow tone="destructive">{chats.error.message}</SessionNoticeRow>
        ) : chats.blockedReason && !chats.starting ? (
          <Text variant="footnote" tone="secondary">
            {chats.blockedReason}
          </Text>
        ) : null}
        {chats.rows.length ? (
          <View style={styles.card}>
            {chats.rows.map((row, index) => {
              const profile = resolveSessionProfileBadge({
                runtimeKind: row.runtimeKind,
                runtimeProfileId: row.runtimeProfileId,
                profiles,
              });
              const details = [
                profile.kind === "none" ? null : profile.text,
                row.sideChat.used ? stateLabels[row.state] : "Delivery pending",
                row.pendingCount ? `${row.pendingCount} pending` : null,
                formatElapsedAgo(now - row.lastActivityAt),
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <Touchable
                  key={row.sideChat.id}
                  feedback="highlight"
                  style={[styles.row, index > 0 && styles.border]}
                  accessibilityRole="button"
                  accessibilityLabel={[row.title, profile.ariaLabel, details].join(", ")}
                  onPressIn={() => preload({ ...row.identity, subagentId: row.sideChat.id })}
                  onPress={() => {
                    onClose();
                    openSideChat(row.sideChat);
                  }}
                >
                  <RuntimeIcon runtimeKind={row.runtimeKind} size={20} />
                  <View style={styles.label}>
                    <Text variant="callout" weight="semibold" numberOfLines={2}>
                      {row.title}
                    </Text>
                    <Text
                      variant="footnote"
                      style={
                        row.state === "failed"
                          ? styles.error
                          : row.state === "waiting_for_input"
                            ? styles.waiting
                            : styles.meta
                      }
                    >
                      {details}
                    </Text>
                  </View>
                  <Icon name="chevron-right" size={16} />
                </Touchable>
              );
            })}
          </View>
        ) : null}
      </View>
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.md },
  card: {
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.input,
    backgroundColor: theme.desktop.raised,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: theme.touchTarget,
    padding: theme.space.md,
    gap: theme.space.md,
  },
  border: { borderTopWidth: theme.hairline, borderTopColor: theme.desktop.border },
  label: { flex: 1, minWidth: 0, gap: theme.space.xs },
  meta: { color: theme.desktop.mutedForeground },
  waiting: { color: theme.desktop.warningMuted },
  error: { color: theme.desktop.destructive },
}));
