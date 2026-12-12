import { formatSessionLink } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  addSideChatToDraft,
  sideChatAddress,
} from "@openducktor/frontend-core/sessions/side-chats";
import { Stack } from "expo-router";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { type ActionMenuItem, ActionMenu } from "@/ui/action-menu";
import { RuntimeIcon } from "@/ui/brand-icons";
import { IconButton } from "@/ui/icon-button";
import { Text } from "@/ui/text";
import { useChildNavigation } from "../child-navigation";
import { SessionSubagentsSheet, useSessionSubagentRows } from "../panels/session-subagents-sheet";
import { useSessionTarget } from "../session-target";

export function SessionChildHeader({
  title,
  fullScreen,
  parentReadOnly,
}: {
  title: string;
  fullScreen: boolean;
  parentReadOnly: boolean;
}): ReactElement {
  const { identity, runtimeProfileId, sideChat } = useSessionTarget();
  const { close } = useChildNavigation();
  const { drafts, feedback } = useClientConnection();
  const { copyText } = useClipboardCopy();
  const profiles = useHostRuntimeProfiles();
  const profile = resolveSessionProfileBadge({
    runtimeKind: identity.runtimeKind,
    runtimeProfileId,
    profiles,
  });
  const subagents = useSessionSubagentRows(identity);
  const [showSubagents, setShowSubagents] = useState(false);
  const items: ActionMenuItem[] = [];
  if (sideChat) {
    if (sideChat.used && !sideChat.readOnly && !parentReadOnly)
      items.push({ id: "add", title: "Add to chat", icon: "message-square-plus" });
    items.push({ id: "copy", title: "Copy session link", icon: "link" });
    if (subagents.length) items.push({ id: "subagents", title: "Subagents", icon: "cpu" });
  }
  const select = (id: string) => {
    if (!sideChat) return;
    if (id === "subagents") {
      setShowSubagents(true);
      return;
    }
    if (id === "copy") {
      void copyText(formatSessionLink(sideChatAddress(sideChat)), {
        copied: "Session link copied.",
        failed: "The session link was not copied.",
      });
      return;
    }
    void addSideChatToDraft(sideChat, drafts.chat).then(
      () => feedback.show("success", "Side chat added to the draft"),
      (cause: unknown) =>
        feedback.show("error", "Could not add the side chat.", {
          description: errorMessage(cause),
        }),
    );
  };
  const headerTitle = () => (
    <View
      style={styles.title}
      accessible
      accessibilityRole="header"
      accessibilityLabel={[title, profile.ariaLabel].join(", ")}
    >
      <RuntimeIcon runtimeKind={identity.runtimeKind} size={18} />
      <Text variant="callout" weight="semibold" style={styles.name} numberOfLines={1}>
        {title}
      </Text>
    </View>
  );
  const headerRight = () =>
    items.length ? (
      <ActionMenu title="Side chat" items={items} onSelect={select}>
        <IconButton icon="more" accessibilityLabel="Side chat actions" onPress={() => {}} />
      </ActionMenu>
    ) : null;
  return (
    <>
      {fullScreen ? (
        <Stack.Screen options={{ title, headerTitle, headerRight }} />
      ) : (
        <View style={styles.bar}>
          {headerTitle()}
          {headerRight()}
          <IconButton icon="x" accessibilityLabel="Close" onPress={close} />
        </View>
      )}
      {sideChat && (
        <SessionSubagentsSheet
          rows={subagents}
          visible={showSubagents}
          onClose={() => setShowSubagents(false)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.space.md,
    minHeight: theme.touchTarget,
    borderBottomWidth: theme.hairline,
    borderBottomColor: theme.desktop.border,
  },
  title: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  name: { flexShrink: 1 },
}));
