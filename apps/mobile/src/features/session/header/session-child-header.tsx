import { formatSessionLink } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  isOutcomeUnknown,
  RESULT_UNKNOWN_TITLE,
} from "@openducktor/frontend-core/lib/command-outcome";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  addSideChatToDraft,
  sideChatAddress,
  useSideChatTitle,
} from "@openducktor/frontend-core/sessions/side-chats";
import { SIDE_CHAT_MENTION } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { Stack, useRouter } from "expo-router";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { routes } from "@/navigation/routes";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { ActionMenu } from "@/ui/action-menu";
import { RuntimeIcon } from "@/ui/brand-icons";
import { IconButton } from "@/ui/icon-button";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Text } from "@/ui/text";
import { useAnnounce } from "@/ui/use-announce";
import { useChildNavigation } from "../child-navigation";
import { SessionSubagentsSheet, useSessionSubagentRows } from "../panels/session-subagents-sheet";
import { useSessionTarget } from "../session-target";
import { type SideChatAction, sideChatMenuItems } from "./session-header-menus";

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
  const router = useRouter();
  const naming = useSideChatTitle(sideChat);
  const progress = naming.isPending ? "Regenerating side chat name" : null;
  useAnnounce(progress);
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
  const items = sideChatMenuItems(sideChat, parentReadOnly, naming, subagents.length > 0);
  const select = (id: SideChatAction) => {
    if (!sideChat) return;
    if (id === "rename") {
      router.push(routes.renameSideChat(sideChat.parent.workspaceId, sideChat.id));
      return;
    }
    if (id === "regenerate") {
      void naming.regenerate().then(
        () => feedback.show("success", "Side chat name regenerated."),
        (cause: unknown) => {
          const unknown = isOutcomeUnknown(cause);
          feedback.show(
            unknown ? "warning" : "error",
            unknown ? RESULT_UNKNOWN_TITLE : "Could not regenerate the side chat name.",
            {
              description: errorMessage(cause),
            },
          );
        },
      );
      return;
    }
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
      () => feedback.show("success", SIDE_CHAT_MENTION.success),
      (cause: unknown) =>
        feedback.show("error", SIDE_CHAT_MENTION.error, {
          description: errorMessage(cause),
        }),
    );
  };
  const headerTitle = () => (
    <View
      style={styles.title}
      accessible
      accessibilityRole="header"
      accessibilityLabel={[title, profile.ariaLabel, progress].filter(Boolean).join(", ")}
      accessibilityState={{ busy: naming.isPending }}
      accessibilityLiveRegion={naming.isPending ? "polite" : "none"}
    >
      <RuntimeIcon runtimeKind={identity.runtimeKind} size={18} />
      <Text variant="callout" weight="semibold" style={styles.name} numberOfLines={1}>
        {title}
      </Text>
      {naming.isPending ? <LoaderSpinner size={16} /> : null}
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
